// do-code: the inbox's order and the rail's count of it (docs/proposals/channels.md, "The
// shell"). The list is flat: what needs the person, then what is working, then the rest by the
// time each row shows, newest first.
import { useThreadShells } from "../state/entities";
import { useInboxThreads } from "../state/threadRows";
import { effectiveSnoozed } from "~/model/state/threadSettled";
import type { SidebarThreadSummary } from "../types";
import { usePeopleSidebarThreads } from "./docode/people/hooks";
import {
  filterSidebarV2VisibleThreads,
  resolveSidebarThreadStatus,
  type SidebarThreadStatus,
} from "./Sidebar.logic";

/** Where a thread's status puts it: needing the person, at work, or neither. */
export function inboxRank(status: SidebarThreadStatus): 0 | 1 | 2 {
  if (status === "approval" || status === "input") return 0;
  if (status === "working" || status === "waiting") return 1;
  return 2;
}

/** The time a row shows at its end, and the inbox is ordered by. */
export const inboxTimeOf = (
  thread: Pick<SidebarThreadSummary, "latestUserMessageAt" | "updatedAt">,
): string => thread.latestUserMessageAt ?? thread.updatedAt;

type InboxSortInput = Pick<
  SidebarThreadSummary,
  | "id"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "runtime"
  | "latestUserMessageAt"
  | "updatedAt"
>;

export function sortInboxThreads<T extends InboxSortInput>(threads: readonly T[]): T[] {
  const keyed = threads.map((thread) => ({
    thread,
    rank: inboxRank(resolveSidebarThreadStatus(thread)),
    at: Date.parse(inboxTimeOf(thread)) || 0,
  }));
  keyed.sort(
    (left, right) =>
      left.rank - right.rank || right.at - left.at || left.thread.id.localeCompare(right.thread.id),
  );
  return keyed.map(({ thread }) => thread);
}

/** How many of the inbox's threads need the person: the count on the rail's Inbox tab. */
export function useInboxWaitingCount(): number {
  const threads = filterSidebarV2VisibleThreads(
    usePeopleSidebarThreads(useInboxThreads(useThreadShells())),
  );
  const now = new Date().toISOString();
  return threads.filter(
    (thread) =>
      thread.settledOverride !== "settled" &&
      !effectiveSnoozed(thread, { now }) &&
      inboxRank(resolveSidebarThreadStatus(thread)) === 0,
  ).length;
}
