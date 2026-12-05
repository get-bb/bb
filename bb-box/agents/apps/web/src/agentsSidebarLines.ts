// agents: the sidebar's list, as BB draws its own (docs/restyle.md): every thread is one 28px
// line, its title and its state's glyph at its end, and the threads that are not put away are
// grouped by when they last changed (Today, Yesterday, Earlier), the pinned ones first, under a
// small label each. Every group is drawn alike: none is a heading over the others. A snoozed
// thread is left out until it wakes, then is in its day again; the settled are in Archived at
// the foot, with the archived (SidebarChrome.tsx). Cards, a thread on two lines, are the other
// way a person may list them (Agents' settings, Threads), with Snoozed and Settled sections.
import type {
  SidebarListItem,
  SidebarSection,
} from "./components/Sidebar.logic";

export type SidebarLineGroup = "pinned" | "today" | "yesterday" | "earlier";

export const SIDEBAR_LINE_GROUPS: readonly SidebarLineGroup[] = [
  "pinned",
  "today",
  "yesterday",
  "earlier",
];

export const SIDEBAR_LINE_GROUP_LABEL: Record<SidebarLineGroup, string> = {
  pinned: "Pinned",
  today: "Today",
  yesterday: "Yesterday",
  earlier: "Earlier",
};

/** The start of the local day `at` is in. */
const startOfDay = (at: number): number => {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};

/**
 * The group a thread is listed under: pinned, or the day it last changed, by the person's own
 * calendar (a time in the future, from a clock ahead of this one, is today).
 */
export function sidebarLineGroup(
  section: SidebarSection,
  changedAt: number,
  now: number,
): SidebarLineGroup {
  if (section === "pinned") return "pinned";
  const today = startOfDay(now);
  if (Number.isNaN(changedAt) || changedAt >= today) return "today";
  const yesterday = startOfDay(today - 1);
  return changedAt >= yesterday ? "yesterday" : "earlier";
}

export const sidebarLineMarker = (group: SidebarLineGroup) =>
  `lines-${group}` as const;

/**
 * The rows of the threads that are not snoozed or settled, grouped, with a label before each
 * group that has any. Within a day the latest change is first; the pinned keep the order they
 * were given in (the person's own). Each keeps the section it is in, which is what its row's
 * actions go by.
 */
export function sidebarLineItems<Thread>(input: {
  readonly threads: ReadonlyArray<{
    readonly thread: Thread;
    readonly section: SidebarSection;
  }>;
  readonly keyOf: (thread: Thread) => string;
  /** When the thread last changed, as the row's time says (milliseconds). */
  readonly changedAtOf: (thread: Thread) => number;
  readonly now: number;
}): SidebarListItem[] {
  const groups = new Map<
    SidebarLineGroup,
    { at: number; order: number; item: SidebarListItem }[]
  >();
  for (const [order, { thread, section }] of input.threads.entries()) {
    const at = input.changedAtOf(thread);
    const group = sidebarLineGroup(section, at, input.now);
    const rows = groups.get(group) ?? [];
    rows.push({
      at: Number.isNaN(at) ? 0 : at,
      order,
      item: { kind: "thread", key: input.keyOf(thread), section },
    });
    groups.set(group, rows);
  }
  return SIDEBAR_LINE_GROUPS.flatMap((group): SidebarListItem[] => {
    const rows = groups.get(group);
    if (rows === undefined) return [];
    if (group !== "pinned")
      rows.sort(
        (left, right) => right.at - left.at || left.order - right.order,
      );
    return [
      { kind: "marker", marker: sidebarLineMarker(group) },
      ...rows.map(({ item }) => item),
    ];
  });
}
