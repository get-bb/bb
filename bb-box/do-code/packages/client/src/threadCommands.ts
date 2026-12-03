// What the composer asks of a thread, as the gateway's own operations: send a message (steer,
// queue or start), start a thread, change its model, thinking or mode, and edit, move, cancel or
// let go its queue. Each is said here as the calls it makes, in order; nothing is called here.
// The page's front makes them (packages/client/src/page/threadCommands.ts), with what the page holds:
// the thread's row, the pictures and files uploaded for a message, where a new thread lives.
// See docs/backend-for-front.md, "Messages, queue, steer, stop".
import type { MessageFile, MessageImage, ThreadSummary } from "@do-code/protocol";

/** One operation of the gateway, by name, with its input. */
export type Call = { op: string; input: Record<string, unknown> };
/** Why nothing is called, in words a person is shown. */
export type Refusal = { reject: string };

/** A model and how hard it thinks, as a thread is configured with them. */
export type ModelPick = { model: string; thinking?: string };

/** What a message sent while a run goes does: as the thread says, join it, or wait behind it. */
export type Delivery = "auto" | "steer" | "queue";

/** What a person sends to a thread that is already there. */
export type ThreadMessage = {
  threadId: string;
  messageId: string;
  text: string;
  /** Names the send, so that sending it again submits it once. */
  requestId: string;
  delivery: Delivery;
  /** The model the composer has chosen: the thread is configured with it first if it differs. */
  model?: ModelPick;
  /** "Implement": the proposed plan the message carries out. */
  planId?: string;
  images?: MessageImage[];
  files?: MessageFile[];
};

/** A new thread under the page's own id. */
export type NewThread = {
  threadId: string;
  requestId: string;
  model: ModelPick;
  /** The composer's mode, the thread's own from its first call. */
  interactionMode?: string;
};

/** A new thread with its first message. */
export type Launch = NewThread & {
  first: {
    messageId: string;
    text: string;
    images?: MessageImage[];
    files?: MessageFile[];
    /** Where its sender would have the thread work (a `WhereHint`), said with the message. */
    where?: unknown;
  };
};

const some = <T>(list: readonly T[] | undefined): list is T[] =>
  list !== undefined && list.length > 0;

/** The model and thinking a thread is configured with. */
export const configuring = (threadId: string, pick: ModelPick): Call => ({
  op: "threads.configure",
  input: {
    threadId,
    model: pick.model,
    ...(pick.thinking === undefined ? {} : { thinking: pick.thinking }),
  },
});

/** Whether the thread plans or does, from its next tool call on. */
export const configuringMode = (threadId: string, interactionMode: string): Call => ({
  op: "threads.configure",
  input: { threadId, interactionMode },
});

/** `threads.create` takes the page's id as `id`, and no title: Do Code names a thread itself. */
export const creating = (thread: NewThread): Call => ({
  op: "threads.create",
  input: {
    id: thread.threadId,
    model: thread.model.model,
    ...(thread.model.thinking === undefined ? {} : { thinking: thread.model.thinking }),
    requestId: thread.requestId,
    ...(thread.interactionMode === undefined ? {} : { interactionMode: thread.interactionMode }),
  },
});

/**
 * A message to a thread. One for the model and thinking the thread already has (as its row
 * says) asks no change first: the message alone is one call, which goes on though the page
 * closes.
 */
export function sending(
  message: ThreadMessage,
  now?: Pick<ThreadSummary, "model" | "thinking">,
): Call[] | Refusal {
  if (message.text.trim() === "") return { reject: "A message needs some text." };
  const calls: Call[] = [];
  if (message.model !== undefined) {
    const same =
      now !== undefined &&
      now.model === message.model.model &&
      (message.model.thinking === undefined || now.thinking === message.model.thinking);
    if (!same) calls.push(configuring(message.threadId, message.model));
  }
  calls.push({
    op: "threads.send",
    input: {
      threadId: message.threadId,
      text: message.text,
      messageId: message.messageId,
      requestId: message.requestId,
      delivery: message.delivery,
      ...(some(message.images) ? { images: message.images } : {}),
      ...(some(message.files) ? { files: message.files } : {}),
      ...(message.planId === undefined ? {} : { planId: message.planId }),
    },
  });
  return calls;
}

/** A new thread, then its first message; where the sender would have it work goes as a hint. */
export function launching(launch: Launch): Call[] | Refusal {
  const first = launch.first;
  if (first.text.trim() === "") return { reject: "A message needs some text." };
  return [
    creating(launch),
    {
      op: "threads.send",
      input: {
        threadId: launch.threadId,
        text: first.text,
        messageId: first.messageId,
        ...(some(first.images) ? { images: first.images } : {}),
        ...(some(first.files) ? { files: first.files } : {}),
        ...(first.where === undefined ? {} : { where: first.where }),
        requestId: `${launch.requestId}:initial-message`,
        delivery: "auto",
      },
    },
  ];
}

/** The queue's commands. A queued message is named by its message id. */
export const queue = {
  edit: (threadId: string, queuedId: string, text: string): Call | Refusal =>
    text.trim() === ""
      ? { reject: "A queued message needs some text." }
      : { op: "threads.queueEdit", input: { threadId, queuedId, text } },
  remove: (threadId: string, queuedId: string): Call => ({
    op: "threads.queueRemove",
    input: { threadId, queuedId },
  }),
  reorder: (threadId: string, queuedId: string, beforeId: string | null): Call => ({
    op: "threads.queueReorder",
    input: { threadId, queuedId, beforeId },
  }),
  promote: (threadId: string, queuedId: string): Call => ({
    op: "threads.queuePromote",
    input: { threadId, queuedId },
  }),
  resume: (threadId: string): Call => ({ op: "threads.queueResume", input: { threadId } }),
};
