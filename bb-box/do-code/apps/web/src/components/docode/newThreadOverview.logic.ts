/**
 * Do Code's own: what the new thread page shows under the composer, apart from drawing it. The
 * shapes are the server's: `github.pullRequests` (`plugins/github/contract.ts`) and
 * `users.activity`.
 */

export type MyPullRequestState = "open" | "draft" | "merged" | "closed";

export interface MyPullRequest {
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  readonly state: MyPullRequestState;
  readonly url: string;
  readonly updatedAt: number;
  readonly mergedAt: number | null;
}

export interface MyPullRequests {
  readonly connected: boolean;
  readonly items: ReadonlyArray<MyPullRequest>;
  readonly nextPage: number | null;
  readonly mergedSinceCount?: number;
}

export interface UserActivity {
  readonly since: number;
  /** `[hour, count]`: the start of a UTC hour in ms, and the messages written in it. */
  readonly hours: ReadonlyArray<readonly [number, number]>;
}

export type PullRequestTab = "open" | "merged" | "all";

export const PULL_REQUEST_TABS: ReadonlyArray<{
  readonly id: PullRequestTab;
  readonly label: string;
}> = [
  { id: "open", label: "Open" },
  { id: "merged", label: "Merged" },
  { id: "all", label: "All" },
];

/** Open counts drafts: both are still to be done. */
export const inTab = (tab: PullRequestTab, pull: MyPullRequest): boolean =>
  tab === "all" ||
  (tab === "open"
    ? pull.state === "open" || pull.state === "draft"
    : pull.state === tab);

const startOfDay = (at: number): number => {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};

/** The first moment of the month `at` is in, in local time; `back` months earlier. */
export const startOfMonth = (at: number, back = 0): number => {
  const day = new Date(at);
  return new Date(day.getFullYear(), day.getMonth() - back, 1).getTime();
};

/** Which heading a pull request goes under, by its last change, in local days. */
export function dayGroup(at: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "This week";
  return "Earlier";
}

/** Pull requests under their day's heading, in the order given (newest change first). */
export function groupByDay(
  pulls: ReadonlyArray<MyPullRequest>,
  now: number,
): ReadonlyArray<{
  readonly label: string;
  readonly pulls: ReadonlyArray<MyPullRequest>;
}> {
  const groups: { label: string; pulls: MyPullRequest[] }[] = [];
  for (const pull of pulls) {
    const label = dayGroup(pull.updatedAt, now);
    const last = groups.at(-1);
    if (last !== undefined && last.label === label) last.pulls.push(pull);
    else groups.push({ label, pulls: [pull] });
  }
  return groups;
}

/** "now", "4m", "3h", "2d", then the date. */
export function shortAge(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(at).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

/** Messages written from `from` (inclusive) to `to` (exclusive). */
export const messagesBetween = (
  activity: UserActivity,
  from: number,
  to: number,
): number =>
  activity.hours.reduce(
    (sum, [hour, count]) => (hour >= from && hour < to ? sum + count : sum),
    0,
  );

/**
 * This month's messages, and how that compares with as far into last month. No comparison
 * where last month had none: the count began this month, or nothing was written.
 */
export function monthOfMessages(
  activity: UserActivity,
  now: number,
): { readonly count: number; readonly change: number | null } {
  const thisMonth = startOfMonth(now);
  const lastMonth = startOfMonth(now, 1);
  const count = messagesBetween(activity, thisMonth, now + 1);
  const before = messagesBetween(
    activity,
    lastMonth,
    Math.min(thisMonth, lastMonth + (now - thisMonth) + 1),
  );
  return {
    count,
    change: before === 0 ? null : Math.round(((count - before) / before) * 100),
  };
}
