import type { PromptInput, QueuedMessageSystemNotice } from "@bb/domain";
import {
  CHILD_THREAD_TURN_NOTIFICATION_COALESCE_KEY,
  mergeReturnedChildThreadTurnNotifications,
} from "./child-thread-notifications.js";
import {
  THREAD_OWNERSHIP_NOTICE_COALESCE_KEY,
  mergeReturnedThreadOwnershipNotices,
} from "./thread-ownership.js";

export type CoalescedNoticeMergeResult =
  | {
      kind: "merged";
      notice: {
        coalesceState: string;
        content: PromptInput[];
        systemNotice: QueuedMessageSystemNotice;
      };
    }
  | { kind: "withdrawn" };

export function isMergeableCoalescedNoticeKey(coalesceKey: string): boolean {
  return (
    coalesceKey === CHILD_THREAD_TURN_NOTIFICATION_COALESCE_KEY ||
    coalesceKey === THREAD_OWNERSHIP_NOTICE_COALESCE_KEY
  );
}

export function mergeReturnedCoalescedNotice(args: {
  coalesceKey: string;
  existingStoredState: string;
  returnedStoredState: string;
}): CoalescedNoticeMergeResult | null {
  if (args.coalesceKey === CHILD_THREAD_TURN_NOTIFICATION_COALESCE_KEY) {
    const merged = mergeReturnedChildThreadTurnNotifications({
      existingStoredState: args.existingStoredState,
      returnedStoredState: args.returnedStoredState,
    });
    if (merged === null) {
      return null;
    }
    return {
      kind: "merged",
      notice: {
        coalesceState: JSON.stringify(merged.state),
        content: merged.input,
        systemNotice: merged.notice,
      },
    };
  }
  if (args.coalesceKey === THREAD_OWNERSHIP_NOTICE_COALESCE_KEY) {
    const merged = mergeReturnedThreadOwnershipNotices({
      existingStoredState: args.existingStoredState,
      returnedStoredState: args.returnedStoredState,
    });
    if (merged === null || merged.kind === "withdrawn") {
      return merged;
    }
    return {
      kind: "merged",
      notice: {
        coalesceState: JSON.stringify(merged.notice.state),
        content: merged.notice.input,
        systemNotice: merged.notice.notice,
      },
    };
  }
  return null;
}
