/**
 * What the mockups show: the workspace's apps, its threads and its computers, all made up. Home,
 * search and Agents' sidebar read the same lists, so they agree with each other.
 */

import type { Indicator } from "./status.tsx";

export type AppKey = "agents" | "machines" | "notes";

export const apps: readonly {
  readonly key: AppKey;
  readonly name: string;
  readonly href: string;
  readonly text: string;
  readonly status: string;
}[] = [
  {
    key: "agents",
    name: "Agents",
    href: "#/agents/thread",
    text: "Coding agents on the server, with threads everyone shares.",
    status: "2 working, 1 needs you",
  },
  {
    key: "machines",
    name: "Machines",
    href: "#/machines",
    text: "The computers threads run commands on.",
    status: "2 of 3 online",
  },
  {
    key: "notes",
    name: "Notes",
    href: "#/home",
    text: "Shared notes for the team and its agents.",
    status: "14 notes",
  },
];

export interface Thread {
  readonly title: string;
  readonly who: string;
  readonly when: string;
  /** BB's indicator for the row: see status.tsx. */
  readonly status?: Indicator;
}

/** Agents' threads, newest first, by when they last changed. */
export const threadGroups: readonly {
  readonly label: string;
  readonly threads: readonly Thread[];
}[] = [
  {
    label: "Today",
    threads: [
      {
        title: "Restyle the shell like BB",
        who: "Ada",
        when: "2 min ago",
        status: "runtime",
      },
      {
        title: "Fix the flaky checkout test",
        who: "Grace",
        when: "6 min ago",
        status: "waiting-for-input",
      },
      {
        title: "Machines: show the last time seen",
        who: "Ada",
        when: "1 h ago",
        status: "unread-success",
      },
      {
        title: "Speed up the search index",
        who: "Linus",
        when: "2 h ago",
        status: "unread-error",
      },
      {
        title: "Invite links that expire",
        who: "Grace",
        when: "3 h ago",
        status: "runtime",
      },
      {
        title: "Explain the upload limits",
        who: "Linus",
        when: "5 h ago",
        status: "draft",
      },
    ],
  },
  {
    label: "Yesterday",
    threads: [
      {
        title: "Release notes for 0.9",
        who: "Ada",
        when: "Yesterday",
        status: "plan-mode",
      },
      {
        title: "Bump Astryx to 0.7.17",
        who: "Grace",
        when: "Yesterday",
        status: "background-command",
      },
      {
        title: "Why is the build slow on CI",
        who: "Linus",
        when: "Yesterday",
        status: "queued-waiting",
      },
      { title: "Sign in with GitHub", who: "Ada", when: "Yesterday" },
      {
        title: "Pair the Raspberry Pi",
        who: "Grace",
        when: "Yesterday",
        status: "workflow",
      },
    ],
  },
  {
    label: "Earlier",
    threads: [
      {
        title: "Draft the apps API docs",
        who: "Ada",
        when: "Mon",
        status: "working-draft",
      },
      {
        title: "MCP clients sign in with OAuth",
        who: "Linus",
        when: "Mon",
        status: "background-agent",
      },
      {
        title: "Move the store to SQLite",
        who: "Grace",
        when: "Sun",
        status: "queued-failed",
      },
      {
        title: "A setting to leave out the server",
        who: "Ada",
        when: "Sat",
        status: "unread-success",
      },
      { title: "Clean up old worktrees", who: "Linus", when: "Fri" },
      { title: "Try pi 1.8.0", who: "Grace", when: "Fri" },
      { title: "Check the setup link", who: "Ada", when: "Thu" },
      { title: "Reconnect keeps the name", who: "Linus", when: "Thu" },
      { title: "Docs for push to publish", who: "Ada", when: "Wed" },
      { title: "Tidy the setup copy", who: "Grace", when: "Wed" },
      { title: "Members can leave", who: "Linus", when: "Tue" },
      { title: "Read the box tarball format", who: "Ada", when: "Tue" },
      { title: "Rename Do Code to Agents", who: "Grace", when: "Mon" },
      { title: "Port the theme to Astryx 0.7", who: "Linus", when: "Mon" },
    ],
  },
];

export const archivedCount = 24;

/** The latest of them, newest first: what the Archived shelf shows when it opens. */
export const archived: readonly {
  readonly title: string;
  readonly when: string;
}[] = [
  { title: "Echo model for tests", when: "Nov 28" },
  { title: "Try the Astra look", when: "Nov 27" },
  { title: "Old setup wizard", when: "Nov 24" },
  { title: "Spike: a tray app", when: "Nov 20" },
  { title: "Rename the server", when: "Nov 18" },
  { title: "Fix the pairing race", when: "Nov 15" },
];

export const computers: readonly {
  readonly name: string;
  readonly meta: string;
  readonly online: boolean;
}[] = [
  { name: "server", meta: "Linux, this one, shared", online: true },
  { name: "ada-macbook", meta: "macOS, only Ada", online: true },
  {
    name: "grace-desktop",
    meta: "Linux, shared, seen 2 hours ago",
    online: false,
  },
];

export const notes: readonly {
  readonly title: string;
  readonly meta: string;
}[] = [
  { title: "Release checklist", meta: "Linus, 1 h ago" },
  { title: "Machine names and how we pick them", meta: "Grace, last week" },
];
