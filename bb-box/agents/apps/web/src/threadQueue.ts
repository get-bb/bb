// agents: a thread's queue as the composer's queue strip draws it, read from the thread's own
// runs (`threadRunsOf` in @bb-box/agents-client/runs): the messages waiting for the run at work, in
// their order, the run at work they may be made a steer of, and which of a person's messages the
// thread has heard of (so that the composer's own copy of one it sent is let go).
import type { ThreadRun, ThreadRuns } from "@bb-box/agents-client/runs";
import { userMessageIdOf } from "@bb-box/agents-client/runs";
import type { ChatMessage, ThreadState } from "@bb-box/agents-protocol";
import type {
  ChatAttachment,
  MessageId,
  RunId,
} from "@bb-box/agents-shared/types";

import { userMessageContent } from "./threadTimeline";

export type QueuedRun = {
  readonly runId: RunId;
  /** The id of the message waiting: what an edit of it names. */
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
};

export type ThreadQueue = {
  /** The run at work, which a queued message can be made a steer of; null at rest. */
  readonly activeRunId: RunId | null;
  /** The messages waiting, in the order they will be sent. */
  readonly queued: ReadonlyArray<QueuedRun>;
  /**
   * The person's messages the thread says: those of its chat, the steers waiting for the run's
   * next step, and the queued ones (also those that left the queue undelivered).
   */
  readonly heard: ReadonlySet<string>;
};

export const NO_QUEUE: ThreadQueue = {
  activeRunId: null,
  queued: [],
  heard: new Set(),
};

const made = new WeakMap<ThreadRuns, ThreadQueue>();

/**
 * The thread's queue (memoized by the runs' identity, which the page makes once for each moment
 * of the thread). Agents' threads can always reorder their queue and have any queued message
 * made a steer of the run at work.
 */
export function threadQueueOf(
  threadId: string,
  state: Pick<ThreadState, "messages"> | undefined,
  runs: ThreadRuns | undefined,
): ThreadQueue {
  if (state === undefined || runs === undefined) return NO_QUEUE;
  const known = made.get(runs);
  if (known !== undefined) return known;
  const ordinal = new Map(
    runs.runs.map((run, index) => [run, index + 1] as const),
  );
  // A queued message the chat already holds (a steer the run took in) reads as it is there.
  const said = new Map<string, ChatMessage>();
  for (const message of state.messages) {
    if (message.role === "user") said.set(userMessageIdOf(message), message);
  }
  const queuedRun = (run: ThreadRun): QueuedRun => {
    const message = said.get(run.userMessageId);
    const content =
      message === undefined
        ? { text: run.queued?.text ?? "Queued message", attachments: [] }
        : userMessageContent(threadId, message);
    return {
      runId: run.id as RunId,
      messageId: run.userMessageId as MessageId,
      text: content.text,
      attachments: content.attachments as ReadonlyArray<ChatAttachment>,
    };
  };
  const queued = runs.runs
    .filter((run) => run.status === "queued")
    .toSorted(
      (left, right) =>
        (left.position ?? ordinal.get(left)!) -
          (right.position ?? ordinal.get(right)!) ||
        ordinal.get(left)! - ordinal.get(right)!,
    )
    .map(queuedRun);
  const heard = new Set(runs.said);
  for (const run of runs.runs)
    if (run.queued !== undefined) heard.add(run.queued.id);
  const queue: ThreadQueue = {
    activeRunId: (runs.runs.findLast((run) => run.status === "running")?.id ??
      null) as RunId | null,
    queued,
    heard,
  };
  made.set(runs, queue);
  return queue;
}
