/**
 * A live preview of the restyle for a person to look around in: not a test. It starts the
 * platform from source with Agents (on the echo model), Machines and the hello app, seeds it with
 * the shell's sample content (platform/test/restyle-seed.ts: members, apps, computers, Recent)
 * and with Agents' (restyle-data.ts: threads over several days, in every state, and archived
 * ones), and keeps running until stopped. Sign in as the owner: ada@example.com, "correct horse".
 *
 *   PREVIEW_PORT=21300 PREVIEW_URL=https://... node --experimental-transform-types \
 *     test/restyle-preview.ts
 *
 * With PREVIEW_URL, a preview behind a proxy (a port share): seeded on its own address (the
 * shell's seed connects an MCP client there), it is started again with that address as its
 * public one (BB_BOX_URL) and BB_BOX_TRUST_PROXY, then Agents' threads are seeded. Run pnpm
 * build first: the platform serves the built shell, and Agents its built page.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ThreadState } from "@bb-box/agents-protocol";
import {
  appsDir,
  helloApp,
  Person,
  startPlatform,
  tempDir,
} from "../../../platform/test/platform.ts";
import { seedDemo } from "../../../platform/test/restyle-seed.ts";
import { machinesApp } from "../../machines/test/helpers.ts";
import { agentsApp } from "./backend.ts";
import { Client, echoEnv, requestId } from "./helpers.ts";
import { before, replies, restyle } from "./restyle-data.ts";

// The server's computer works in this home: its package's "check" runs for a day, so that the
// open thread stays at work.
const home = tempDir("home");
writeFileSync(
  join(home, "package.json"),
  JSON.stringify({ name: "bb-box", scripts: { check: "sleep 86400" } }),
);
const ui = join(home, "packages", "ui", "src");
mkdirSync(ui, { recursive: true });
writeFileSync(join(ui, "styles.css"), ".bbx-sheet { border-radius: 12px; }\n");
writeFileSync(join(ui, "bbTheme.ts"), "export const bbTheme = neutral;\n");
// The shell's seed holds its working threads on this file while it is there.
const stall = join(tempDir("restyle-echo"), "hold");
writeFileSync(stall, "");

const port = Number(process.env.PREVIEW_PORT ?? 21300);
const publicUrl = process.env.PREVIEW_URL;
delete process.env.BB_BOX_URL;
const dataDir = tempDir("data");
const start = async (behind: boolean) => {
  const running = await startPlatform({
    apps: appsDir(agentsApp, machinesApp, helloApp),
    port,
    dataDir,
    env: {
      ...(behind && publicUrl !== undefined
        ? { BB_BOX_URL: publicUrl, BB_BOX_TRUST_PROXY: "1" }
        : {}),
      ...echoEnv,
      HOME: home,
      AGENTS_ECHO_REPLIES: JSON.stringify(replies),
      AGENTS_ECHO_STALL_WHILE: stall,
      BB_BOX_GITHUB_CLIENT_ID: "restyle-demo",
      BB_BOX_GITHUB_CLIENT_SECRET: "demo-only",
    },
  });
  await running.waitFor(/\[agents\] ready/, 60_000);
  await running.waitFor(/\[machines\] ready/, 60_000);
  return running;
};
let platform = await start(false);

// The shell's sample content: Ada (the owner), Grace and Linus, apps, computers, threads.
const demo = await seedDemo(platform);
if (publicUrl !== undefined) {
  await platform.stop();
  platform = await start(true);
}
// Signed in again: behind the proxy, the session's cookie has another name.
const signIn = async (email: string) => {
  const person = new Person(platform.url);
  const signedIn = await person.signIn(email);
  if (signedIn.status !== 200) throw new Error(JSON.stringify(signedIn.body));
  return person;
};
const ada = await signIn("ada@example.com");
const grace = await signIn("grace@example.com");
const workspace = (await ada.call("GET", "/shell/me")).body.workspace
  .id as string;
const as = {
  ada: new Client(platform, ada, workspace),
  grace: new Client(platform, grace, workspace),
};
const until = async (
  client: Client,
  threadId: string,
  done: (state: ThreadState) => boolean,
) => {
  const view = await client.follow(threadId);
  try {
    await view.until(done, 60_000);
  } finally {
    view.events.close();
  }
};
const atRest = (state: ThreadState) =>
  !state.busy &&
  state.status !== "working" &&
  state.messages.at(-1)?.role === "assistant";

// The shell's threads that were at work, or asking, when it was started again: asked again.
if (publicUrl !== undefined) {
  const store = new DatabaseSync(
    join(platform.dataDir, "apps/agents/app.sqlite"),
  );
  const again = [
    ["Run the macOS checks", "Run the checks and show the diff.\n/stall"],
    [
      "Fix the flaky checkout test",
      '/tool ask_user {"question":"Which checkout should I test first?","options":["macOS","Linux"]}',
    ],
    ["Restyle the shell like BB", "Run the checks and show the diff.\n/stall"],
  ] as const;
  for (const [title, text] of again) {
    const row = store
      .prepare("SELECT id FROM agents_threads WHERE title = ?")
      .get(title) as { id: string } | undefined;
    if (row === undefined) continue;
    // Only its creator may write in it: whichever of the two that is.
    for (const client of [as.ada, as.grace]) {
      const state = (await client
        .ok("threads.state", { threadId: row.id })
        .catch(() => undefined)) as ThreadState | undefined;
      if (state === undefined) continue;
      if (state.busy || state.requests.length > 0) break;
      const sent = await client
        .ok("threads.send", { threadId: row.id, text, requestId: requestId() })
        .then(() => true)
        .catch(() => false);
      if (sent) break;
    }
  }
  store.close();
}

const day = 24 * 60 * 60 * 1000;
// Agents' threads before today, each answered, then moved back to its day.
const ids = new Map<string, string>();
for (const seed of before) {
  const client = as[seed.by];
  const thread = (await client.ok("threads.create", {
    text: seed.text ?? seed.title + ".",
    requestId: requestId(),
  })) as { id: string };
  ids.set(seed.title, thread.id);
  await until(client, thread.id, (state) =>
    seed.text?.startsWith("/fail") === true ? !state.busy : atRest(state),
  );
  await client.ok("threads.update", { threadId: thread.id, title: seed.title });
  if (seed.unread !== true)
    await as.ada.ok("threads.markRead", { threadId: thread.id });
  if (seed.archived === true)
    await client.ok("threads.archive", { threadId: thread.id });
  if (seed.settled === true)
    await as.ada.ok("threads.settle", { threadId: thread.id, settled: true });
  if (seed.snoozed === true)
    await as.ada.ok("threads.snooze", {
      threadId: thread.id,
      until: Date.now() + 2 * day,
    });
}
// No call takes a time in the past: only these rows of a disposable store are moved back.
const db = new DatabaseSync(join(platform.dataDir, "apps/agents/app.sqlite"));
const now = Date.now();
const moveBack = (id: string, at: number) => {
  const row = db
    .prepare("SELECT updated_at, facts FROM agents_threads WHERE id = ?")
    .get(id) as { updated_at: number; facts: string | null };
  const by = at - row.updated_at;
  const shifted = JSON.stringify(
    JSON.parse(row.facts ?? "{}"),
    (key, value: unknown) =>
      (key === "at" || key.endsWith("At")) && typeof value === "number"
        ? value + by
        : value,
  );
  db.prepare(
    "UPDATE agents_threads SET created_at = ?, updated_at = ?, archived_at = CASE WHEN archived_at IS NULL THEN NULL ELSE ? END, facts = ? WHERE id = ?",
  ).run(at - 60_000, at, at, row.facts === null ? null : shifted, id);
  db.prepare(
    "UPDATE agents_thread_users SET visited_at = CASE WHEN visited_at IS NULL THEN NULL ELSE ? END, inbox_at = CASE WHEN inbox_at IS NULL THEN NULL ELSE ? END, settled_at = CASE WHEN settled_at IS NULL THEN NULL ELSE ? END, snoozed_at = CASE WHEN snoozed_at IS NULL THEN NULL ELSE ? END, created_at = ?, updated_at = ? WHERE thread_id = ?",
  ).run(at + 1000, at - 60_000, at + 2000, at + 2000, at - 60_000, at, id);
};
for (const [index, seed] of before.entries())
  moveBack(
    ids.get(seed.title)!,
    now - seed.daysAgo * day - index * 7 * 60 * 1000,
  );
// The shell's seed moves its own threads back in the directory alone; the list goes by what
// each person last saw of them, so those move back too (those still at work stay today).
for (const [title, days] of [
  ["Draft the API docs", 10],
  ["Check the release build", 6],
  ["Speed up the search index", 4],
  ["Measure machine startup", 3],
] as const) {
  const row = db
    .prepare("SELECT id FROM agents_threads WHERE title = ?")
    .get(title) as { id: string } | undefined;
  if (row !== undefined) moveBack(row.id, now - days * day);
}
db.close();

// Today's: a finished one, one that never answers, a failed one, and the mockup's open thread
// at work (the shell's seed already has a pinned one, a question and two at work).
const create = async (by: "ada" | "grace", text: string, title: string) => {
  const thread = (await as[by].ok("threads.create", {
    text,
    requestId: requestId(),
  })) as { id: string };
  await as[by].ok("threads.update", { threadId: thread.id, title });
  return thread.id;
};
const uploads = await create(
  "ada",
  "Why is the upload limit 25 MB?",
  "Explain the upload limits",
);
await until(as.ada, uploads, atRest);
await as.ada.ok("threads.markRead", { threadId: uploads });
await create("grace", "/hang", "Invite links that expire");
const failed = await create(
  "ada",
  "/fail The search index ran out of memory.",
  "Rebuild the search index",
);
await until(as.ada, failed, (state) => !state.busy);
const seen = await create(
  "grace",
  "Show when each computer was last seen.",
  "Machines: show the last time seen",
);
await until(as.grace, seen, atRest);
const open = await create("ada", restyle.ask, "Restyle Agents like BB");
await until(as.ada, open, atRest);
await as.ada.ok("threads.markRead", { threadId: open });
await as.ada.ok("threads.send", {
  threadId: open,
  text: restyle.follow,
  requestId: requestId(),
});
await until(as.ada, open, (state) =>
  JSON.stringify(state.messages.at(-1) ?? {}).includes("pnpm check"),
);

const address = publicUrl ?? platform.url;
console.log(
  [
    "Ready at " + address,
    "Sign in as ada@example.com with the password correct horse",
    "Agents' open thread: " + address + "/a/agents/" + open,
    "A link to join as someone new: " + address + demo.join,
  ].join("\n"),
);
// Stays up until stopped; the platform stops with this process.
process.on("SIGTERM", () => void platform.stop().then(() => process.exit(0)));
await new Promise(() => {});
