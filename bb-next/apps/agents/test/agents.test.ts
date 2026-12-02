/**
 * The Agents backend against a real platform, with no UI: two members, Ada (the owner) and Bea,
 * call `app.bb.agents` from the frame of a frontend-only fixture app that uses it.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { cleanUp, frameCall, raw, type Running, withTwo } from "../../../platform/test/platform.ts";
import type { Message } from "../src/store.ts";
import {
  agentsApps,
  apply,
  Client,
  echoEnv,
  eventsOn,
  readAgain,
  requestId,
  seedThread,
} from "./helpers.ts";

let platform: Running;
let ada: Client;
let bea: Client;
let backendPort: number;

beforeAll(async () => {
  const started = await withTwo({ apps: agentsApps(), env: echoEnv });
  platform = started.platform;
  ada = new Client(platform, started.ada, started.workspace);
  bea = new Client(platform, started.bea, started.workspace);
  backendPort = Number((await platform.waitFor(/\[agents\] ready on 127\.0\.0\.1:(\d+)/))[1]);
});
afterAll(cleanUp);

const authors = (messages: Message[]) =>
  messages.map((message) => (message.author.kind === "agent" ? "agent" : message.author.name));

describe("a shared thread", () => {
  test("two members, one thread: each message says who wrote it, and each is answered in order", async () => {
    const thread = await ada.createThread();
    expect(thread).toMatchObject({
      title: "",
      createdBy: { name: "Ada" },
      messages: 0,
      state: "idle",
    });
    const sent = await ada.send(thread.id, "Hello from Ada");
    expect(sent).toMatchObject({
      thread: thread.id,
      seq: 1,
      author: { kind: "member", name: "Ada" },
      text: "Hello from Ada",
      state: "done",
      rev: 1,
    });

    // Bea finds it, titled by its first message.
    const { threads } = await bea.ok("threads.list", {});
    const listed = threads.find((t: { id: string }) => t.id === thread.id);
    expect(listed).toMatchObject({ title: "Hello from Ada", createdBy: { name: "Ada" } });

    await bea.idle(thread.id);
    const first = await bea.messages(thread.id);
    expect(authors(first)).toEqual(["Ada", "agent"]);
    expect(first[1]).toMatchObject({ seq: 2, text: "You said: Hello from Ada", state: "done" });

    await bea.send(thread.id, "And this is Bea");
    const header = await bea.idle(thread.id);
    expect(header).toMatchObject({ messages: 4, state: "idle" });
    const all = await ada.messages(thread.id);
    expect(authors(all)).toEqual(["Ada", "agent", "Bea", "agent"]);
    expect(all.map((message) => message.seq)).toEqual([1, 2, 3, 4]);
    expect(all[2]!.author).toMatchObject({ kind: "member", name: "Bea" });
    expect(all[3]!.text).toBe("You said: And this is Bea");
  });

  test("a reader that subscribes first, then reads a page, misses nothing and doubles nothing", async () => {
    const thread = await ada.createThread("Watched");
    await ada.send(thread.id, "before Bea looks");
    await ada.idle(thread.id);

    const events = await bea.subscribe(`thread/${thread.id}`);
    const page = await bea.messages(thread.id);
    expect(page).toHaveLength(2);
    const text = "Bea watches this reply being written, a few characters at a time.";
    const id = requestId();
    const mine = (await ada.ok("messages.send", { thread: thread.id, text, requestId: id }))
      .message;
    // A member's message carries the requestId it was sent with; Ada can match it on the topic.
    expect(mine.requestId).toBe(id);
    await ada.idle(thread.id);
    const final = await bea.messages(thread.id);
    await events.waitFor(() =>
      eventsOn(events, `thread/${thread.id}`).some(
        (e) => e["message"]?.state === "done" && e["message"]?.seq === 4,
      ),
    );
    events.close();

    const seen = eventsOn(events, `thread/${thread.id}`);
    // Ada's message, then the reply appearing empty, its pieces, and its end.
    expect(seen[0]).toMatchObject({
      type: "message",
      message: { seq: 3, author: { name: "Ada" }, text, requestId: id },
    });
    const reply = final[3]!;
    expect(seen[1]).toMatchObject({
      type: "message",
      message: {
        id: reply.id,
        seq: 4,
        author: { kind: "agent" },
        text: "",
        state: "writing",
        rev: 1,
      },
    });
    const pieces = seen.filter((e) => e["type"] === "text");
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces.map((e) => e["rev"])).toEqual(pieces.map((_, i) => i + 2));
    // Each piece says where its message is, so a reader without it can fetch exactly it.
    expect(pieces.every((e) => e["id"] === reply.id && e["seq"] === 4)).toBe(true);
    expect(reply.requestId).toBeUndefined();
    // The pieces are the reply as pi committed it while writing; the end carries the whole text.
    expect(`You said: ${text}`.startsWith(pieces.map((e) => e["text"]).join(""))).toBe(true);
    expect(seen[seen.length - 1]).toMatchObject({
      type: "message",
      message: { id: reply.id, state: "done", text: `You said: ${text}`, rev: pieces.length + 2 },
    });
    expect(reply.rev).toBe(pieces.length + 2);

    // The page read after subscribing, with the events applied, is what the API now answers.
    expect(await apply(page, seen, readAgain(bea))).toEqual(final);
  });

  test("the threads topic says when a thread is made and when it gets a message", async () => {
    const events = await bea.subscribe("threads");
    const thread = await ada.createThread("Announced");
    const changed = () =>
      eventsOn(events, "threads").filter(
        (e) => e["type"] === "changed" && e["thread"] === thread.id,
      );
    await events.waitFor(() => changed().length >= 1);
    const before = changed().length;
    await ada.send(thread.id, "news");
    await events.waitFor(() => changed().length > before);
    await ada.idle(thread.id);
    events.close();
    // Made; sent to; the reply appeared; the reply ended.
    expect(changed().length).toBeGreaterThanOrEqual(4);
  });
});

describe("retries", () => {
  test("threads.create with the same requestId makes one thread, also when the two arrive at once", async () => {
    const id = requestId();
    const [a, b] = await Promise.all([
      ada.ok("threads.create", { title: "Once", requestId: id }),
      ada.ok("threads.create", { title: "Once", requestId: id }),
    ]);
    const c = await ada.ok("threads.create", { title: "Once", requestId: id });
    expect(b.id).toBe(a.id);
    expect(c.id).toBe(a.id);
    const { threads } = await ada.ok("threads.list", { limit: 100 });
    expect(threads.filter((t: { title: string }) => t.title === "Once")).toHaveLength(1);
    // Another member's request with the same id is a request of their own.
    const theirs = await bea.ok("threads.create", { title: "Once", requestId: id });
    expect(theirs.id).not.toBe(a.id);
  });

  test("messages.send with the same requestId lands once, also when the two arrive at once", async () => {
    const thread = await ada.createThread();
    const id = requestId();
    const input = { thread: thread.id, text: "only once", requestId: id };
    const answers = await Promise.all([
      ada.ok("messages.send", input),
      ada.ok("messages.send", input),
      ada.ok("messages.send", input),
    ]);
    const again = await ada.ok("messages.send", input);
    const ids = new Set([...answers, again].map((answer) => answer.message.id));
    expect(ids.size).toBe(1);
    await ada.idle(thread.id);
    const messages = await ada.messages(thread.id);
    expect(authors(messages)).toEqual(["Ada", "agent"]);
    expect(messages[1]!.text).toBe("You said: only once");
  });

  test("a requestId used again for something else is RequestIdReused, and nothing is sent", async () => {
    const first = await ada.createThread("First");
    const second = await ada.createThread("Second");
    const id = requestId();
    const sent = await ada.ok("messages.send", { thread: first.id, text: "hello", requestId: id });
    for (const input of [
      { thread: second.id, text: "hello", requestId: id },
      { thread: first.id, text: "hello again", requestId: id },
    ]) {
      const { status, body } = await ada.call("messages.send", input);
      expect(status).toBe(422);
      expect(body.error).toMatchObject({ name: "RequestIdReused", from: "app" });
    }
    expect(await ada.ok("threads.get", { thread: second.id })).toMatchObject({ messages: 0 });
    // The same input again is a retry: the message, as it is now.
    const again = await ada.ok("messages.send", { thread: first.id, text: "hello", requestId: id });
    expect(again.message).toEqual(sent.message);

    const made = requestId();
    const thread = await ada.ok("threads.create", { title: "Mine", requestId: made });
    for (const input of [{ title: "Other", requestId: made }, { requestId: made }]) {
      const { status, body } = await ada.call("threads.create", input);
      expect(status).toBe(422);
      expect(body.error).toMatchObject({ name: "RequestIdReused", from: "app" });
    }
    await ada.send(thread.id, "now it has messages");
    await ada.idle(thread.id);
    // A retry answers with the thread as it is now.
    expect(await ada.ok("threads.create", { title: "Mine", requestId: made })).toMatchObject({
      id: thread.id,
      title: "Mine",
      messages: 2,
    });
  });

  test("two members sending at the same moment: both land once, with their own seq, and two replies in order", async () => {
    const thread = await ada.createThread();
    const [fromAda, fromBea] = await Promise.all([
      ada.send(thread.id, "Ada at the same time"),
      bea.send(thread.id, "Bea at the same time"),
    ]);
    expect(fromAda.seq).not.toBe(fromBea.seq);
    await ada.idle(thread.id);
    const messages = await ada.messages(thread.id);
    expect(messages).toHaveLength(4);
    const members = messages.filter((m) => m.author.kind === "member");
    const replies = messages.filter((m) => m.author.kind === "agent");
    expect(members.map((m) => m.id).sort()).toEqual([fromAda.id, fromBea.id].sort());
    expect(replies.map((m) => m.text)).toEqual(members.map((m) => `You said: ${m.text}`));
    expect(replies.every((m) => m.state === "done")).toBe(true);
  });
});

describe("a long thread", () => {
  /** Reads the whole thread a page at a time, newest first; answers each page's time in ms. */
  const pageThrough = async (thread: string) => {
    const times: number[] = [];
    const seqs: number[] = [];
    let before: number | undefined;
    for (;;) {
      const started = performance.now();
      const page = await ada.messages(thread, before, 50);
      times.push(performance.now() - started);
      if (page.length === 0) break;
      seqs.unshift(...page.map((m) => m.seq));
      before = page[0]!.seq;
    }
    return { times, seqs };
  };
  const median = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

  test("a thread of 5,000 messages opens by its last page, and pages backwards, in a time that does not grow with it", async () => {
    const long = await ada.createThread("Five thousand");
    const short = await ada.createThread("Fifty");
    seedThread(platform, long.id, 5000);
    seedThread(platform, short.id, 50);
    // Warm up the connection and the backend.
    for (let i = 0; i < 20; i++) await ada.messages(short.id);

    const opened = await ada.messages(long.id);
    expect(opened.map((m) => m.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 4951 + i));
    expect(await ada.ok("threads.get", { thread: long.id })).toMatchObject({ messages: 5000 });

    const shortTimes: number[] = [];
    for (let i = 0; i < 30; i++) {
      const started = performance.now();
      await ada.messages(short.id);
      shortTimes.push(performance.now() - started);
    }
    const lastPageTimes: number[] = [];
    for (let i = 0; i < 30; i++) {
      const started = performance.now();
      await ada.messages(long.id);
      lastPageTimes.push(performance.now() - started);
    }
    const { times, seqs } = await pageThrough(long.id);
    expect(seqs).toEqual(Array.from({ length: 5000 }, (_, i) => i + 1));
    expect(times).toHaveLength(101); // 100 pages and the empty one past the start

    const report = {
      "last page of 50 messages (median of 30, ms)": median(shortTimes),
      "last page of 5,000 messages (median of 30, ms)": median(lastPageTimes),
      "pages 1-10 from the end (median, ms)": median(times.slice(0, 10)),
      "pages 91-100 from the end, the oldest (median, ms)": median(times.slice(90, 100)),
      "all 100 pages (total, ms)": times.slice(0, 100).reduce((a, b) => a + b, 0),
    };
    console.log("Page timings, through the platform:", JSON.stringify(report, null, 2));
    // Generous bounds: a page that grew with the thread would be tens of times slower.
    expect(median(lastPageTimes)).toBeLessThan(median(shortTimes) * 3 + 10);
    expect(median(times.slice(90, 100))).toBeLessThan(median(times.slice(0, 10)) * 3 + 10);

    // A send to the long thread takes what a send to the short one takes, and gets seq 5001.
    const timeSends = async (thread: string) => {
      const times: number[] = [];
      for (let i = 0; i < 9; i++) {
        const started = performance.now();
        await ada.send(thread, `send ${i}`);
        times.push(performance.now() - started);
      }
      return median(times);
    };
    const shortSend = await timeSends(short.id);
    const longSend = await timeSends(long.id);
    console.log("Send times (median of 9, ms):", JSON.stringify({ shortSend, longSend }));
    expect(longSend).toBeLessThan(shortSend * 3 + 5);
    await ada.idle(long.id);
    await ada.idle(short.id);
    const after = await ada.messages(long.id, undefined, 18);
    expect(after[0]).toMatchObject({ seq: 5001, text: "send 0" });
    expect(after.filter((m) => m.author.kind === "member").map((m) => m.text)).toEqual(
      Array.from({ length: 9 }, (_, i) => `send ${i}`),
    );
    expect(after.filter((m) => m.author.kind === "agent").map((m) => m.text)).toEqual(
      Array.from({ length: 9 }, (_, i) => `You said: send ${i}`),
    );
  });
});

describe("refusals", () => {
  test("an unknown thread is UnknownThread, from the app", async () => {
    for (const [op, input] of [
      ["threads.get", { thread: "t-nope" }],
      ["messages.list", { thread: "t-nope" }],
      ["messages.send", { thread: "t-nope", text: "hi", requestId: requestId() }],
    ] as const) {
      const { status, body } = await ada.call(op, input);
      expect(status, op).toBe(422);
      expect(body.error, op).toMatchObject({ name: "UnknownThread", from: "app" });
    }
  });

  test("input the schema refuses is answered by the platform; the backend never sees it", async () => {
    const thread = await ada.createThread();
    for (const input of [
      { thread: thread.id, text: "", requestId: requestId() },
      { thread: thread.id, text: "x".repeat(20_001), requestId: requestId() },
      { thread: thread.id, text: "hi", requestId: "short" },
      { thread: thread.id, text: "hi" },
    ]) {
      const { status, body } = await ada.call("messages.send", input);
      expect(status).toBe(400);
      expect(body.error).toMatchObject({ name: "InvalidInput", from: "platform" });
    }
    expect((await ada.call("messages.list", { thread: thread.id, limit: 201 })).status).toBe(400);
    expect((await ada.call("threads.list", { limit: 0 })).status).toBe(400);
    expect(
      (await ada.call("threads.create", { title: "x".repeat(201), requestId: requestId() })).status,
    ).toBe(400);
    expect(await ada.ok("threads.get", { thread: thread.id })).toMatchObject({ messages: 0 });
  });

  test("a call straight to the backend's port without a caller token is refused", async () => {
    const body = JSON.stringify({});
    const headers = { "content-type": "application/json" };
    expect((await raw(backendPort, "POST", "/bb/op/threads.list", headers, body)).status).toBe(401);
    // A frame token is not a caller token.
    const frameToken = await ada.frameToken();
    const forged = await raw(
      backendPort,
      "POST",
      "/bb/op/threads.list",
      { ...headers, "bb-caller": frameToken },
      body,
    );
    expect(forged.status).toBe(401);
    // Through the platform, the same call works.
    const through = await frameCall(
      platform.url,
      frameToken,
      `/api/w/${ada.ws}/app.bb.agents/threads.list`,
      {},
    );
    expect(through.status).toBe(200);
  });
});

describe("text as it is written", () => {
  test("a page read while a reply is being written says what the events say at the same rev, also between the halves of an emoji", async () => {
    const thread = await ada.createThread("Emoji");
    const events = await bea.subscribe(`thread/${thread.id}`);
    // The echo model writes four UTF-16 units at a time, so every third piece ends in half an emoji.
    const text = "a🙂".repeat(40);
    await ada.send(thread.id, text);
    const pages: Message[] = [];
    for (;;) {
      const [last] = await bea.messages(thread.id, undefined, 1);
      if (last?.author.kind === "agent") {
        pages.push(last);
        if (last.state === "done") break;
      }
    }
    const reply = pages[pages.length - 1]!;
    expect(reply.text).toBe(`You said: ${text}`);
    await events.waitFor(() =>
      eventsOn(events, `thread/${thread.id}`).some(
        (e) => e["message"]?.id === reply.id && e["message"].state === "done",
      ),
    );
    events.close();

    // The reply's text at each rev, as a reader who applies the events has it.
    const atRev = new Map<number, string>();
    let sofar = "";
    for (const event of eventsOn(events, `thread/${thread.id}`)) {
      if (event["type"] === "message" && event["message"].id === reply.id) {
        sofar = event["message"].text;
        atRev.set(event["message"].rev, sofar);
      } else if (event["type"] === "text" && event["id"] === reply.id) {
        sofar += event["text"];
        atRev.set(event["rev"], sofar);
      }
    }
    expect(pages.filter((page) => page.state === "writing" && page.rev > 1).length).toBeGreaterThan(
      5,
    );
    for (const page of pages) expect(page.text, `rev ${page.rev}`).toBe(atRev.get(page.rev));
    for (const shown of atRev.values()) expect(shown.isWellFormed()).toBe(true);
  });

  test("a message too long for one event arrives cut; the reader reads it again and takes its text, though its rev is the same", async () => {
    const thread = await ada.createThread("Long");
    const events = await bea.subscribe(`thread/${thread.id}`);
    const page = await bea.messages(thread.id);
    // 20,000 characters of three bytes: 60 KB, which fits in a call but not in one event.
    const text = "中".repeat(20_000);
    const sent = await ada.send(thread.id, text);
    await events.waitFor(() =>
      eventsOn(events, `thread/${thread.id}`).some((e) => e["message"]?.id === sent.id),
    );
    events.close();
    const seen = eventsOn(events, `thread/${thread.id}`).filter(
      (e) => e["message"]?.id === sent.id,
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ type: "message", cut: true, message: { rev: sent.rev } });
    expect(seen[0]!["message"].text.length).toBeLessThan(text.length);
    const read = await apply(page, seen, readAgain(bea));
    expect(read).toEqual([sent]);
    expect(read[0]!.text).toBe(text);
  });

  // The platform refuses a call over 64 KB before it looks at the schema, and 20,000 emoji are
  // 80 KB, though the schema allows them. Its limit for calls is being raised to 256 KB.
  test.skip("20,000 emoji, the longest message, are taken (skipped until the platform takes calls up to 256 KB)", async () => {
    const thread = await ada.createThread("Emoji, the most");
    const text = "🙂".repeat(20_000);
    const sent = await ada.send(thread.id, text);
    expect(sent.text).toBe(text);
  });
});
