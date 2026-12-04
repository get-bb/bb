// do-code: the single-line sidebar. An alternative to the default cards that a person switches
// to from the sidebar's header: every thread is one line, its title, and the threads that are
// not put away are grouped by what they are doing (needs input, working, completed) under a
// plain heading each, as Claude Code's desktop app lists its sessions. The snoozed and the
// settled shelves stay as the cards have them, under those.
import type {
  SidebarListItem,
  SidebarSection,
  SidebarThreadStatus,
} from "./components/Sidebar.logic";

export type SidebarLineGroup = "needs-input" | "working" | "completed";

export const SIDEBAR_LINE_GROUPS: readonly SidebarLineGroup[] = [
  "needs-input",
  "working",
  "completed",
];

export const SIDEBAR_LINE_GROUP_LABEL: Record<SidebarLineGroup, string> = {
  "needs-input": "Needs input",
  working: "Working",
  completed: "Completed",
};

/** The group a thread is listed under: what it waits on a person for comes first. */
export function sidebarLineGroup(
  status: SidebarThreadStatus,
): SidebarLineGroup {
  if (status === "approval" || status === "input") return "needs-input";
  if (status === "working" || status === "waiting") return "working";
  return "completed";
}

export const sidebarLineMarker = (group: SidebarLineGroup) =>
  `lines-${group}` as const;

/**
 * The rows of the threads that are not snoozed or settled, grouped, with a heading before
 * each group that has any. Within a group the threads keep the order they were given in
 * (pinned first, then the person's own order), and each keeps the section it is in, which is
 * what its row's actions go by.
 */
export function sidebarLineItems<Thread>(input: {
  readonly threads: ReadonlyArray<{
    readonly thread: Thread;
    readonly section: SidebarSection;
  }>;
  readonly keyOf: (thread: Thread) => string;
  readonly statusOf: (thread: Thread) => SidebarThreadStatus;
}): SidebarListItem[] {
  const groups = new Map<SidebarLineGroup, SidebarListItem[]>();
  for (const { thread, section } of input.threads) {
    const group = sidebarLineGroup(input.statusOf(thread));
    const rows = groups.get(group) ?? [];
    rows.push({ kind: "thread", key: input.keyOf(thread), section });
    groups.set(group, rows);
  }
  return SIDEBAR_LINE_GROUPS.flatMap((group): SidebarListItem[] => {
    const rows = groups.get(group);
    return rows === undefined
      ? []
      : [{ kind: "marker", marker: sidebarLineMarker(group) }, ...rows];
  });
}

/**
 * What a line shows at its end: what the thread waits on a person for, or that it failed; else,
 * at rest, the computer it works on. Every place in bb box is somebody's computer, whatever it
 * is called: the app starts no sandboxes.
 */
export type SidebarLineEnd =
  | "approval"
  | "input"
  | "failed"
  | "computer"
  | null;

export function sidebarLineEnd(
  status: SidebarThreadStatus | null,
  machine: string | null,
): SidebarLineEnd {
  if (status === "approval" || status === "input") return status;
  if (status === "failed" || status === "limited") return "failed";
  if (machine === null || status === "working" || status === "waiting")
    return null;
  return "computer";
}
