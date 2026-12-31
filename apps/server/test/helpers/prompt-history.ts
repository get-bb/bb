import {
  getOwnerUserId,
  listQueuedThreadMessages,
  promptHistoryEntries,
  type DbConnection,
} from "@bb/db";
import type { PromptHistoryScope, PromptInput } from "@bb/domain";
import type { GraphService } from "@get-bb/plugin-sdk/internal/graph-contract";
import { createProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import type {
  MessageSent,
  ThreadRewound,
} from "@get-bb/plugin-sdk/internal/graph-types";
import { PromptHistory as Contract } from "@get-bb/plugin";
import { openTables } from "@get-bb/plugin/internal/tables";
import { createHistory } from "bb-plugin-bb--prompt-history/history";
import { HistoryStore } from "bb-plugin-bb--prompt-history/store";
import { entries } from "bb-plugin-bb--prompt-history/table";
import {
  createPromptHistory,
  type PromptHistory,
} from "../../src/services/prompt-history.js";
import { listenToThreadWrites } from "../../src/services/plugins/plugin-thread-writes.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";

const stopOf = new WeakMap<DbConnection, () => void>();

/** Prompt history as the bundled plugin keeps it, without starting plugins. */
export function createTestPromptHistory(db: DbConnection): PromptHistory {
  const plugin = "bb--prompt-history";
  const history = createHistory(
    new HistoryStore(
      openTables({
        pluginId: plugin,
        database: db,
        adopted: ["prompt_history_entries"],
        assertLive() {},
      }).open(entries),
    ),
    async (threadId) =>
      listQueuedThreadMessages(db, threadId).map(toThreadQueuedMessage),
    async () => ({ id: getOwnerUserId(db), isOwner: true }),
  );
  const onError = (error: unknown) => {
    throw error;
  };
  stopOf.get(db)?.();
  const stopSent = listenToThreadWrites(db, {
    event: "messageSent",
    listener: (message) => history.record(message as MessageSent),
    onError,
  });
  const stopRewound = listenToThreadWrites(db, {
    event: "rewound",
    listener: (rewind) => history.rewind(rewind as ThreadRewound),
    onError,
  });
  stopOf.set(db, () => {
    stopSent();
    stopRewound();
  });
  const { provider } = createProvider(
    Contract as unknown as GraphService,
    history.service,
    {
      plugin,
      signal: new AbortController().signal,
      live: () => true,
      whenLive: (start) => start(),
      invoke: async (_label, run) => run(),
      invalidate: () => {},
      publish: () => {},
    },
  );
  const link = createPromptHistory();
  link.connect(provider);
  return link;
}

export function insertPromptHistoryEntry(
  db: DbConnection,
  entry: {
    projectId: string;
    threadId: string;
    scope: PromptHistoryScope;
    requestSequence: number;
    input: PromptInput[];
    createdAt?: number;
  },
) {
  return db
    .insert(promptHistoryEntries)
    .values({
      createdAt: Date.now(),
      ...entry,
      id: `phist_${crypto.randomUUID()}`,
      input: JSON.stringify(entry.input),
    })
    .returning()
    .get();
}

export function rememberedSequences(
  db: DbConnection,
  scope: PromptHistoryScope,
): number[] {
  return db
    .select()
    .from(promptHistoryEntries)
    .all()
    .filter((entry) => entry.scope === scope)
    .map((entry) => entry.requestSequence)
    .sort((left, right) => right - left);
}
