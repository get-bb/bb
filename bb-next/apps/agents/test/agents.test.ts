/**
 * The Agents backend against a real platform, with no UI: two members, Ada (the owner) and Bea,
 * call `app.bb.agents` from the frame of a frontend-only fixture app that uses it.
 */
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { cleanUp, frameCall, raw, type Running, withTwo } from "../../../platform/test/platform.ts";
import type { Message } from "../src/store.ts";
import { agentsApps, apply, Client, echoEnv, eventsOn, requestId } from "./helpers.ts";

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
    await ada.send(thread.id, text);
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
      message: { seq: 3, author: { name: "Ada" }, text },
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
    // The pieces are the reply as pi committed it while writing; the end carries the whole text.
    expect(`You said: ${text}`.startsWith(pieces.map((e) => e["text"]).join(""))).toBe(true);
    expect(seen[seen.length - 1]).toMatchObject({
      type: "message",
      message: { id: reply.id, state: "done", text: `You said: ${text}`, rev: pieces.length + 2 },
    });
    expect(reply.rev).toBe(pieces.length + 2);

    // The page read after subscribing, with the events applied, is what the API now answers.
    expect(apply(page, seen)).toEqual(final);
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
  /** Seeds a thread straight into the store: `count` messages, every one answered. */
  const seed = (thread: string, count: number) => {
    const db = new DatabaseSync(join(platform.dataDir, "apps", "agents", "agents.sqlite"), {
      timeout: 5000,
    });
    try {
      db.exec("begin immediate");
      const insert = db.prepare(
        `insert into messages (id, thread, seq, author_kind, author_id, author_name, text, state,
           rev, created_at, reply_to, answered) values (?, ?, ?, ?, ?, ?, ?, 'done', 1, ?, ?, 1)`,
      );
      const now = Date.now() - count * 1000;
      for (let seq = 1; seq <= count; seq++) {
        const member = seq % 2 === 1;
        insert.run(
          `m-seed-${thread}-${seq}`,
          thread,
          seq,
          member ? "member" : "agent",
          member ? "seed" : null,
          member ? "Seed" : null,
          member ? `Message ${seq}` : `You said: Message ${seq - 1}`,
          now + seq * 1000,
          member ? null : `m-seed-${thread}-${seq - 1}`,
        );
      }
      db.prepare("update threads set messages = ? where id = ?").run(count, thread);
      db.exec("commit");
    } finally {
      db.close();
    }
  };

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
    seed(long.id, 5000);
    seed(short.id, 50);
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

    // Sending to the long thread is as quick as ever, and gets seq 5001.
    const sent = await ada.send(long.id, "after five thousand");
    expect(sent.seq).toBe(5001);
    await ada.idle(long.id);
    const last = await ada.messages(long.id, undefined, 2);
    expect(last.map((m) => [m.seq, m.text])).toEqual([
      [5001, "after five thousand"],
      [5002, "You said: after five thousand"],
    ]);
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
