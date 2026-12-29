import {
  getThread,
  listStoredTaskTurnRequestEvents,
  updateThread,
} from "@bb/db";
import {
  pathLooksRuntimeReadable,
  promptInputText,
  type PromptInput,
  type Thread,
} from "@bb/domain";
import {
  truncateWithEllipsis,
  truncateToWidthAtWordBoundary,
} from "@bb/text-utils";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import type { TitleRequest, TitleSuggestion } from "./thread-titles.js";
import { readTextAttachmentPrefix } from "../projects/attachments.js";
import type { CommandResultSideEffectsDeps } from "../../internal/command-result-side-effects.js";
import { parseStoredTurnRequestEvent } from "./thread-events.js";
import { listLatestTurnFinalAgentReplies } from "./thread-data.js";
import { syncThreadTitleToProvider } from "./thread-commands.js";

const MAX_GENERATED_TITLE_WIDTH = 48;
const MAX_TITLE_FALLBACK_WIDTH = 80;
const MAX_BRANCH_SLUG_LENGTH = 48;
const TITLE_FOLLOW_UP_LIMIT = 8;
const TITLE_AGENT_REPLY_LIMIT = 32;
const MAX_TITLE_ATTACHMENT_BYTES = 4000 * 4;

interface ApplyGeneratedThreadTitleArgs {
  threadId: string;
  title: string;
}

interface ReadTitleInputArgs {
  input: PromptInput[];
  projectId: string;
}

export async function readTitleInput(
  deps: Pick<AppDeps, "config">,
  args: ReadTitleInputArgs,
): Promise<PromptInput[]> {
  return Promise.all(
    args.input.map(async (part): Promise<PromptInput> => {
      if (part.type !== "localFile" || pathLooksRuntimeReadable(part.path)) {
        return part;
      }
      const text = await readTextAttachmentPrefix(
        deps.config.dataDir,
        args.projectId,
        part.path,
        MAX_TITLE_ATTACHMENT_BYTES,
      );
      if (text === null) {
        return part;
      }
      return {
        type: "text",
        text,
        mentions: [],
        ...(part.visibility === undefined
          ? {}
          : { visibility: part.visibility }),
      };
    }),
  );
}

export function deriveTitleFallback(input: PromptInput[]): string | null {
  const text = promptInputText(input);
  if (text.length === 0) {
    return null;
  }
  return truncateWithEllipsis(text, MAX_TITLE_FALLBACK_WIDTH);
}

const FORK_TITLE_PATTERN = /^\((\d+)\) (.+)$/s;

export function deriveForkTitle(
  source: Pick<Thread, "title" | "titleFallback">,
): string | null {
  const sourceTitle = source.title?.trim() || source.titleFallback?.trim();
  if (!sourceTitle) {
    return null;
  }
  const numbered = FORK_TITLE_PATTERN.exec(sourceTitle);
  if (numbered === null) {
    return `(1) ${sourceTitle}`;
  }
  return `(${BigInt(numbered[1]) + 1n}) ${numbered[2]}`;
}

export function sanitizeGeneratedTitle(value: string): string | null {
  const normalized = value.trim().replace(/\s+/gu, " ");
  const title = truncateToWidthAtWordBoundary(
    normalized,
    MAX_GENERATED_TITLE_WIDTH,
  ).trim();
  return title.length > 0 ? title : null;
}

export function sanitizeGeneratedBranchSlug(value: string): string | null {
  const normalized = value
    .trim()
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/(^|-)\p{M}+/gu, "$1")
    .replace(/-{2,}/gu, "-")
    .replace(/^-+|-+$/gu, "");
  const slug = Array.from(normalized)
    .slice(0, MAX_BRANCH_SLUG_LENGTH)
    .join("")
    .replace(/-+$/u, "");

  return slug.length > 0 ? slug : null;
}

export function applyGeneratedThreadTitle(
  deps: Pick<AppDeps, "db" | "hub">,
  args: ApplyGeneratedThreadTitleArgs,
): boolean {
  const title = args.title.trim();
  if (title.length === 0) {
    return false;
  }

  const currentThread = getThread(deps.db, args.threadId);
  if (!currentThread || currentThread.title) {
    return false;
  }

  updateThread(deps.db, deps.hub, args.threadId, {
    title,
  });

  return true;
}

const NO_TASK_MESSAGE =
  "This thread has no task message to generate a title from";

interface RegenerateThreadTitleArgs {
  thread: Thread;
}

function visiblePromptInput(input: PromptInput[]): PromptInput[] {
  return input.filter((part) => part.visibility !== "agent-only");
}

async function loadThreadTitleRegenerationContext(
  deps: Pick<AppDeps, "config" | "db">,
  thread: Thread,
): Promise<TitleRequest | null> {
  const [taskRow] = listStoredTaskTurnRequestEvents(deps.db, {
    threadId: thread.id,
    order: "oldest",
    limit: 1,
  });
  if (taskRow === undefined) {
    return null;
  }
  const titleInput = (input: PromptInput[]) =>
    readTitleInput(deps, {
      input: visiblePromptInput(input),
      projectId: thread.projectId,
    });
  const followUps = await Promise.all(
    listStoredTaskTurnRequestEvents(deps.db, {
      threadId: thread.id,
      order: "newest",
      limit: TITLE_FOLLOW_UP_LIMIT,
    })
      .filter((row) => row.sequence !== taskRow.sequence)
      .reverse()
      .map((row) => titleInput(parseStoredTurnRequestEvent(row).input)),
  );
  const agentReplies = listLatestTurnFinalAgentReplies(deps.db, {
    threadId: thread.id,
    limit: TITLE_AGENT_REPLY_LIMIT,
  }).reverse();
  return {
    threadId: thread.id,
    input: await titleInput(parseStoredTurnRequestEvent(taskRow).input),
    later: { agentReplies, currentTitle: thread.title, followUps },
  };
}

function titleRegenerationError(
  suggestion: Extract<TitleSuggestion, { ok: false }>,
): ApiError {
  const detail = `Could not regenerate the title, so the current title was kept: ${suggestion.message}`;
  switch (suggestion.reason) {
    case "no-text":
    case "too-short":
      return new ApiError(409, "invalid_request", NO_TASK_MESSAGE);
    case "off":
    case "unavailable":
      return new ApiError(501, "not_configured", detail);
    case "timeout":
      return new ApiError(504, "title_generation_timeout", detail, true);
    case "failed":
      return new ApiError(502, "provider_rpc_error", detail, true);
    case "cancelled":
      return new ApiError(400, "cancelled", detail);
  }
}

export async function regenerateThreadTitle(
  deps: CommandResultSideEffectsDeps,
  args: RegenerateThreadTitleArgs,
): Promise<Thread> {
  const request = await loadThreadTitleRegenerationContext(deps, args.thread);
  if (request === null) {
    throw new ApiError(409, "invalid_request", NO_TASK_MESSAGE);
  }
  const suggestion = await deps.threadTitles.use((titles) =>
    titles.suggest(request),
  );
  if (!suggestion.ok) {
    throw titleRegenerationError(suggestion);
  }
  const title = sanitizeGeneratedTitle(suggestion.title);
  if (title === null || title === args.thread.title) {
    return args.thread;
  }
  const thread = updateThread(deps.db, deps.hub, args.thread.id, { title });
  if (thread === null) {
    throw new ApiError(404, "thread_not_found", "Thread not found");
  }
  syncThreadTitleToProvider(deps, thread);
  return thread;
}
