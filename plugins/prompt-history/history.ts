import { randomUUID } from "node:crypto";
import {
  pathLooksRuntimeReadable,
  PROMPT_HISTORY_ENTRY_LIMIT,
  PROMPT_HISTORY_PAGE_DEFAULT_LIMIT,
  PROMPT_HISTORY_PAGE_MAX_LIMIT,
  promptInputSchema,
  takeVisiblePromptHistoryEntries,
  type PromptHistoryScope,
  type PromptInput,
} from "@bb/domain";
import type { Client, PromptHistory } from "@get-bb/plugin";
import { HttpError } from "@get-bb/plugin/server";
import type { MessageSent, ThreadRewound } from "@get-bb/plugin/bb-only/tables";
import { z } from "zod";
import type { Asking, HistoryStore, Position, Row } from "./store.js";

type Service = Client<typeof PromptHistory>;
interface Waiting {
  readonly id: string;
  readonly createdAt: number;
  readonly content: readonly PromptInput[];
  readonly senderUserId?: string | undefined;
}
interface Found {
  readonly id: string;
  readonly createdAt: number;
  readonly input: PromptInput[];
  readonly threadId: string;
  readonly hostId: string | null;
}

const storedInput = z.array(promptInputSchema).min(1);
const storedPosition = z.tuple([
  z.number().int(),
  z.number().int(),
  z.string().min(1),
]);

const isOnMachine = (block: PromptInput) =>
  (block.type === "localImage" || block.type === "localFile") &&
  pathLooksRuntimeReadable(block.path);
const onMachine = (input: readonly PromptInput[], hostId: string | null) =>
  input.map((block) =>
    hostId !== null && isOnMachine(block) ? { ...block, hostId } : block,
  );

function found(
  { id, createdAt, threadId }: Pick<Row, "id" | "createdAt" | "threadId">,
  input: readonly PromptInput[],
): Found {
  let hostId: string | null = null;
  const plain = input.map((block) => {
    if (
      (block.type !== "localImage" && block.type !== "localFile") ||
      !isOnMachine(block)
    )
      return block;
    const { hostId: own, ...rest } = block;
    hostId ??= own ?? null;
    return rest;
  });
  return { id, createdAt, threadId, input: plain, hostId };
}

function readable(rows: readonly Row[]): (Row & { found: Found })[] {
  return rows.flatMap((row) => {
    try {
      const input = storedInput.parse(JSON.parse(row.input));
      return [{ ...row, found: found(row, input) }];
    } catch {
      return [];
    }
  });
}

function position(cursor: string): Position {
  try {
    const [createdAt, sequence, id] = storedPosition.parse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
    return { createdAt, sequence, id };
  } catch {
    throw invalid("Invalid prompt history cursor");
  }
}

const invalid = (message: string) =>
  new HttpError({
    status: 400,
    code: "invalid_request",
    message,
    body: { code: "invalid_request", message },
  });

function bounded(
  limit: number | string | undefined,
  most: number,
  usual = most,
) {
  const value = limit === undefined ? usual : Number(limit);
  if (!Number.isInteger(value) || value <= 0)
    throw invalid("limit must be a positive integer");
  return Math.min(value, most);
}

export function createHistory(
  store: HistoryStore,
  waitingFor: (threadId: string) => Promise<readonly Waiting[]>,
  whose: () => Promise<Asking>,
) {
  const recent = (limit: number) => limit + PROMPT_HISTORY_ENTRY_LIMIT;

  function presenter() {
    const hosts = new Map<string, string | null>();
    const hostOf = (threadId: string) => {
      const known = hosts.get(threadId);
      if (known !== undefined) return known;
      const hostId = store.thread(threadId)?.hostId ?? null;
      hosts.set(threadId, hostId);
      return hostId;
    };
    return (
      { id, createdAt, input, threadId, hostId }: Found,
      projectId: string,
    ) => ({
      id,
      createdAt,
      input: input.map((block) => {
        if (block.type !== "localImage" && block.type !== "localFile")
          return block;
        if (!isOnMachine(block))
          return { ...block, sourceProjectId: projectId };
        const machine = hostOf(threadId) ?? hostId;
        return machine === null ? block : { ...block, hostId: machine };
      }),
    });
  }
  const present = (all: readonly Found[], limit: number, projectId: string) => {
    const shown = presenter();
    return takeVisiblePromptHistoryEntries({ entries: all, limit }).map(
      (entry) => shown(entry, projectId),
    );
  };

  const service: Service = {
    async list({ limit: wanted, cursor }: Parameters<Service["list"]>[0] = {}) {
      const limit = bounded(
        wanted,
        PROMPT_HISTORY_PAGE_MAX_LIMIT,
        PROMPT_HISTORY_PAGE_DEFAULT_LIMIT,
      );
      const rows = store.page(
        await whose(),
        cursor === undefined ? null : position(cursor),
        limit + 1,
      );
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const shown = presenter();
      return {
        entries: readable(page).map(
          ({ found, projectId, threadId, scope }) => ({
            ...shown(found, projectId),
            projectId,
            threadId,
            scope,
          }),
        ),
        nextCursor:
          rows.length > limit && last
            ? Buffer.from(
                JSON.stringify([last.createdAt, last.sequence, last.id]),
              ).toString("base64url")
            : null,
      };
    },
    async ofProject(projectId, options) {
      const limit = bounded(options?.limit, PROMPT_HISTORY_ENTRY_LIMIT);
      const rows = store.ofProject(await whose(), projectId, recent(limit));
      return present(
        readable(rows).map(({ found }) => found),
        limit,
        projectId,
      );
    },
    async ofThread(threadId, options) {
      const limit = bounded(options?.limit, PROMPT_HISTORY_ENTRY_LIMIT);
      const thread = store.thread(threadId);
      if (!thread) return [];
      const person = await whose();
      const messages = (await waitingFor(threadId)).filter(({ senderUserId }) =>
        senderUserId === undefined
          ? person.isOwner
          : senderUserId === person.id,
      );
      const waiting = messages.map((message) =>
        found(
          {
            id: "queued-message:" + message.id,
            createdAt: message.createdAt,
            threadId,
          },
          message.content,
        ),
      );
      const sent = readable(
        store.ofThread(person, threadId, recent(limit)),
      ).map(({ found }) => found);
      const waits = new Set(waiting);
      const merged = [...waiting, ...sent].sort(
        (left, right) =>
          right.createdAt - left.createdAt ||
          Number(waits.has(right)) - Number(waits.has(left)) ||
          right.id.localeCompare(left.id),
      );
      return present(merged, limit, thread.projectId);
    },
  };

  return {
    record(message: MessageSent) {
      const input = message.input.filter(
        ({ visibility }) => visibility !== "agent-only",
      );
      if (message.initiator !== "user" || !input.length) return;
      if (message.opening && message.parentThreadId !== null) return;
      const scope: PromptHistoryScope = message.opening ? "project" : "thread";
      store.add({
        id: "phist_" + randomUUID().replaceAll("-", ""),
        projectId: message.projectId,
        threadId: message.threadId,
        scope,
        sequence: message.sequence,
        input: JSON.stringify(onMachine(input, message.hostId)),
        createdAt: Date.now(),
        userId: message.userId ?? null,
      });
    },
    rewind({ threadId, from, to }: ThreadRewound) {
      store.remove(threadId, from, to);
    },
    service,
  };
}
