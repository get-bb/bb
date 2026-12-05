/**
 * A thread nobody writes in settles by itself, through a real platform: here after a moment
 * (`AGENTS_AUTO_SETTLE_MS`) in place of the server's days. One set never to settle by itself
 * stays as it is until it is let settle again. The other member's list is told each time.
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
  Client,
  agentsApps,
  echoEnv,
  requestId,
  settled,
  Told,
} from "./helpers.ts";
import type { MemberEvent, ThreadSummary } from "@bb-box/agents-protocol";

let platform: Running;
let ada: Client;
let bea: Client;

beforeAll(async () => {
  let people: { ada: Person; bea: Person };
  let ws: string;
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo({
    apps: agentsApps(),
    env: { ...echoEnv, AGENTS_AUTO_SETTLE_MS: "1500" },
  }));
  await platform.waitFor(/\[agents\] ready/);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

/** A shared thread of Ada's, answered. */
const answered = async (text: string) => {
  const thread = (await ada.ok("threads.create", {
    text,
    requestId: requestId(),
  })) as ThreadSummary;
  await (await ada.follow(thread.id)).until(settled);
  return thread.id;
};
const settledByItself = (threadId: string) => (event: MemberEvent) =>
  event.type === "thread" &&
  event.thread.id === threadId &&
  event.thread.settledAt !== null &&
  event.thread.settledBy === "auto";

test("a thread settles by itself; one set not to stays until it is let", async () => {
  const hers = await Told.open(bea);
  // Set never to settle by itself, by Ada, whose thread it is; then another, after it. Bea reads
  // both, and is told when each settles.
  const kept = await answered("stay with me");
  const off = (await ada.ok("threads.setAutoSettle", {
    threadId: kept,
    enabled: false,
  })) as ThreadSummary;
  expect(off.autoSettleDisabledAt).toEqual(expect.any(Number));
  const other = await answered("let me go");

  await hers.next(0, settledByItself(other));
  // The one before it, due no later, has not settled.
  expect(
    ((await ada.ok("threads.get", { threadId: kept })) as ThreadSummary)
      .settledAt,
  ).toBeNull();
  expect(hers.all().some(settledByItself(kept))).toBe(false);

  const on = (await ada.ok("threads.setAutoSettle", {
    threadId: kept,
    enabled: true,
  })) as ThreadSummary;
  expect(on.autoSettleDisabledAt).toBeNull();
  await hers.next(0, settledByItself(kept));
});
