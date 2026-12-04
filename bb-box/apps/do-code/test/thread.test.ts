/**
 * A Do Code thread through a real platform: two members follow one thread on its `thread` topic
 * and read it with `threads.state`, an event too large to publish arrives as `reread`, and the
 * three refusals of bb box's slice 1 hold for Do Code's backend.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  raw,
  type Running,
  withTwo,
} from "../../../platform/test/platform.ts";
import { serversComputer, withComputer } from "./computer.ts";
import {
  Client,
  echoEnv,
  eventsOn,
  requestId,
  settled,
  toolsOf,
} from "./helpers.ts";

let platform: Running;
let ws: string;
let ada: Client;
let bea: Client;
let backendPort: number;

beforeAll(async () => {
  let people: { ada: Person; bea: Person };
  // With Machines: Ada's threads work on the server's computer, whose home is a temporary folder.
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo(withComputer(echoEnv)));
  backendPort = Number(
    (await platform.waitFor(/\[do-code\] ready on 127\.0\.0\.1:(\d+)/))[1],
  );
  await serversComputer(platform, people.ada, ws);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

describe("a thread, through the platform", () => {
  test("two members see `echo hi` run on the owner's computer, live and in threads.state", async () => {
    // For every member: a thread is shared unless it is asked to be private.
    const thread = await ada.ok("threads.create", { requestId: requestId() });
    expect(thread).toMatchObject({ id: expect.any(String), private: false });
    // Both follow it: subscribe, then read.
    const [mine, theirs] = await Promise.all([
      ada.follow(thread.id),
      bea.follow(thread.id),
    ]);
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
      const heard = eventsOn(view.events, `thread/${thread.id}`).map(
        ({ event }) => event,
      );
      const told = heard.filter(
        (event) =>
          event.type === "tool" ||
          (event.type === "part" && event.part.type === "tool") ||
          (event.type === "message" &&
            event.message.parts.some((part) => part.type === "tool")),
      );
      expect(told.length).toBeGreaterThan(0);
      expect(JSON.stringify(told)).toContain("hi");
    }
    // And each reads it back the same.
    for (const client of [ada, bea]) {
      const read = await client.ok("threads.state", { threadId: thread.id });
      expect(read.at).toEqual({
        generation: expect.any(String),
        seq: expect.any(Number),
      });
      const tool = toolsOf(read)[0]!;
      expect(tool).toMatchObject({ name: "bash", status: "done" });
      expect(tool.output?.trim()).toBe("hi");
    }
    // The thread is on both members' lists.
    for (const client of [ada, bea]) {
      const { threads } = await client.ok("threads.list", {});
      expect(threads.map((one: { id: string }) => one.id)).toContain(thread.id);
    }
  });

  test("a private thread a member starts is theirs: the other may not follow it", async () => {
    const own = await ada.ok("threads.create", {
      private: true,
      requestId: requestId(),
    });
    expect(own.private).toBe(true);
    const events = await bea.events();
    const refused = await bea.subscribe(events, `thread/${own.id}`);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({ name: "Forbidden" });
    expect((await bea.call("threads.state", { threadId: own.id })).status).toBe(
      422,
    );
    // Its owner may.
    const mine = await ada.events();
    expect((await ada.subscribe(mine, `thread/${own.id}`)).status).toBe(200);
  });

  test("each member hears of a new shared thread on their own topic, and of no one else's", async () => {
    const [herself, him] = [
      await bea.ok("users.current", {}),
      await ada.ok("users.current", {}),
    ];
    const hers = await bea.events();
    expect((await bea.subscribe(hers, `member/${herself.id}`)).status).toBe(
      200,
    );
    expect((await bea.subscribe(hers, `member/${him.id}`)).status).toBe(403);
    const his = await ada.events();
    expect((await ada.subscribe(his, `member/${him.id}`)).status).toBe(200);
    // A private thread of Ada's, then a shared one.
    const own = await ada.ok("threads.create", {
      private: true,
      requestId: requestId(),
    });
    await ada.ok("threads.send", {
      threadId: own.id,
      text: "mine",
      requestId: requestId(),
    });
    const thread = await ada.ok("threads.create", { requestId: requestId() });
    await ada.ok("threads.send", {
      threadId: thread.id,
      text: "hello",
      requestId: requestId(),
    });
    const told = (events: typeof hers, id: string, threadId: string) =>
      events.messages.some(
        (message) =>
          message["topic"] === `app.bb.docode/member/${id}` &&
          message["event"]?.type === "thread" &&
          message["event"].thread.id === threadId,
      );
    // Both hear of the shared thread, each on their own topic.
    await hers.waitFor(() => told(hers, herself.id, thread.id));
    await his.waitFor(() => told(his, him.id, thread.id));
    // Ada heard of her own thread; nothing of it reached Bea's topic.
    expect(told(his, him.id, own.id)).toBe(true);
    expect(JSON.stringify(hers.messages)).not.toContain(own.id);
  });

  test("a page that reconnects and is sent again what it had shows each piece once", async () => {
    const thread = await ada.ok("threads.create", { requestId: requestId() });
    const view = await bea.follow(thread.id);
    await ada.ok("threads.send", {
      threadId: thread.id,
      text: "first",
      requestId: requestId(),
    });
    await view.until((state) => settled(state) && state.messages.length === 2);
    // Its connection drops. It connects again and subscribes from the start of what it heard,
    // as a page that kept an older position does: everything since is sent to it again.
    const first = eventsOn(view.events, `thread/${thread.id}`)[0]!.position;
    view.events.close();
    const again = await bea.events();
    expect(
      (await bea.subscribe(again, `thread/${thread.id}`, first)).status,
    ).toBe(200);
    view.moveTo(again);
    await ada.ok("threads.send", {
      threadId: thread.id,
      text: "second",
      requestId: requestId(),
    });
    const state = await view.until(
      (now) => settled(now) && now.messages.length === 4,
    );
    expect(eventsOn(again, `thread/${thread.id}`).length).toBeGreaterThan(4);
    const texts = state.messages.map((message) =>
      message.parts
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join(""),
    );
    expect(texts[0]).toBe("first");
    expect(texts[1]).toMatch(/^You said: first\n/);
    expect(texts[2]).toBe("second");
    expect(texts[3]).toMatch(/^You said: second\n/);
    expect(texts[3]!.split("You said").length).toBe(2);
    expect(view.rereads).toBe(0);
  });

  test("a message too large for one event arrives as `reread`, and reading again has it", async () => {
    const thread = await ada.ok("threads.create", { requestId: requestId() });
    const view = await bea.follow(thread.id);
    const start = view.held!;
    // About 80 KB: past the platform's 64 KB a published event, inside what threads.send takes.
    const text =
      `A long message. ${"Every word of it is repeated back. ".repeat(2300)}`.trim();
    await ada.ok("threads.send", {
      threadId: thread.id,
      text,
      requestId: requestId(),
    });
    const state = await view.until(
      (now) => settled(now) && now.messages.some((m) => m.role === "user"),
    );
    const said = state.messages.find((message) => message.role === "user")!;
    expect(said.parts).toContainEqual({ type: "text", text });
    // Said as a reread after the state the page first read, by the publisher that read it.
    const heard = eventsOn(view.events, `thread/${thread.id}`);
    const after = heard.filter(
      ({ at }) => at!.generation === start.generation && at!.seq > start.seq,
    );
    expect(after.some(({ event }) => event.type === "reread")).toBe(true);
    expect(view.rereads).toBeGreaterThan(0);
    // Nothing that went out is over the platform's limit, in bytes: it would have been refused.
    for (const { item } of heard) {
      expect(
        new TextEncoder().encode(JSON.stringify(item)).length,
      ).toBeLessThan(64 * 1024);
    }
  });
});

describe("the three refusals of slice 1, for Do Code", () => {
  test("refusal 1: a call straight to the backend, without the platform's signed caller, is refused", async () => {
    const body = JSON.stringify({});
    const headers = { "content-type": "application/json" };
    const bare = await raw(
      backendPort,
      "POST",
      "/bb/op/threads.list",
      headers,
      body,
    );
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
    const asked = await raw(
      backendPort,
      "POST",
      "/bb/subscribe/thread",
      headers,
      '{"key":"x"}',
    );
    expect(asked.status).toBe(401);
    // Through the platform, the same call works.
    expect((await ada.call("threads.list", {})).status).toBe(200);
  });

  test("refusal 2: a member calling an owner-only operation is refused by the platform, and the backend never sees it", async () => {
    const before = await bea.ok("server.settings", {});
    const refused = await bea.call("server.setSettings", {
      autoSettleAfterDays: 3,
    });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toEqual({
      name: "Forbidden",
      message: 'You need "Owner only: change what everyone shares" for this.',
      from: "platform",
    });
    // Had the backend seen it, the setting would have changed.
    expect(await ada.ok("server.settings", {})).toEqual(before);
    // The owner may.
    expect(
      await ada.ok("server.setSettings", { autoSettleAfterDays: 3 }),
    ).toMatchObject({
      autoSettleAfterDays: 3,
    });
  });

  test("refusal 3: an operation that is not in the catalog cannot be called", async () => {
    const thread = await ada.ok("threads.create", { requestId: requestId() });
    // Do Code has it, and does not serve it through the platform yet.
    const unserved = await ada.call("threads.reset", { threadId: thread.id });
    expect(unserved.status).toBe(404);
    expect(unserved.body.error).toMatchObject({
      name: "UnknownOperation",
      from: "platform",
    });
    // One that is internal to Do Code, and one Do Code does not have.
    for (const op of ["threads.init", "threads.purge"]) {
      const unknown = await ada.call(op, { threadId: thread.id });
      expect(unknown.status, op).toBe(404);
    }
    expect(
      (await ada.call("threads.get", { threadId: thread.id })).status,
    ).toBe(200);
  });
});
