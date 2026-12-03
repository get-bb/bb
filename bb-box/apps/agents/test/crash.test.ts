/**
 * What goes wrong under a real platform, with nobody restarting anything by hand: pi's file locked
 * by someone else, and the backend killed outright (SIGKILL) in the middle of a burst of sends.
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, test } from "vitest";
import { cleanUp, type Running, waitUntil, withTwo } from "../../../platform/test/platform.ts";
import type { Message } from "../src/store.ts";
import { agentsApps, backendPid, Client, echoEnv, requestId } from "./helpers.ts";

let platform: Running;
let ada: Client;

beforeAll(async () => {
  const started = await withTwo({ apps: agentsApps(), env: echoEnv });
  platform = started.platform;
  ada = new Client(platform, started.ada, started.workspace);
  await platform.waitFor(/\[agents\] ready/);
});
afterAll(cleanUp);

const count = (pattern: RegExp) => platform.output().match(pattern)?.length ?? 0;
const starts = () => count(/\[agents\] ready on/g);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Holds `begin exclusive` on the backend's pi.sqlite for `ms`, from another connection. */
const lockPi = async (ms: number) => {
  const db = new DatabaseSync(join(platform.dataDir, "apps", "agents", "pi.sqlite"), {
    timeout: 10_000,
  });
  db.exec("begin exclusive");
  await sleep(ms);
  db.exec("commit");
  db.close();
};

/** Waits for the reply to be written with some text, so the lock lands in the middle of it. */
const midReply = async (thread: string) => {
  let writing: Message | undefined;
  await waitUntil(async () => {
    const { status, body } = await ada.call("messages.list", { thread });
    writing =
      status === 200 ? body.messages.find((m: Message) => m.state === "writing") : undefined;
    return writing !== undefined && writing.text.length > 12;
  });
};

/** Waits until the thread is idle, through a backend that may be starting again meanwhile. */
const settled = (thread: string) =>
  waitUntil(async () => {
    const { status, body } = await ada.call("threads.get", { thread });
    return status === 200 && body.state === "idle";
  }, 40_000);

const long = `A long message. ${"The agent repeats every word of it. ".repeat(6)}`.trim();

test("pi's file locked for a moment while a reply is written: the reply finishes, with no restart", async () => {
  const before = starts();
  const thread = await ada.createThread("Locked briefly");
  await ada.send(thread.id, long);
  await midReply(thread.id);
  await lockPi(1_500);
  await settled(thread.id);
  await ada.send(thread.id, "and after");
  await settled(thread.id);
  const messages = await ada.messages(thread.id);
  expect(messages.map((m) => [m.author.kind, m.state, m.text])).toEqual([
    ["member", "done", long],
    ["agent", "done", `You said: ${long}`],
    ["member", "done", "and after"],
    ["agent", "done", "You said: and after"],
  ]);
  expect(starts()).toBe(before);
});

test("pi's file locked past its busy timeout: pi stops, the backend exits and is started again, and everything is answered", async () => {
  const before = starts();
  const exits = count(/\[agents\].*exited \(code 1\)/g);
  const thread = await ada.createThread("Locked for long");
  await ada.send(thread.id, long);
  await midReply(thread.id);
  await lockPi(7_000);
  // Started again by the platform, not by anyone here.
  await waitUntil(() => starts() > before, 30_000);
  expect(count(/\[agents\].*exited \(code 1\)/g)).toBeGreaterThan(exits);
  await settled(thread.id);
  await ada.send(thread.id, "and after");
  await settled(thread.id);
  const messages = await ada.messages(thread.id);
  expect(messages.map((m) => [m.author.kind, m.state])).toEqual([
    ["member", "done"],
    ["agent", "done"],
    ["member", "done"],
    ["agent", "done"],
  ]);
  expect(messages[1]!.text).toBe(`You said: ${long}`);
  expect(messages[3]!.text).toBe("You said: and after");
});

test("killed with SIGKILL during a burst of sends: retries land once, and every message is answered once, in seq order", async () => {
  const before = starts();
  const thread = await ada.createThread("Killed");
  const inputs = ["one", "two", "three"].map((text) => ({
    thread: thread.id,
    text,
    requestId: requestId(),
  }));
  const burst = inputs.map((input) => ada.call("messages.send", input));
  await sleep(20);
  process.kill(backendPid(platform), "SIGKILL");
  await Promise.allSettled(burst);
  await waitUntil(() => starts() > before, 30_000);
  // The client sends each again with its requestId, until it is answered.
  const ids: string[] = [];
  for (const input of inputs) {
    let answer: { status: number; body: any } | undefined;
    await waitUntil(async () => {
      answer = await ada.call("messages.send", input);
      return answer.status === 200;
    }, 30_000);
    ids.push(answer!.body.message.id);
  }
  await settled(thread.id);
  const messages = await ada.messages(thread.id);
  // Each landed once, with the id its retry was answered with, in whatever order they arrived.
  const members = messages.filter((m) => m.author.kind === "member");
  expect(members.map((m) => [m.id, m.text]).sort()).toEqual(
    inputs.map((input, i) => [ids[i], input.text]).sort(),
  );
  // One reply per message, in the order of the messages, nothing left being written.
  expect(messages.filter((m) => m.author.kind === "agent").map((m) => [m.state, m.text])).toEqual(
    members.map((m) => ["done", `You said: ${m.text}`]),
  );
});
