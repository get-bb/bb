/**
 * Sub-threads and the search of what was said, through a real platform (bb box's slice 5). Ada
 * is the owner, Bea a member. A thread's sub-threads are listed and stopped by whoever may read
 * the thread; a search finds only what the person searching may read.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  withTwo,
} from "../../../platform/test/platform.ts";
import { serversComputer, withComputer } from "./computer.ts";
import { Client, echoEnv, requestId, settled } from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;

beforeAll(async () => {
  // A sub-thread's command runs on the server's computer, shared with Bea, who asks for it.
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo(withComputer(echoEnv)));
  await serversComputer(platform, people.ada, ws, true);
  await platform.waitFor(/\[do-code\] ready/);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

type SubThread = { id: string; title: string; status: string; reports: number };
const subthreadsOf = async (client: Client, threadId: string) =>
  (
    (await client.ok("subthreads.list", { threadId })) as {
      subthreads: SubThread[];
    }
  ).subthreads;

/** A thread of Ada's, answered: shared, or private. */
async function thread(text: string, options: { private?: boolean } = {}) {
  const made = (await ada.ok("threads.create", {
    text,
    requestId: requestId(),
    ...options,
  })) as { id: string };
  await (await ada.follow(made.id)).until(settled);
  return made.id;
}

/** Wait until a thread's sub-threads are as `done` says. */
async function until(threadId: string, done: (subs: SubThread[]) => boolean) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const subs = await subthreadsOf(ada, threadId);
    if (done(subs)) return subs;
    if (Date.now() > deadline)
      throw new Error(`Not there: ${JSON.stringify(subs)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const start = (title: string, task: string) =>
  `/tool subthread ${JSON.stringify({ action: "start", title, task })}`;

describe("sub-threads", () => {
  test("a sub-thread the agent started in a shared thread is listed for both members, and stopped by its creator alone", async () => {
    const ONLY_ADA = "Only Ada, who created this thread, can write in it.";
    const parent = await thread("first words");
    const view = await ada.follow(parent);
    // Bea reads Ada's shared thread, and cannot write in it.
    const tried = await bea.call("threads.send", {
      threadId: parent,
      text: start("Hers", "Say hello"),
      requestId: requestId(),
    });
    expect([tried.status, tried.body.error.message]).toEqual([422, ONLY_ADA]);
    // Ada asks: one that answers at once, and one that works on.
    await ada.ok("threads.send", {
      threadId: parent,
      text: start("Quick", "Say hello"),
      requestId: requestId(),
    });
    await view.until(settled);
    await ada.ok("threads.send", {
      threadId: parent,
      text: start(
        "Slow",
        `/tool bash ${JSON.stringify({ command: "sleep 120" })}`,
      ),
      requestId: requestId(),
    });
    await view.until(settled);
    const subs = await until(
      parent,
      (all) =>
        all.length === 2 &&
        all[0]!.status === "done" &&
        all[1]!.status === "working",
    );
    expect(subs.map(({ title, status }) => ({ title, status }))).toEqual([
      { title: "Quick", status: "done" },
      { title: "Slow", status: "working" },
    ]);
    expect(await subthreadsOf(bea, parent)).toEqual(subs);

    // Bea may not stop it; Ada stops the slow one: it is kept, with what it did.
    const refused = await bea.call("subthreads.stop", {
      threadId: parent,
      childId: subs[1]!.id,
    });
    expect([refused.status, refused.body.error.message]).toEqual([
      422,
      ONLY_ADA,
    ]);
    const stopped = (await ada.ok("subthreads.stop", {
      threadId: parent,
      childId: subs[1]!.id,
    })) as SubThread;
    expect(stopped).toMatchObject({ id: subs[1]!.id, status: "stopped" });
    await until(parent, (all) => all[1]?.status === "stopped");
  });

  test("a private thread's sub-threads are not another member's to list or stop", async () => {
    const parent = await thread(start("Mine", "Say hello"), { private: true });
    const [sub] = await until(
      parent,
      (all) => all.length === 1 && all[0]!.status === "done",
    );
    for (const [op, input] of [
      ["subthreads.list", { threadId: parent }],
      ["subthreads.stop", { threadId: parent, childId: sub!.id }],
    ] as const) {
      const { status, body } = await bea.call(op, input);
      expect([status, body.error.name]).toEqual([422, "NotFound"]);
    }
  });
});

describe("history search", () => {
  test("finds what was said in the threads the person may read, and nothing of another's private thread", async () => {
    const shared = await thread("the zebra crossing on Main Street");
    const hidden = await thread("a zebra in the private garden", {
      private: true,
    });
    type Search = { hits: { threadId: string; snippet: string }[] };
    const found = async (client: Client) =>
      (
        (await client.ok("history.search", { query: "zebra" })) as Search
      ).hits.map((hit) => hit.threadId);
    expect(new Set(await found(ada))).toEqual(new Set([shared, hidden]));
    expect(new Set(await found(bea))).toEqual(new Set([shared]));

    const inThread = (await bea.ok("history.searchThread", {
      threadId: shared,
      query: '"Main Street"',
    })) as Search;
    expect(inThread.hits[0]?.snippet).toContain("Main Street");
    const { status, body } = await bea.call("history.searchThread", {
      threadId: hidden,
      query: "zebra",
    });
    expect([status, body.error.name]).toEqual([422, "NotFound"]);
  });
});
