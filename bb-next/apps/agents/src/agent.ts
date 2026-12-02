/**
 * The chat agent: one pi-durable harness for the workspace (`pi.sqlite` under `BB_DATA_DIR`), one
 * pi conversation per thread, and one kind of agent, a plain chat agent with no tools.
 *
 * How a thread maps onto pi:
 *
 * - A thread is an ownerless pi conversation; its id is on the thread's row in the store.
 * - A member's message is a pi input whose entry is kind `bb.message`, with the author and the
 *   message's id and seq as its data, and the message's id as pi's `requestId`. So who wrote it
 *   is in pi's transcript too, and handing pi the same message twice (a retry, or the start-up
 *   pass after a crash between the store and pi) admits it once.
 * - pi answers queued inputs one run each, in the order they were admitted, and messages are
 *   admitted in `seq` order (one queue per thread here), so replies come in order.
 * - The reply being written is read from the conversation's `pi.live` document, which pi commits
 *   as the model streams; the finished reply is the run's answer entry.
 *
 * One worker per thread with unanswered messages: it watches `pi.live`, waits for each message's
 * answer in turn, and mirrors the reply into the store and onto the `thread` topic. It stops when
 * nothing is left to answer. At start, threads that still have unanswered messages get a worker,
 * which also finishes a reply that was being written when the backend stopped.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  type Conversation,
  type ConversationId,
  createRegistry,
  defineExtension,
  type DocumentWatch,
  type EntryId,
  Harness,
  LiveDoc,
  type LiveState,
  section,
  type Submission,
  type SubmissionId,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { join } from "node:path";
import type { Live } from "./live.ts";
import { forModel, type ModelChoice } from "./model.ts";
import type { Message, Store } from "./store.ts";

const context = BACKGROUND_CONTEXT;

const chat = defineExtension({
  name: "bb.chat",
  sections: [
    section(
      "preamble",
      () =>
        "You are a helpful assistant in a shared chat thread. Several people may write in it; " +
        "each of their messages starts with the writer's name on a line of its own. Answer the " +
        "newest message, in plain words.",
      { tag: false },
    ),
  ],
});

/** A text piece bigger than this is published as the whole message instead (live.ts cuts it). */
const MAX_PIECE_BYTES = 30_000;

const textOf = (message: { content?: unknown } | undefined) =>
  Array.isArray(message?.content)
    ? message.content
        .map((part: { type?: string; text?: string }) =>
          part.type === "text" ? (part.text ?? "") : "",
        )
        .join("")
    : undefined;

export interface Agent {
  /** A new pi conversation for a new thread. */
  readonly newConversation: () => Promise<number>;
  /** Hands a stored member message to pi; resolves once pi has admitted it. */
  readonly submit: (message: Message) => Promise<void>;
  readonly close: () => Promise<void>;
}

export const openAgent = async (options: {
  readonly dataDir: string;
  readonly store: Store;
  readonly live: Live;
  readonly model: ModelChoice;
}): Promise<Agent> => {
  const { store, live, model } = options;
  const registry = createRegistry();
  registry.install(chat);
  const storage = await openNodeSqliteStorage(join(options.dataDir, "pi.sqlite"), {
    busyTimeoutMs: 100,
  });
  const harness = await Harness.open(
    storage,
    {
      models: model.models,
      registry,
      settings: {
        // Every message gets an answer: after a failed run, the next queued one is still answered.
        afterFailedRun: "continue",
        progress: { partialIntervalMs: 50 },
        // The echo model cannot summarize.
        compaction: { enabled: !model.echo },
      },
      onReport: (report) => console.error(`pi: ${report.kind}:`, report.error),
    },
    context,
  );
  harness.resume();
  let closing = false;

  const workers = new Map<string, Worker>();

  /** The thread's conversation, on the model chosen at this start. */
  const conversationOf = async (thread: string) => {
    const id = store.conversationOf(thread)! as ConversationId;
    const conversation = (await harness.conversation(id, context))!;
    const agent = await conversation.agent(context);
    if (
      agent.model?.provider !== model.model.provider ||
      agent.model.modelId !== model.model.modelId
    ) {
      await conversation.configure({ model: model.model }, context);
    }
    return conversation;
  };

  const draft = (message: Message) => {
    const author = message.author.kind === "member" ? message.author : { id: "", name: "" };
    return {
      type: "input" as const,
      content: forModel(author.name, message.text),
      requestId: message.id,
      entry: {
        kind: "bb.message",
        data: {
          message: message.id,
          seq: message.seq,
          author: { id: author.id, name: author.name },
        },
      },
    };
  };

  class Worker {
    private readonly thread: string;
    /** pi calls, one at a time, so messages are admitted in the order they were stored. */
    private queue: Promise<unknown>;
    private readonly ready: Promise<{
      conversation: Conversation;
      watch: DocumentWatch<LiveState>;
    }>;
    private latest: Readonly<LiveState> = {};
    /** The message being answered, its submission, and its reply as far as it is stored. */
    private current:
      | { message: Message; submission: SubmissionId; reply?: string; text: string }
      | undefined;

    constructor(thread: string) {
      this.thread = thread;
      this.ready = (async () => {
        const conversation = await conversationOf(thread);
        const watch = (await harness.watchDoc(LiveDoc, conversation.id, context))!;
        this.latest = watch.value;
        watch.start(async (call) => {
          if (call.kind === "value") this.onLive(call.value);
        });
        return { conversation, watch };
      })();
      this.queue = this.ready;
      void this.run();
    }

    submit(message: Message): Promise<Submission> {
      const submitted = this.queue.then(() =>
        this.ready.then(({ conversation }) => conversation.submit(draft(message), context)),
      );
      this.queue = submitted.catch(() => undefined);
      return submitted;
    }

    /** Answers the thread's unanswered messages in order, then stops. */
    private async run() {
      try {
        const { conversation } = await this.ready;
        for (;;) {
          const next = store.firstUnanswered(this.thread);
          if (next === undefined || closing) break;
          const submission = await this.submit(next);
          const reply = store.replyTo(next.id);
          this.current = {
            message: next,
            submission: submission.id,
            ...(reply === undefined ? {} : { reply: reply.id }),
            text: reply?.text ?? "",
          };
          this.onLive(this.latest);
          const settled = await submission.wait(context);
          const text =
            settled.status === "done" && settled.type === "input"
              ? textOf(await this.answer(conversation, settled.answer))
              : undefined;
          const current = this.current;
          this.current = undefined;
          const finished = store.finishReply({
            thread: this.thread,
            replyTo: next.id,
            state: text === undefined ? "failed" : "done",
            text: text ?? current.text,
            now: Date.now(),
          });
          live.message(finished.message);
          live.changed(this.thread);
        }
      } catch (error) {
        if (!closing) console.error(`Thread ${this.thread}: answering stopped:`, error);
      } finally {
        // Synchronous from the check above, so a message stored meanwhile finds no worker and
        // starts a new one.
        if (workers.get(this.thread) === this) workers.delete(this.thread);
        void this.ready.then(({ watch }) => watch.stop()).catch(() => undefined);
      }
    }

    private async answer(conversation: Conversation, entry: EntryId) {
      const record = await conversation.commit((tx) => tx.entry(entry), context);
      return record?.model?.[0] as AssistantMessage | undefined;
    }

    /** Mirrors the reply being written from `pi.live`. Synchronous: the store, then an event. */
    private onLive(value: Readonly<LiveState>) {
      this.latest = value;
      const current = this.current;
      if (current === undefined || !value.run?.inputs.includes(current.submission)) return;
      if (current.reply === undefined) {
        const started = store.startReply(this.thread, current.message.id, Date.now());
        current.reply = started.message.id;
        current.text = "";
        live.message(started.message);
        live.changed(this.thread);
      }
      const text = textOf(value.generation?.message as { content?: unknown } | undefined);
      if (text === undefined || text === current.text) return;
      if (text.startsWith(current.text)) {
        const piece = text.slice(current.text.length);
        current.text = text;
        if (Buffer.byteLength(piece) > MAX_PIECE_BYTES) {
          live.message(store.replaceText(current.reply, text));
        } else {
          live.text(this.thread, current.reply, store.appendText(current.reply, piece), piece);
        }
      } else {
        // The model started its answer again (a retry, or a restart): the text so far is replaced.
        current.text = text;
        live.message(store.replaceText(current.reply, text));
      }
    }
  }

  const workerFor = (thread: string) => {
    let worker = workers.get(thread);
    if (worker === undefined) {
      worker = new Worker(thread);
      workers.set(thread, worker);
    }
    return worker;
  };

  // Threads left with unanswered messages, from before this start.
  for (const thread of store.threadsWaiting()) workerFor(thread);

  return {
    newConversation: async () => {
      const conversation = await harness.createConversation(
        { ownership: { kind: "ownerless" }, agent: { model: model.model } },
        context,
      );
      return conversation.id;
    },
    submit: async (message) => {
      await workerFor(message.thread).submit(message);
    },
    close: async () => {
      closing = true;
      // pi's close is a checkpoint: a reply it cuts short is asked for again at the next start.
      await harness.close(context);
    },
  };
};
