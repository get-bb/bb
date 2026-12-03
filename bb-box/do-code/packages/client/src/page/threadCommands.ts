// The composer's commands, made by the page on the gateway (docs/backend-for-front.md,
// "Messages, queue, steer, stop"): `@do-code/client`'s plans (`threadCommands.ts`) with what the
// page holds of the person's threads. A message takes the pictures and files uploaded for it
// (uploads.ts); a new thread takes the workspace and visibility its tab said (people/home.ts)
// and is said written before its row says so; each command reads the thread's row again
// afterwards, so the sidebar shows it at once.
import {
  configuring,
  configuringMode,
  creating,
  launching,
  queue,
  sending,
  type Call,
  type Delivery,
  type ModelPick,
  type NewThread,
} from "../threadCommands.ts";
import type { ThreadSummary } from "@do-code/protocol";
import type { PlaceFor } from "./home.ts";
import type { RequestAnswers } from "./requestAnswers.ts";
import type { SentAttachments } from "./uploads.ts";

/** An attachment of a message as the composer names it: an upload's id, or a picture held for it. */
export type SentAttachment = {
  type: string;
  id?: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
};

export type SendInput = {
  threadId: string;
  messageId: string;
  text: string;
  attachments: readonly SentAttachment[];
  delivery: Delivery;
  model?: ModelPick;
  planId?: string;
};

/** A new thread under the page's own id; it names its request itself. */
export type ThreadInput = Omit<NewThread, "requestId">;

export type LaunchInput = ThreadInput & {
  messageId: string;
  text: string;
  attachments: readonly SentAttachment[];
  where?: unknown;
};

/** The composer's commands, and the person's answers to what a thread waits on them for. */
export type ThreadCommands = ComposerCommands & RequestAnswers;

export type ComposerCommands = {
  /** A message to a thread that is there: to steer its run, wait in its queue, or start one. */
  send(input: SendInput): Promise<void>;
  /** A new thread under the page's id, with its first message. */
  launch(input: LaunchInput): Promise<void>;
  /**
   * What a draft about to be launched shows (home.ts): a private thread, or one everyone in the
   * workspace sees. Said by the tab that sends it, for that one launch or command.
   */
  sayPlace(threadId: string, what: PlaceFor, hidden: boolean): void;
  /** A new thread with no message yet ("Implement in a new thread" sends right after). */
  create(input: ThreadInput): Promise<void>;
  /** The thread's model and thinking, or its mode, from its next request on. */
  configure(input: {
    threadId: string;
    model?: ModelPick;
    interactionMode?: string;
  }): Promise<void>;
  queueEdit(input: { threadId: string; queuedId: string; text: string }): Promise<void>;
  queueRemove(input: { threadId: string; queuedId: string }): Promise<void>;
  queueReorder(input: {
    threadId: string;
    queuedId: string;
    beforeId: string | null;
  }): Promise<void>;
  queuePromote(input: { threadId: string; queuedId: string }): Promise<void>;
  queueResume(input: { threadId: string }): Promise<void>;
  /**
   * The page is going away: each message sent a moment ago that has not been answered, and has
   * no attachments, is sent now as its `threads.send` alone, `keepalive`, to land once by its id.
   */
  flush(): void;
};

/** What the commands need of the page. */
export type ThreadCommandsDeps = {
  /** The person's rows are read. */
  ready(): Promise<void>;
  /** The thread's row as the page holds it, if it does. */
  summary(threadId: string): ThreadSummary | undefined;
  /** Put a row in place until the gateway says otherwise. */
  put(summary: ThreadSummary): void;
  /** Read the thread's row again. */
  refresh(threadId: string): Promise<unknown>;
  /** A launch's first message is on its way: its row's run is said from it until facts come. */
  launching(threadId: string, messageId: string): void;
  /** The pictures and files uploaded for a message, and what lets go of them once it is sent. */
  attached(attachments: readonly SentAttachment[]): Promise<SentAttachments>;
  /** The workspace and visibility said for a new thread, as `threads.create` takes them. */
  place(threadId: string, what: PlaceFor): Record<string, unknown>;
  /** Keep what was said of a new thread for its launch (home.ts). */
  say(threadId: string, what: PlaceFor, hidden: boolean): void;
  /** Make one call on the gateway as the person; a command's calls are `keepalive`. */
  call(call: Call, options?: { keepalive?: boolean }): Promise<unknown>;
};

const refused = (calls: Call[] | { reject: string }): Call[] => {
  if ("reject" in calls) throw new Error(calls.reject);
  return calls;
};
const requestId = () => crypto.randomUUID();
const NO_FACTS: Omit<NonNullable<ThreadSummary["facts"]>, "lastUserMessageAt"> = {
  latestRun: null,
  pending: null,
  latestMessage: null,
  queued: 0,
  queueHeld: false,
  lastError: null,
  hasPlan: false,
  pullRequests: [],
};

export function createThreadCommands(deps: ThreadCommandsDeps): ComposerCommands {
  /** Messages sent and not answered yet, by their request id, for `flush`. */
  const unanswered = new Map<string, Call>();

  const run = async (threadId: string, calls: Call[]) => {
    for (const call of calls) await deps.call(call, { keepalive: true });
    await deps.refresh(threadId);
  };
  const one = async (threadId: string, call: Call | { reject: string }) => {
    await deps.ready();
    await run(threadId, refused("reject" in call ? call : [call]));
  };

  return {
    async send(input) {
      const id = requestId();
      const { model: _model, ...message } = input;
      const plain =
        input.attachments.length === 0 ? sending({ ...message, requestId: id }) : undefined;
      const pending = plain === undefined || "reject" in plain ? undefined : plain.at(-1);
      if (pending !== undefined) unanswered.set(id, pending);
      try {
        await deps.ready();
        const sent =
          input.attachments.length === 0 ? undefined : await deps.attached(input.attachments);
        const calls = refused(
          sending(
            {
              ...input,
              requestId: id,
              ...(sent?.images === undefined ? {} : { images: sent.images }),
              ...(sent?.files === undefined ? {} : { files: sent.files }),
            },
            // What the thread runs on now: a message for the same model asks no change.
            deps.summary(input.threadId),
          ),
        );
        for (const call of calls) await deps.call(call, { keepalive: true });
        unanswered.delete(id);
        await sent?.sent();
        await deps.refresh(input.threadId);
      } finally {
        unanswered.delete(id);
      }
    },

    sayPlace: (threadId, what, hidden) => deps.say(threadId, what, hidden),

    async launch(input) {
      await deps.ready();
      const sent =
        input.attachments.length === 0 ? undefined : await deps.attached(input.attachments);
      const calls = refused(
        launching({
          ...input,
          requestId: requestId(),
          first: {
            messageId: input.messageId,
            text: input.text,
            ...(sent?.images === undefined ? {} : { images: sent.images }),
            ...(sent?.files === undefined ? {} : { files: sent.files }),
            ...(input.where === undefined ? {} : { where: input.where }),
          },
        }),
      );
      deps.launching(input.threadId, input.messageId);
      // do-code people: the workspace and the visibility the sending tab said for this launch.
      const create = {
        ...calls[0]!,
        input: {
          ...calls[0]!.input,
          ...deps.place(input.threadId, { messageId: input.messageId }),
        },
      };
      for (const call of [create, ...calls.slice(1)]) await deps.call(call, { keepalive: true });
      await sent?.sent();
      await deps.refresh(input.threadId);
      const summary = deps.summary(input.threadId);
      if (summary === undefined) throw new Error("The thread could not be started.");
      // The route leaves the draft once the row says a person wrote. The backend writes that
      // fact a moment after the message, so it is said here first.
      if ((summary.facts?.lastUserMessageAt ?? null) === null) {
        deps.put({
          ...summary,
          facts: { ...(summary.facts ?? NO_FACTS), lastUserMessageAt: Date.now() },
        });
      }
    },

    async create(input) {
      await deps.ready();
      const call = creating({ ...input, requestId: requestId() });
      await run(input.threadId, [
        {
          ...call,
          input: { ...call.input, ...deps.place(input.threadId, { command: true }) },
        },
      ]);
    },

    configure: ({ threadId, model, interactionMode }) =>
      one(
        threadId,
        model !== undefined
          ? configuring(threadId, model)
          : interactionMode !== undefined
            ? configuringMode(threadId, interactionMode)
            : { reject: "Nothing to change." },
      ),
    queueEdit: ({ threadId, queuedId, text }) =>
      one(threadId, queue.edit(threadId, queuedId, text)),
    queueRemove: ({ threadId, queuedId }) => one(threadId, queue.remove(threadId, queuedId)),
    queueReorder: ({ threadId, queuedId, beforeId }) =>
      one(threadId, queue.reorder(threadId, queuedId, beforeId)),
    queuePromote: ({ threadId, queuedId }) => one(threadId, queue.promote(threadId, queuedId)),
    queueResume: ({ threadId }) => one(threadId, queue.resume(threadId)),

    flush() {
      for (const call of unanswered.values())
        void deps.call(call, { keepalive: true }).catch(() => {});
    },
  };
}
