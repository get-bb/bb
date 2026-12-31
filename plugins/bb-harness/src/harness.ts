import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  defineDoc,
  defineDocFamily,
  defineExtension,
  Harness,
  type CompactionSettings,
  type Conversation,
  type ConversationId,
  type ConversationStreamOptions,
  type Extension,
  type HarnessSettings,
  type ModelRef,
  type Report,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

export const PI_CONTEXT = BACKGROUND_CONTEXT;
export const STORAGE_FILE_NAME = "harness.sqlite";

const REOPEN_DELAYS_MS = [0, 200, 1_000, 3_000];
const TEST_SEAM = "__bbHarnessTestSeam";

interface TestSeam {
  crashOnClose?: boolean;
  unreachableAfterMs?: number;
  startWithinMs?: number;
  opening?: () => void;
  opened?: (harness: { fail(error: unknown): void }) => void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  idleAfterMs?: number;
  keepRecentTokens?: number;
  echo?: EchoSeam;
}

export interface EchoSeam {
  tokensPerSecond?: number;
  contextWindow?: number;
  longCacheSeconds?: number;
  answer?: (asked: EchoAsked) => EchoReply | undefined;
}

export interface EchoAsked {
  model: string;
  messages: readonly { role: string; content: unknown }[];
  options: { cacheRetention?: string; sessionId?: string } | undefined;
}

export interface EchoReply {
  text?: string;
  error?: string;
  toolCall?: { name: string; arguments: Record<string, unknown> };
}

export function testSeam(): TestSeam {
  const seam = (globalThis as Record<string, unknown>)[TEST_SEAM];
  return typeof seam === "object" && seam !== null ? (seam as TestSeam) : {};
}

const ThreadConversationDoc = defineDocFamily<
  { conversationId: number | null },
  null
>({
  kind: "bb.thread",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ conversationId: null }),
  checkpointWhen: () => true,
});

export const ConversationThreadDoc = defineDoc<{ threadId: string | null }>({
  kind: "bb.conversation",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ threadId: null }),
  checkpointWhen: () => true,
});

export interface ServerHarnessArgs {
  directory: string;
  extensions: readonly Extension[];
  resolveModels: () => Models;
  settings?: Omit<HarnessSettings, "extensions" | "compaction" | "stream">;
  compaction?: CompactionSettings;
  stream?: ConversationStreamOptions;
  onReport: (report: Report, threadId: string | undefined) => void;
  onReopenedLate: () => void;
  log: (message: string, detail?: unknown) => void;
}

export interface ForgottenThread {
  conversationId: ConversationId;
}

export interface ServerHarness {
  readonly storagePath: string;
  current(): Promise<Harness>;
  ended(harness: Harness): Promise<"closed" | "failed">;
  conversationOf(threadId: string): Promise<Conversation | undefined>;
  ensureConversation(threadId: string, model: ModelRef): Promise<Conversation>;
  activatePrepared(
    threadId: string,
    conversationId: ConversationId,
  ): Promise<void>;
  threadOf(conversationId: ConversationId): Promise<string | undefined>;
  forget(threadId: string): Promise<ForgottenThread | undefined>;
  install(extension: Extension): void;
  close(): Promise<void>;
}

function pause(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
  });
}

export function createServerHarness(args: ServerHarnessArgs): ServerHarness {
  const storagePath = join(args.directory, STORAGE_FILE_NAME);
  const registry = createRegistry();
  for (const extension of args.extensions) {
    registry.install(defineExtension(extension));
  }
  const conversationIds = new Map<string, ConversationId>();
  const threadIds = new Map<ConversationId, string>();
  const creating = new Map<string, Promise<Conversation>>();
  let opening: Promise<Harness> | null = null;
  let closing = false;
  let gaveUp = false;

  function remember(threadId: string, conversationId: ConversationId): void {
    conversationIds.set(threadId, conversationId);
    threadIds.set(conversationId, threadId);
  }

  async function openOnce(): Promise<Harness> {
    testSeam().opening?.();
    mkdirSync(args.directory, { recursive: true, mode: 0o700 });
    const harness = await Harness.open(
      await openNodeSqliteStorage(storagePath),
      {
        models: args.resolveModels,
        registry,
        settings: {
          steeringMode: "all",
          ...args.settings,
          ...(args.compaction === undefined
            ? {}
            : { compaction: args.compaction }),
          ...(args.stream === undefined ? {} : { stream: args.stream }),
        },
        onReport: (report) => {
          const conversationId =
            "conversationId" in report
              ? report.conversationId
              : "task" in report
                ? report.task?.conversationId
                : undefined;
          args.onReport(
            report,
            conversationId === undefined
              ? undefined
              : threadIds.get(conversationId),
          );
        },
      },
      PI_CONTEXT,
    );
    testSeam().opened?.(harness as unknown as { fail(error: unknown): void });
    return harness;
  }

  async function openWithRetries(reopening: boolean): Promise<Harness> {
    let lastError: unknown = new Error("The harness was closed");
    for (const delay of REOPEN_DELAYS_MS) {
      if (delay > 0) {
        await pause(delay);
      }
      if (closing) {
        break;
      }
      try {
        const harness = await openOnce();
        watchForFailure(harness);
        if (reopening) {
          harness.resume();
        } else if (gaveUp) {
          gaveUp = false;
          queueMicrotask(args.onReopenedLate);
        }
        return harness;
      } catch (error) {
        lastError = error;
        if (!reopening) {
          break;
        }
      }
    }
    gaveUp = gaveUp || reopening;
    throw lastError;
  }

  function start(reopening: boolean): Promise<Harness> {
    const attempt = openWithRetries(reopening);
    opening = attempt;
    attempt.catch((error: unknown) => {
      if (opening === attempt) {
        opening = null;
      }
      args.log("the agent's storage could not be opened", error);
    });
    return attempt;
  }

  function watchForFailure(harness: Harness): void {
    void harness.closed.then((end) => {
      if (end.kind !== "failed" || closing) {
        return;
      }
      args.log("the agent's storage failed and is being reopened", end.error);
      void start(true).catch(() => undefined);
    });
  }

  function current(): Promise<Harness> {
    if (closing) {
      return Promise.reject(new Error("The agent's storage is closed"));
    }
    return opening ?? start(false);
  }

  async function lookUp(
    harness: Harness,
    threadId: string,
  ): Promise<ConversationId | undefined> {
    const known = conversationIds.get(threadId);
    if (known !== undefined) {
      return known;
    }
    const stored = await harness.snapshot(
      ThreadConversationDoc,
      threadId,
      PI_CONTEXT,
    );
    if (stored === undefined || stored.conversationId === null) {
      return undefined;
    }
    const conversationId = stored.conversationId as ConversationId;
    remember(threadId, conversationId);
    return conversationId;
  }

  async function conversationOf(
    threadId: string,
  ): Promise<Conversation | undefined> {
    const pending = creating.get(threadId);
    if (pending !== undefined) {
      return pending;
    }
    const harness = await current();
    const conversationId = await lookUp(harness, threadId);
    return conversationId === undefined
      ? undefined
      : harness.conversation(conversationId, PI_CONTEXT);
  }

  async function create(
    threadId: string,
    model: ModelRef,
  ): Promise<Conversation> {
    const existing = await conversationOf(threadId);
    if (existing !== undefined) {
      return existing;
    }
    const harness = await current();
    const conversation = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model },
        init: async (tx, conversationId) => {
          (await tx.doc(ThreadConversationDoc, threadId, null)).conversationId =
            conversationId;
          (await tx.doc(ConversationThreadDoc, conversationId)).threadId =
            threadId;
        },
      },
      PI_CONTEXT,
    );
    remember(threadId, conversation.id);
    return conversation;
  }

  start(false).catch(() => undefined);

  return {
    storagePath,
    current,

    async ended(harness) {
      return (await harness.closed).kind;
    },

    conversationOf,

    ensureConversation(threadId, model) {
      const pending = creating.get(threadId);
      if (pending !== undefined) {
        return pending;
      }
      const created = create(threadId, model).finally(() => {
        if (creating.get(threadId) === created) {
          creating.delete(threadId);
        }
      });
      creating.set(threadId, created);
      return created;
    },

    async activatePrepared(threadId, conversationId) {
      const harness = await current();
      await harness.commit(async (tx) => {
        (await tx.doc(ThreadConversationDoc, threadId, null)).conversationId =
          conversationId;
      }, PI_CONTEXT);
      remember(threadId, conversationId);
    },

    async threadOf(conversationId) {
      const known = threadIds.get(conversationId);
      if (known !== undefined) {
        return known;
      }
      const harness = await current();
      const stored = await harness.snapshot(
        ConversationThreadDoc,
        conversationId,
        PI_CONTEXT,
      );
      if (stored === undefined || stored.threadId === null) {
        return undefined;
      }
      const mapped = await lookUp(harness, stored.threadId);
      return mapped === conversationId ? stored.threadId : undefined;
    },

    async forget(threadId) {
      await creating.get(threadId)?.catch(() => undefined);
      const harness = await current();
      const conversationId = await lookUp(harness, threadId);
      if (conversationId === undefined) {
        return undefined;
      }
      const conversation = await harness.conversation(
        conversationId,
        PI_CONTEXT,
      );
      await conversation?.abort(PI_CONTEXT, { background: true });
      await harness.commit(async (tx) => {
        await tx.retireDoc(ThreadConversationDoc, threadId);
        await tx.retireDoc(ConversationThreadDoc, conversationId);
      }, PI_CONTEXT);
      conversationIds.delete(threadId);
      threadIds.delete(conversationId);
      return { conversationId };
    },

    install(extension) {
      registry.install(defineExtension(extension));
    },

    async close() {
      closing = true;
      const harness = await opening?.catch(() => null);
      opening = null;
      if (harness === null || harness === undefined) {
        return;
      }
      if (testSeam().crashOnClose === true) {
        (harness as unknown as { fail(error: unknown): void }).fail(
          new Error("crash"),
        );
        return;
      }
      await harness.close(PI_CONTEXT).catch(() => undefined);
    },
  };
}
