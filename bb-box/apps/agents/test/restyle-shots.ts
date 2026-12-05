/**
 * Pictures of Agents' screens for the restyle (docs/restyle.md, phase 2c), for a person to look
 * at beside the mockups in spikes/bb-look-opus (mock-agents-*): not a test. It starts the
 * platform from source with Agents (on the echo model, with written-out replies) and Machines,
 * seeds it as the mockups are (two people, threads in many states over several days, tool
 * calls, code and a plan, archived threads), and writes <folder>/agents-<screen>-<light|dark>.png
 * in Chromium at 1440 by 900: a thread, a thread with Archived open, a new thread, and Agents'
 * settings.
 *
 *   BB_BOX_TEST_PORT=21100 node --experimental-transform-types test/restyle-shots.ts [folder]
 *
 * With --hold it stays up after the pictures, for a person to look around (its address and
 * Ada's cookies are written to <folder>/hold.json), and takes the pictures again at each line
 * read from its input. Run pnpm build first: the platform serves the built shell, and Agents
 * its built page.
 */
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import type { ThreadState } from "@bb-box/agents-protocol";
import { launch } from "../../../platform/test/browsers.ts";
import {
  appsDir,
  cleanUp,
  Person,
  type Running,
  startPlatform,
  tempDir,
} from "../../../platform/test/platform.ts";
import { machinesApp } from "../../machines/test/helpers.ts";
import { agentsApp } from "./backend.ts";
import { Client, echoEnv, requestId } from "./helpers.ts";

const folder =
  process.argv.slice(2).find((arg) => !arg.startsWith("--")) ??
  "/tmp/agents-restyle-shots";
const hold = process.argv.includes("--hold");
mkdirSync(folder, { recursive: true });

// Playwright's types, as the platform's browsers give them: this app does not depend on it.
type Browser = Awaited<ReturnType<typeof launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

const wide = { viewport: { width: 1440, height: 900 } };
const schemes = ["light", "dark"] as const;

/** The open thread of the mockup: Ada asks, the agent works, she answers it. */
const restyle = {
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
const replies = {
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
type Seed = {
  readonly title: string;
  readonly by: "ada" | "grace";
  readonly daysAgo: number;
  /** What it was asked: by default its title. */
  readonly text?: string;
  readonly archived?: boolean;
  /** Not yet read by Ada. */
  readonly unread?: boolean;
};
const before: readonly Seed[] = [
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
  { title: "Clean up old worktrees", by: "ada", daysAgo: 5 },
  { title: "Try pi 1.8.0", by: "grace", daysAgo: 5 },
  { title: "Check the setup link", by: "ada", daysAgo: 6 },
  { title: "Reconnect keeps the name", by: "grace", daysAgo: 6 },
  { title: "Docs for push to publish", by: "ada", daysAgo: 7 },
  { title: "Tidy the setup copy", by: "ada", daysAgo: 8 },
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

// The server's computer works in this home: its package's "check" runs until the pictures are
// taken (the agent waits for it), so that thread is at work in them.
const home = tempDir("home");
writeFileSync(
  join(home, "package.json"),
  JSON.stringify({ name: "bb-box", scripts: { check: "sleep 3600" } }),
);
const ui = join(home, "packages", "ui", "src");
mkdirSync(ui, { recursive: true });
writeFileSync(join(ui, "styles.css"), ".bbx-sheet { border-radius: 12px; }\n");
writeFileSync(join(ui, "bbTheme.ts"), "export const bbTheme = neutral;\n");

const env = {
  ...echoEnv,
  HOME: home,
  AGENTS_ECHO_REPLIES: JSON.stringify(replies),
};
const apps = appsDir(agentsApp, machinesApp);
const dataDir = tempDir("data");

const start = async () => {
  const running = await startPlatform({ apps, env, dataDir });
  await running.waitFor(/\[agents\] ready/, 60_000);
  await running.waitFor(/\[machines\] ready/, 60_000);
  return running;
};

/** Waits until a thread is as done says. */
const until = async (
  client: Client,
  threadId: string,
  done: (state: ThreadState) => boolean,
  timeoutMs = 60_000,
) => {
  const view = await client.follow(threadId);
  try {
    await view.until(done, timeoutMs);
  } finally {
    view.events.close();
  }
};
const atRest = (state: ThreadState) =>
  !state.busy &&
  state.status !== "working" &&
  state.messages.at(-1)?.role === "assistant";

let platform: Running = await start();
let browser: Browser | undefined;
try {
  // Ada makes the workspace; Grace joins it by a link.
  const ada = new Person(platform.url);
  const made = await ada.signUp("Ada Lovelace", "ada@example.com", {
    setup: platform.setupToken!,
  });
  if (made.status !== 200) throw new Error(JSON.stringify(made.body));
  const { body: invitation } = await ada.call("POST", "/shell/invitations");
  const grace = new Person(platform.url);
  const joined = await grace.signUp("Grace Hopper", "grace@example.com", {
    invitation: invitation.token,
  });
  if (joined.status !== 200) throw new Error(JSON.stringify(joined.body));
  const workspace = (await ada.call("GET", "/shell/me")).body.workspace
    .id as string;
  const first = {
    ada: new Client(platform, ada, workspace),
    grace: new Client(platform, grace, workspace),
  };

  // The threads before today, each answered; then, with the platform stopped, each is moved
  // back to its day in Agents' store.
  const ids = new Map<string, string>();
  for (const seed of before) {
    const client = first[seed.by];
    const thread = (await client.ok("threads.create", {
      text: seed.text ?? seed.title + ".",
      requestId: requestId(),
    })) as { id: string };
    ids.set(seed.title, thread.id);
    await until(client, thread.id, (state) =>
      seed.text?.startsWith("/fail") === true ? !state.busy : atRest(state),
    );
    await client.ok("threads.update", {
      threadId: thread.id,
      title: seed.title,
    });
    if (seed.unread !== true)
      await first.ada.ok("threads.markRead", { threadId: thread.id });
    if (seed.archived === true)
      await client.ok("threads.archive", { threadId: thread.id });
  }
  await platform.stop();
  const agentsData = join(dataDir, "apps", "agents");
  const store = readdirSync(agentsData, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".sqlite"))
    .map((file) => new DatabaseSync(join(agentsData, file)))
    .find((one) => {
      const found = one
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agents_threads'",
        )
        .get();
      if (found === undefined) one.close();
      return found !== undefined;
    });
  if (store === undefined) throw new Error("Agents' store was not found.");
  const db = store;
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  for (const [index, seed] of before.entries()) {
    // A few minutes apart within a day, the first listed the latest.
    const at = now - seed.daysAgo * day - index * 7 * 60 * 1000;
    const id = ids.get(seed.title)!;
    // What a list shows of it (its facts) moves by as much as the thread does.
    const row = db
      .prepare("SELECT updated_at, facts FROM agents_threads WHERE id = ?")
      .get(id) as { updated_at: number; facts: string | null };
    const by = at - row.updated_at;
    const facts = JSON.parse(row.facts ?? "{}") as Record<string, unknown>;
    const move = (value: unknown) =>
      typeof value === "number" ? value + by : value;
    const shifted = JSON.stringify(facts, (key, value: unknown) =>
      key === "at" || key.endsWith("At") ? move(value) : value,
    );
    db.prepare(
      "UPDATE agents_threads SET created_at = ?, updated_at = ?, archived_at = CASE WHEN archived_at IS NULL THEN NULL ELSE ? END, facts = ? WHERE id = ?",
    ).run(at - 60_000, at, at, row.facts === null ? null : shifted, id);
    db.prepare(
      "UPDATE agents_thread_users SET visited_at = CASE WHEN visited_at IS NULL THEN NULL ELSE ? END, inbox_at = CASE WHEN inbox_at IS NULL THEN NULL ELSE ? END, created_at = ?, updated_at = ? WHERE thread_id = ?",
    ).run(at + 1000, at - 60_000, at - 60_000, at, id);
  }
  db.close();
  platform = await start();
  // The same people on the platform started again, with their cookies.
  const again = (person: Person) => {
    const moved = new Person(platform.url);
    moved.cookies = person.cookies;
    return moved;
  };
  const adaNow = again(ada);
  const today = {
    ada: new Client(platform, adaNow, workspace),
    grace: new Client(platform, again(grace), workspace),
  };

  // Today's, oldest first.
  const create = async (by: "ada" | "grace", text: string, title: string) => {
    const thread = (await today[by].ok("threads.create", {
      text,
      requestId: requestId(),
    })) as { id: string };
    await today[by].ok("threads.update", { threadId: thread.id, title });
    return thread.id;
  };
  const uploads = await create(
    "ada",
    "Why is the upload limit 25 MB?",
    "Explain the upload limits",
  );
  await until(today.ada, uploads, atRest);
  await today.ada.ok("threads.markRead", { threadId: uploads });
  await create("grace", "/hang", "Invite links that expire");
  const search = await create(
    "ada",
    "/fail The search index ran out of memory.",
    "Speed up the search index",
  );
  await until(today.ada, search, (state) => !state.busy);
  const seen = await create(
    "grace",
    "Show when each computer was last seen.",
    "Machines: show the last time seen",
  );
  await until(today.grace, seen, atRest);
  const flaky = await create(
    "ada",
    "/tool ask_user " +
      JSON.stringify({
        question:
          "Which checkout test fails: the one with a card, or the one with a saved address?",
        choices: ["With a card", "With a saved address"],
      }),
    "Fix the flaky checkout test",
  );
  const open = await create("ada", restyle.ask, restyle.title);
  await until(today.ada, open, atRest);
  await today.ada.ok("threads.markRead", { threadId: open });
  // Only its creator writes in a thread (single-player): Ada answers.
  await today.ada.ok("threads.send", {
    threadId: open,
    text: restyle.follow,
    requestId: requestId(),
  });
  await until(today.ada, open, (state) =>
    JSON.stringify(state.messages.at(-1) ?? {}).includes("pnpm check"),
  );
  await until(today.ada, flaky, (state) =>
    JSON.stringify(state).includes("Which checkout test"),
  );

  browser = await launch("chromium");
  const shoot = async () => {
    for (const scheme of schemes) {
      const context = await browser!.newContext({
        ...wide,
        colorScheme: scheme,
      });
      await context.addCookies(
        [...adaNow.cookies].map(([name, value]) => ({
          name,
          value,
          url: platform.url,
        })),
      );
      const page = await context.newPage();
      const frame = page.frameLocator("iframe.app-frame");
      const shot = async (name: string) => {
        // Away from the rows, so that nothing is drawn hovered.
        await page.mouse.move(1439, 899);
        await page.waitForTimeout(800);
        await page.screenshot({
          path: join(folder, "agents-" + name + "-" + scheme + ".png"),
        });
      };
      await page.goto(platform.url + "/a/agents/" + open);
      await frame
        .getByText("Define a bb theme")
        .first()
        .waitFor({ timeout: 30_000 });
      // What the browser keeps is kept for the person (users.kept): Archived is shut first.
      await showArchived(page, false);
      await shot("thread");
      await showArchived(page, true);
      await shot("archived");
      await showArchived(page, false);
      await page.goto(platform.url + "/a/agents/");
      await frame.getByRole("textbox").first().waitFor({ timeout: 30_000 });
      await shot("new");
      await page.goto(platform.url + "/a/agents/settings/models");
      await page.waitForTimeout(2500);
      await shot("settings");
      await context.close();
    }
    console.log("Written to " + folder);
  };
  await shoot();

  if (hold) {
    writeFileSync(
      join(folder, "hold.json"),
      JSON.stringify({
        url: platform.url,
        open,
        cookies: [...adaNow.cookies],
      }),
    );
    console.log("Holding at " + platform.url + "/a/agents/" + open);
    for await (const line of createInterface({ input: process.stdin })) {
      if (line.trim() === "q") break;
      await shoot().catch((error: unknown) => console.error(error));
    }
  }
} finally {
  await browser?.close();
  await platform.stop();
  await cleanUp();
}

/** Opens or shuts the Archived shelf at the foot of the sidebar. */
async function showArchived(page: Page, open: boolean) {
  const shelf = page
    .frameLocator("iframe.app-frame")
    .getByRole("button", { name: /^Archived/ })
    .first();
  await shelf.waitFor({ timeout: 30_000 });
  if ((await shelf.getAttribute("aria-expanded")) === String(open)) return;
  await shelf.click();
  await page.waitForTimeout(600);
}
