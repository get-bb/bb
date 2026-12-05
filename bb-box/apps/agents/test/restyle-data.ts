/**
 * What Agents' restyle pictures are seeded with: the open thread of the mockups, the echo
 * model's written-out replies, and the threads before today (restyle-shots.ts and
 * restyle-preview.ts).
 */
/** The open thread of the mockup: Ada asks, the agent works, she answers it. */
export const restyle = {
  title: "Restyle the shell like BB",
  ask: "Make the shell look like BB: the rail, a flat sidebar, a 48px header. Keep Astryx.",
  follow: "Yes, and keep the dark mode as BB has it.",
};
const themeCode = [
  "export const bbTheme = defineTheme({",
  '  name: "bb",',
  "  extends: neutralTheme,",
  '  tokens: { "--color-background-body": bb.canvas },',
  "});",
].join("\n");

/** The echo model's written-out replies, by the message they answer. */
export const replies = {
  [restyle.ask]: {
    tools: [
      {
        name: "bash",
        args: { command: "grep -rn 'bbx-sheet' packages/ui/src" },
      },
      { name: "read", args: { path: "packages/ui/src/styles.css" } },
      {
        name: "edit",
        args: {
          path: "packages/ui/src/bbTheme.ts",
          edits: [{ oldText: "neutral", newText: "bb" }],
        },
      },
    ],
    text: [
      "The look lives in one place, `@bb-box/ui`, so the shell and every app follow it. Most of BB is tokens: its canvas, ink and the grays mixed between them map one for one onto Astryx's roles.",
      "",
      "## Plan",
      "",
      "1. Define a bb theme over Astryx's neutral one, with BB's values.",
      "2. Drop the floating sheet: the view sits on the canvas, edge to edge.",
      "3. Give the sidebar, header and rows BB's sizes in the shared pieces.",
      "",
      "```typescript",
      themeCode,
      "```",
    ].join("\n"),
  },
  [restyle.follow]: {
    // Waited for (a timeout), not moved to the background: the turn is at work while it runs.
    tools: [{ name: "bash", args: { command: "pnpm check", timeout: 600 } }],
    text: "Checked.",
  },
  "Why is the upload limit 25 MB?": {
    text: "It is a message's file's limit: `uploads.place` refuses a larger file, in words.",
  },
};

/** A thread that changed before today: whose, how many days ago, and how it ends. */
export type Seed = {
  readonly title: string;
  readonly by: "ada" | "grace";
  readonly daysAgo: number;
  /** What it was asked: by default its title. */
  readonly text?: string;
  readonly archived?: boolean;
  /** Not yet read by Ada. */
  readonly unread?: boolean;
  /** Settled by Ada: in Archived at the foot, with the archived. */
  readonly settled?: boolean;
  /** Snoozed by Ada for two days: out of the list until then. */
  readonly snoozed?: boolean;
};
export const before: readonly Seed[] = [
  { title: "Release notes for 0.9", by: "ada", daysAgo: 1 },
  { title: "Bump Astryx to 0.7.17", by: "ada", daysAgo: 1 },
  { title: "Why is the build slow on CI", by: "grace", daysAgo: 1 },
  { title: "Sign in with GitHub", by: "ada", daysAgo: 1 },
  { title: "Pair the Raspberry Pi", by: "grace", daysAgo: 1 },
  { title: "Draft the apps API docs", by: "ada", daysAgo: 3 },
  { title: "MCP clients sign in with OAuth", by: "ada", daysAgo: 3 },
  {
    title: "Move the store to SQLite",
    by: "ada",
    daysAgo: 4,
    text: "/fail The model's provider stopped answering.",
    unread: true,
  },
  {
    title: "A setting to leave out the server",
    by: "grace",
    daysAgo: 4,
    unread: true,
  },
  { title: "Clean up old worktrees", by: "ada", daysAgo: 5, settled: true },
  { title: "Try pi 1.8.0", by: "grace", daysAgo: 5 },
  { title: "Check the setup link", by: "ada", daysAgo: 6 },
  { title: "Reconnect keeps the name", by: "grace", daysAgo: 6 },
  { title: "Docs for push to publish", by: "ada", daysAgo: 7, snoozed: true },
  { title: "Tidy the setup copy", by: "ada", daysAgo: 8, settled: true },
  { title: "Members can leave", by: "grace", daysAgo: 9 },
  { title: "Echo model for tests", by: "ada", daysAgo: 10, archived: true },
  { title: "Try the Astra look", by: "ada", daysAgo: 11, archived: true },
  { title: "Old setup wizard", by: "grace", daysAgo: 14, archived: true },
  { title: "Spike: a tray app", by: "ada", daysAgo: 18, archived: true },
  { title: "Rename the server", by: "ada", daysAgo: 20, archived: true },
  { title: "Fix the pairing race", by: "grace", daysAgo: 23, archived: true },
  { title: "Retry a stuck upload", by: "ada", daysAgo: 25, archived: true },
  { title: "A log of who signed in", by: "ada", daysAgo: 28, archived: true },
];
