import { afterCommit } from "@bb/db";
import type {
  PromptInput,
  QueuedMessageSystemNotice,
  ResolvedThreadExecutionOptions,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { queueOf } from "./message-queue.js";
import { sendNoticeWithoutQueue } from "./unqueued-notice.js";

export interface CoalescedNotice<State> {
  input: PromptInput[];
  notice: QueuedMessageSystemNotice;
  state: State;
}

export interface PostCoalescedSystemNoticeArgs<State> {
  coalesceKey: string;
  execution: ResolvedThreadExecutionOptions;
  merge: (previous: State | null) => CoalescedNotice<State> | null;
  parseState: (stored: string) => State;
  threadId: string;
  windowMs: number;
}

export function postCoalescedSystemNotice<State>(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: PostCoalescedSystemNoticeArgs<State>,
): void {
  const queue = queueOf(deps.db);
  if (queue === undefined) {
    const next = args.merge(null);
    if (next === null) return;
    afterCommit(deps.db, () => {
      void sendNoticeWithoutQueue(deps, {
        input: next.input,
        notice: next.notice,
        threadId: args.threadId,
      });
    });
    return;
  }
  const { model, reasoningLevel, permissionMode, serviceTier } = args.execution;
  queue.notice({
    threadId: args.threadId,
    key: args.coalesceKey,
    windowMs: args.windowMs,
    execution: { model, reasoningLevel, permissionMode, serviceTier },
    merge(earlier) {
      const next = args.merge(
        earlier === null ? null : args.parseState(earlier),
      );
      return (
        next && {
          content: next.input,
          notice: next.notice,
          state: JSON.stringify(next.state),
        }
      );
    },
  });
}
