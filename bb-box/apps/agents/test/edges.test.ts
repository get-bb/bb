/**
 * What the backend's run-review found at the edges, through a real platform with the server's
 * computer beside it. Ada is the owner, Bea a member.
 *
 * A person's active tasks are counted for them alone, and a thread's tasks go with it. A member's
 * page hears nothing in step with another member's private thread: not its use, its tasks or
 * its sub-threads. A picture a reply shows from a folder on the thread's machine loads.
 */
import type { MemberEvent } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  withTwo,
} from "../../../platform/test/platform.ts";
import { serversComputer, withComputer } from "./computer.ts";
import {
  Client,
  echoEnv,
  requestId,
  settled,
  Told,
  toolsOf,
  type View,
} from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;

beforeAll(async () => {
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo(withComputer(echoEnv)));
  await platform.waitFor(/\[agents\] ready/, 120_000);
  await serversComputer(platform, people.ada, ws);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

/** What each person follows, one connection a thread: a sign-in holds only so many. */
const views = new Map<string, View>();
const follow = async (client: Client, threadId: string) => {
  const key = `${client === ada ? "ada" : "bea"} ${threadId}`;
  let view = views.get(key);
  if (view === undefined) {
    view = await client.follow(threadId);
    views.set(key, view);
  }
  return view;
};

/** A thread of a person's, answered: shared, or private. */
async function thread(client: Client, options: { private?: boolean } = {}) {
  const made = (await client.ok("threads.create", {
    text: "first words",
    requestId: requestId(),
    ...options,
  })) as { id: string };
  await (await follow(client, made.id)).until(settled);
  return made.id;
}

/** Something said in a thread, once the agent has answered it. */
async function said(client: Client, threadId: string, text: string) {
  const view = await follow(client, threadId);
  const before = view.state!.messages.length;
  await client.ok("threads.send", { threadId, text, requestId: requestId() });
  return view.until(
    (state) => settled(state) && state.messages.length > before + 1,
  );
}

/** Have the agent call a tool in a thread; the call, as the thread shows it. */
async function tool(
  client: Client,
  threadId: string,
  name: string,
  args: unknown,
) {
  const state = await said(
    client,
    threadId,
    `/tool ${name} ${JSON.stringify(args)}`,
  );
  return toolsOf(state).at(-1)!;
}

type Schedule = {
  id: string;
  prompt: string;
  threadId: string;
  enabled: boolean;
};
const listOf = async (client: Client) =>
  ((await client.ok("schedules.list", {})) as { schedules: Schedule[] })
    .schedules;

describe("tasks", () => {
  test("a person's active tasks are counted for them alone, and a thread's go with it when it is deleted", async () => {
    const hers = await thread(bea);
    for (let at = 0; at < 20; at++) {
      const made = await tool(bea, hers, "schedule", {
        action: "create",
        schedule: "every 1d",
        prompt: `Task ${at}`,
      });
      expect(made.status, JSON.stringify(made)).toBe("done");
    }
    const over = await tool(bea, hers, "schedule", {
      action: "create",
      schedule: "every 1d",
      prompt: "One too many",
    });
    expect(JSON.stringify(over)).toContain(
      "You already have 20 active tasks. Pause or remove one first.",
    );
    // Bea's twenty are hers: Ada makes one of her own.
    const mine = await thread(ada);
    const adas = await tool(ada, mine, "schedule", {
      action: "create",
      schedule: "every 1d",
      prompt: "Ada's own task",
    });
    expect(adas.status, JSON.stringify(adas)).toBe("done");

    // Bea's thread is deleted, and its tasks with it, then and there.
    expect(
      (await listOf(bea)).filter((one) => one.threadId === hers),
    ).toHaveLength(20);
    await bea.ok("threads.delete", { threadId: hers });
    expect((await listOf(bea)).filter((one) => one.threadId === hers)).toEqual(
      [],
    );
    expect((await listOf(ada)).map((one) => one.prompt)).toContain(
      "Ada's own task",
    );
    // So she has room for more.
    const again = await thread(bea);
    const made = await tool(bea, again, "schedule", {
      action: "create",
      schedule: "every 1d",
      prompt: "After the delete",
    });
    expect(made.status, JSON.stringify(made)).toBe("done");
  });
});

describe("who is told", () => {
  test("a member's page hears nothing in step with another member's private thread at work, and its creator's page hears all of it", async () => {
    const theirs = await Told.open(bea);
    const hers = await Told.open(ada);
    const threadId = await thread(ada, { private: true });
    const [them, her] = [theirs.mark(), hers.mark()];
    await said(ada, threadId, "a private word");
    await tool(ada, threadId, "schedule", {
      action: "create",
      schedule: "every 1d",
      prompt: "A private task",
    });
    await tool(ada, threadId, "subthread", {
      action: "start",
      title: "Below",
      task: "say hello",
    });
    const about = (event: MemberEvent) =>
      event.type === "changed"
        ? event.name
        : event.type === "event"
          ? event.name
          : event.type === "thread"
            ? `thread ${event.thread.id}`
            : event.type;
    const watched = [
      "usage.changed",
      "usage.summary",
      "schedules.list",
      "subthreads.list",
    ];
    // Her own page is told of each.
    await hers.next(her, (event) => about(event) === "subthreads.list");
    const toHer = new Set(hers.since(her).map(about));
    for (const name of watched) expect(toHer, name).toContain(name);
    // Bea's is told nothing of any of it.
    const toThem = theirs.since(them).map(about);
    expect(toThem.filter((name) => watched.includes(name))).toEqual([]);
    expect(JSON.stringify(theirs.since(them))).not.toContain(threadId);
  });
});

describe("a picture on the thread's machine", () => {
  test("in a folder, is read by its link: what a reply showed by every reader, as it was kept, and anything else on it by the thread's creator alone", async () => {
    const threadId = await thread(ada);
    const [shown, other] = ["~/shots/one.png", "~/shots/two.png"];
    for (const [path, content] of [
      [shown, "KEPT-CAPTURE"],
      [other, "NEVER-SHOWN"],
    ]) {
      const wrote = await tool(ada, threadId, "write", { path, content });
      expect(wrote.status, JSON.stringify(wrote)).toBe("done");
    }
    // The reply shows one, and the thread keeps it as it is then.
    await said(ada, threadId, `![the page](${shown})`);
    const again = await tool(ada, threadId, "write", {
      path: shown,
      content: "LATER-CAPTURE",
    });
    expect(again.status, JSON.stringify(again)).toBe("done");
    const served = async (reader: Client, path: string) => {
      const { url } = (await reader.ok("pages.link", {
        kind: "media",
        threadId,
        id: path,
      })) as {
        url: string;
      };
      // Nothing in its path is an escaped "/", which the platform's open routes refuse.
      expect(new URL(url).pathname).not.toMatch(/%2F/i);
      const answer = await fetch(url, { redirect: "manual" });
      return [answer.status, await answer.text()];
    };
    expect(await served(ada, shown)).toEqual([200, "KEPT-CAPTURE"]);
    expect(await served(bea, shown)).toEqual([200, "KEPT-CAPTURE"]);
    expect(await served(ada, other)).toEqual([200, "NEVER-SHOWN"]);
    expect(await served(bea, other)).toEqual([404, "There is nothing here."]);
  });
});
