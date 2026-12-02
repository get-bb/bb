/**
 * A Do Code thread through a real platform: two members follow one thread on its `thread` topic
 * and read it with `threads.state`, an event too large to publish arrives as `reread`, and the
 * three refusals of bb next's slice 1 hold for Do Code's backend.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  raw,
  type Running,
  withTwo,
} from "../../../platform/test/platform.ts";
import { Client, doCodeApps, echoEnv, eventsOn, requestId, settled, toolsOf } from "./helpers.ts";

let platform: Running;
let ws: string;
let ada: Client;
let bea: Client;
let backendPort: number;

beforeAll(async () => {
  let people: { ada: Person; bea: Person };
  ({ platform, workspace: ws, ...people } = await withTwo({ apps: doCodeApps(), env: echoEnv }));
  backendPort = Number((await platform.waitFor(/\[do-code\] ready on 127\.0\.0\.1:(\d+)/))[1]);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

describe("a thread, through the platform", () => {
  test("two members see `echo hi` run in the built-in shell, live and in threads.state", async () => {
    // In the workspace, for everyone in it: one that names none is a private one of hers.
    const thread = await ada.ok("threads.create", { workspaceId: ws, requestId: requestId() });
    expect(thread).toMatchObject({ id: expect.any(String), workspaceId: ws, private: false });
    // Both follow it: subscribe, then read.
    const [mine, theirs] = await Promise.all([ada.follow(thread.id), bea.follow(thread.id)]);
    await ada.ok("threads.send", {
      threadId: thread.id,
      text: '/tool bash {"command":"echo hi"}',
      requestId: requestId(),
    });
    const ran = (state: Parameters<typeof settled>[0]) =>
      settled(state) && toolsOf(state).some((tool) => tool.status === "done");
    for (const view of [mine, theirs]) {
      const state = await view.until(ran);
      const tool = toolsOf(state)[0]!;
      expect(tool).toMatchObject({ name: "bash", status: "done" });
      expect(tool.output?.trim()).toBe("hi");
      // It arrived as events on the topic, not only by reading: the call, and what it printed.
      const heard = eventsOn(view.events, `thread/${thread.id}`).map(({ event }) => event);
      const told = heard.filter(
        (event) =>
          event.type === "tool" ||
          (event.type === "part" && event.part.type === "tool") ||
          (event.type === "message" && event.message.parts.some((part) => part.type === "tool")),
      );
      expect(told.length).toBeGreaterThan(0);
      expect(JSON.stringify(told)).toContain("hi");
    }
    // And each reads it back the same.
    for (const client of [ada, bea]) {
      const read = await client.ok("threads.state", { threadId: thread.id });
      expect(read.position).toEqual(expect.any(String));
      const tool = toolsOf(read)[0]!;
      expect(tool).toMatchObject({ name: "bash", status: "done" });
      expect(tool.output?.trim()).toBe("hi");
    }
    // The thread is on both members' lists of the workspace.
    for (const client of [ada, bea]) {
      const { threads } = await client.ok("threads.list", { workspaceId: ws });
      expect(threads.map((one: { id: string }) => one.id)).toContain(thread.id);
    }
  });

  test("a thread a member starts in their own workspace is theirs: the other may not follow it", async () => {
    const own = await ada.ok("threads.create", { requestId: requestId() });
    expect(own.workspaceId).toBe(`personal:${own.createdBy}`);
    const events = await bea.events();
    const refused = await bea.subscribe(events, `thread/${own.id}`);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({ name: "Forbidden" });
    expect((await bea.call("threads.state", { threadId: own.id })).status).toBe(422);
    // Its owner may.
    const mine = await ada.events();
    expect((await ada.subscribe(mine, `thread/${own.id}`)).status).toBe(200);
  });

  test("each member hears of a new thread of the workspace on their own topic, and of no one else's", async () => {
    const me = await bea.ok("users.current", {});
    const events = await bea.events();
    expect((await bea.subscribe(events, `member/${me.id}`)).status).toBe(200);
    const theirs = await ada.ok("users.current", {});
    const refused = await bea.subscribe(events, `member/${theirs.id}`);
    expect(refused.status).toBe(403);
    const thread = await ada.ok("threads.create", { workspaceId: ws, requestId: requestId() });
    await ada.ok("threads.send", { threadId: thread.id, text: "hello", requestId: requestId() });
    await events.waitFor((messages) =>
      messages.some(
        (message) =>
          message["topic"] === `app.bb.docode/member/${me.id}` &&
          message["event"]?.type === "thread" &&
          message["event"].thread.id === thread.id,
      ),
    );
  });

  test("a message too large for one event arrives as `reread`, and reading again has it", async () => {
    const thread = await ada.ok("threads.create", { workspaceId: ws, requestId: requestId() });
    const view = await bea.follow(thread.id);
    // About 80 KB: past the platform's 64 KB a published event, inside what threads.send takes.
    const text = `A long message. ${"Every word of it is repeated back. ".repeat(2300)}`.trim();
    await ada.ok("threads.send", { threadId: thread.id, text, requestId: requestId() });
    const state = await view.until(
      (now) => settled(now) && now.messages.some((m) => m.role === "user"),
    );
    expect(view.rereads).toBeGreaterThan(0);
    const said = state.messages.find((message) => message.role === "user")!;
    expect(said.parts).toContainEqual({ type: "text", text });
    const heard = eventsOn(view.events, `thread/${thread.id}`).map(({ event }) => event);
    expect(heard.some((event) => event.type === "reread")).toBe(true);
    // Nothing that went out is over the platform's limit: it would have been refused.
    for (const event of heard) expect(JSON.stringify(event).length).toBeLessThan(64 * 1024);
  });
});

describe("the three refusals of slice 1, for Do Code", () => {
  test("refusal 1: a call straight to the backend, without the platform's signed caller, is refused", async () => {
    const body = JSON.stringify({});
    const headers = { "content-type": "application/json" };
    const bare = await raw(backendPort, "POST", "/bb/op/threads.list", headers, body);
    expect(bare.status).toBe(401);
    // A frame token is the platform's too, but not a caller token for this backend.
    const forged = await raw(
      backendPort,
      "POST",
      "/bb/op/threads.list",
      { ...headers, "bb-caller": await ada.frameToken() },
      body,
    );
    expect(forged.status).toBe(401);
    // Asking to follow a thread is the platform's question too.
    const asked = await raw(backendPort, "POST", "/bb/subscribe/thread", headers, '{"key":"x"}');
    expect(asked.status).toBe(401);
    // Through the platform, the same call works.
    expect((await ada.call("threads.list", {})).status).toBe(200);
  });

  test("refusal 2: a member calling an owner-only operation is refused by the platform, and the backend never sees it", async () => {
    const before = await bea.ok("workspaces.settings", { workspaceId: ws });
    const refused = await bea.call("workspaces.setSettings", {
      workspaceId: ws,
      autoSettleAfterDays: 3,
    });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toEqual({
      name: "Forbidden",
      message: 'You need "Change what the workspace has chosen" for this.',
      from: "platform",
    });
    // Had the backend seen it, the setting would have changed.
    expect(await ada.ok("workspaces.settings", { workspaceId: ws })).toEqual(before);
    // The owner may.
    expect(
      await ada.ok("workspaces.setSettings", { workspaceId: ws, autoSettleAfterDays: 3 }),
    ).toMatchObject({ autoSettleAfterDays: 3 });
  });

  test("refusal 3: an operation that is not in the catalog cannot be called", async () => {
    const thread = await ada.ok("threads.create", { requestId: requestId() });
    // Do Code has it, and does not serve it through the platform yet.
    const unserved = await ada.call("threads.delete", { threadId: thread.id });
    expect(unserved.status).toBe(404);
    expect(unserved.body.error).toMatchObject({ name: "UnknownOperation", from: "platform" });
    // One that is internal to Do Code, and one Do Code does not have.
    for (const op of ["threads.init", "threads.purge"]) {
      const unknown = await ada.call(op, { threadId: thread.id });
      expect(unknown.status, op).toBe(404);
    }
    expect((await ada.call("threads.get", { threadId: thread.id })).status).toBe(200);
  });
});
