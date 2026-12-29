import { getEnvironment, getThread } from "@bb/db";
import type { PromptInput } from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import {
  applyGeneratedThreadTitle,
  readTitleInput,
  sanitizeGeneratedTitle,
} from "./title-generation.js";
import { dispatchThreadRenameCommand } from "./thread-commands.js";
import { runtimeErrorLogFields } from "../lib/error-log-fields.js";
import { perDbRegistry } from "../lib/per-db-registry.js";

const pendingTitles = new WeakMap<object, Map<string, Promise<void>>>();

interface ThreadTitleGenerationArgs {
  input: PromptInput[];
  projectId: string;
  threadId: string;
}

async function inferThreadTitle(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: ThreadTitleGenerationArgs,
): Promise<void> {
  const input = await readTitleInput(deps, args);
  const suggestion = await deps.threadTitles.use(
    (titles) => titles.suggest({ threadId: args.threadId, input }),
    () => null,
  );
  const title = suggestion?.ok
    ? sanitizeGeneratedTitle(suggestion.title)
    : null;
  if (
    !title ||
    !applyGeneratedThreadTitle(deps, { threadId: args.threadId, title })
  )
    return;
  const thread = getThread(deps.db, args.threadId);
  const environment = thread?.environmentId
    ? getEnvironment(deps.db, thread.environmentId)
    : null;
  if (
    !thread ||
    !environment ||
    (thread.status !== "active" && thread.status !== "idle")
  )
    return;
  dispatchThreadRenameCommand(deps, {
    environment: { id: environment.id, hostId: environment.hostId },
    providerId: thread.providerId,
    threadId: thread.id,
    title,
  });
}

export function startThreadTitleGeneration(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: ThreadTitleGenerationArgs,
): void {
  const pending = perDbRegistry(pendingTitles, deps.db);
  if (pending.has(args.threadId)) return;
  const settled = inferThreadTitle(deps, args)
    .catch((error) =>
      deps.logger.warn(
        {
          threadId: args.threadId,
          ...runtimeErrorLogFields(deps.config, error),
        },
        "Failed to generate thread title",
      ),
    )
    .finally(() => pending.delete(args.threadId));
  pending.set(args.threadId, settled);
}

export async function threadTitleSettled(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  threadId: string,
): Promise<void> {
  await perDbRegistry(pendingTitles, deps.db).get(threadId);
}
