/**
 * Threads as Agents has them, through a real platform (bb box's slice 2): Ada, the owner, and
 * Bea, a member. A thread renamed, titled again, pinned, archived, restored and deleted, made
 * private and shared again; each member's own row (watch, settle, snooze, unread); older
 * messages; the queue; and what a page keeps across a reload. The other member's page follows
 * each change on her own topic, without a reload.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_KEPT_VALUE_BYTES } from "@bb-box/agents-plugin";
import type {
  ChatHistoryPage,
  ChatMessage,
  MemberEvent,
  ThreadState,
  ThreadSummary,
} from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
  API,
  Client,
  agentsApps,
  echoEnv,
  requestId,
  settled,
  Told,
  type View,
} from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "bbx-agents-threads-"));
/** While this file is there, the echo model holds a reply to a `/stall` message. */
const stall = join(folder, "stall");
/** What the stand-in model answers: a reply, or a title. */
let answer = "The stand-in answers.";
const MODEL = "standin/big-1";

let standIn: Server;
let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;

beforeAll(async () => {
  standIn = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      if (request.url !== "/complete") return response.writeHead(404).end();
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(answer);
    });
  });
  await new Promise<void>((resolve) => standIn.listen(0, "127.0.0.1", resolve));
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo({
    apps: agentsApps(),
    env: {
      ...echoEnv,
      AGENTS_ECHO_STALL_WHILE: stall,
      AGENTS_TEST_MODEL_PROVIDERS: fileURLToPath(
        new URL("./stand-in-provider.ts", import.meta.url),
      ),
      AGENTS_TEST_STAND_IN_URL: `http://127.0.0.1:${(standIn.address() as AddressInfo).port}`,
    },
  }));
  await platform.waitFor(/\[agents\] ready/);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
  standIn.close();
  rmSync(folder, { recursive: true, force: true });
});

type Row = Extract<MemberEvent, { type: "thread" }>["thread"];
/** The thread's row, as a list is told of it, once `check` takes it. */
const row =
  (threadId: string, check: (thread: Row) => boolean = () => true) =>
  (event: MemberEvent) =>
    event.type === "thread" &&
    event.thread.id === threadId &&
    check(event.thread);
const deleted = (threadId: string) => (event: MemberEvent) =>
  event.type === "thread.deleted" && event.threadId === threadId;
const viewerOf = (threadId: string) => (event: MemberEvent) =>
  event.type === "thread.viewer" && event.threadId === threadId;

/** The ids of the threads a member's list shows. */
const listed = async (client: Client, input: object = {}) =>
  (
    (await client.ok("threads.list", input)) as { threads: ThreadSummary[] }
  ).threads.map((thread) => thread.id);

/** A refusal, by the name it came with. */
const refused = async (client: Client, op: string, input: object) => {
  const { status, body } = await client.call(op, input);
  return [status, body.error?.name];
};

/** Her subscription to the thread's topic ended, with the backend's reason. */
const ended = (view: View) =>
  view.events.waitFor(
    (messages) =>
      messages.some(
        (message) =>
          message["type"] === "ended" &&
          message["topic"] === `${API}/thread/${view.threadId}`,
      ),
    30_000,
  );

const textOf = (message: ChatMessage) =>
  message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");
const replied = (text: string) => (state: ThreadState) =>
  settled(state) &&
  state.messages.some((message) =>
    textOf(message).includes(`You said: ${text}`),
  );

/** A shared thread of Ada's, answered, with Bea following it. */
async function shared(text: string): Promise<{ id: string; theirs: View }> {
  const thread = await ada.ok("threads.create", {
    text,
    requestId: requestId(),
  });
  const theirs = await bea.follow(thread.id);
  await theirs.until(replied(text));
  return { id: thread.id, theirs };
}

describe("threads as Agents has them", () => {
  test("renamed, pinned, archived, restored and deleted by its owner: the other member's list follows each", async () => {
    const hers = await Told.open(bea);
    const his = await Told.open(ada);
    const { id, theirs } = await shared("first words");

    let at = hers.mark();
    await ada.ok("threads.update", { threadId: id, title: "Harbour plans" });
    await hers.next(
      at,
      row(id, (thread) => thread.title === "Harbour plans"),
    );
    // The thread itself, which her open view follows, says the same.
    await theirs.until((state) => state.info.title === "Harbour plans");
    // An empty title is none.
    expect(
      await refused(ada, "threads.update", { threadId: id, title: "  " }),
    ).toEqual([422, "Invalid"]);

    // A pin is Ada's own: her list hears it, Bea's does not.
    at = hers.mark();
    const pinnedFrom = his.mark();
    const pinned = (await ada.ok("threads.pin", {
      threadId: id,
      pinned: true,
    })) as ThreadSummary;
    expect(pinned.pinnedAt).toEqual(expect.any(Number));
    await his.next(
      pinnedFrom,
      (event) =>
        viewerOf(id)(event) &&
        event.type === "thread.viewer" &&
        event.viewer.pinnedAt !== null,
    );
    const placed = (await ada.ok("threads.reorder", {
      threadId: id,
      shelf: "pinned",
      orderKey: "m",
    })) as ThreadSummary;
    expect(placed.viewer).toMatchObject({ pinOrderKey: "m" });
    expect(
      await refused(ada, "threads.reorder", {
        threadId: id,
        shelf: "pinned",
        orderKey: "M!",
      }),
    ).toEqual([422, "Invalid"]);

    // Archived: gone from her list, there in her archive; then restored.
    await ada.ok("threads.archive", { threadId: id });
    await hers.next(
      at,
      row(id, (thread) => thread.archivedAt !== null),
    );
    // Nothing of Ada's own row reached her before it (one topic, in order).
    expect(hers.since(at).filter(viewerOf(id))).toEqual([]);
    expect(await listed(bea)).not.toContain(id);
    expect(await listed(bea, { archived: true })).toContain(id);
    at = hers.mark();
    await ada.ok("threads.unarchive", { threadId: id });
    await hers.next(
      at,
      row(id, (thread) => thread.archivedAt === null),
    );
    expect(await listed(bea)).toContain(id);
    expect(await listed(bea, { archived: true })).not.toContain(id);

    // Its owner, or the server's, deletes it (single-player.test.ts asks that nobody else can).
    at = hers.mark();
    expect(await ada.ok("threads.delete", { threadId: id })).toEqual({
      ok: true,
    });
    await hers.next(at, deleted(id));
    await ended(theirs);
    expect(await listed(bea)).not.toContain(id);
    expect(await refused(bea, "threads.state", { threadId: id })).toEqual([
      422,
      "NotFound",
    ]);
    expect(await refused(ada, "threads.state", { threadId: id })).toEqual([
      422,
      "NotFound",
    ]);
  });

  test("made private, the other member hears no more of it and loses it; shared again, it is back", async () => {
    const hers = await Told.open(bea);
    const { id, theirs } = await shared("said to everyone");

    // Its owner decides who sees it (single-player.test.ts asks that nobody else can).
    let at = hers.mark();
    await ada.ok("threads.update", { threadId: id, private: true });
    await ended(theirs);
    await hers.next(at, deleted(id));
    expect(await listed(bea)).not.toContain(id);
    expect(await refused(bea, "threads.state", { threadId: id })).toEqual([
      422,
      "NotFound",
    ]);
    expect((await bea.subscribe(theirs.events, `thread/${id}`)).status).toBe(
      403,
    );
    // Home uses the same readable directory, even though its caller is box, not Agents.
    expect(
      (await ada.person.call("POST", "/shell/items/agents")).body.items,
    ).toContainEqual(expect.objectContaining({ path: `/${id}` }));
    expect(
      (await bea.person.call("POST", "/shell/items/agents")).body.items,
    ).not.toContainEqual(expect.objectContaining({ path: `/${id}` }));
    // What is said in it now is Ada's alone.
    const mine = await ada.follow(id);
    await ada.ok("threads.send", {
      threadId: id,
      text: "only for me",
      requestId: requestId(),
    });
    await mine.until(replied("only for me"));
    expect(JSON.stringify(hers.events.messages)).not.toContain("only for me");
    expect(JSON.stringify(theirs.events.messages)).not.toContain("only for me");

    at = hers.mark();
    await ada.ok("threads.update", { threadId: id, private: false });
    await hers.next(
      at,
      row(id, (thread) => !thread.private),
    );
    expect(await listed(bea)).toContain(id);
    const again = await bea.follow(id);
    expect(JSON.stringify(again.state!.messages)).toContain("only for me");
  });

  test("a member's own row: watch, settle, snooze and unread are hers; the owner's settle is everyone's", async () => {
    const hers = await Told.open(bea);
    const his = await Told.open(ada);
    const from = his.mark();
    const { id } = await shared("for the inbox");
    expect(await listed(bea, { scope: "inbox" })).not.toContain(id);

    let at = hers.mark();
    const watched = (await bea.ok("threads.watch", {
      threadId: id,
      watching: true,
    })) as ThreadSummary;
    expect(watched.viewer).toMatchObject({
      role: "watcher",
      inboxAt: expect.any(Number),
    });
    await hers.next(at, viewerOf(id));
    expect(await listed(bea, { scope: "inbox" })).toContain(id);

    const mine = (await bea.ok("threads.settle", {
      threadId: id,
      settled: true,
    })) as ThreadSummary;
    expect(mine.viewer!.settledAt).toEqual(expect.any(Number));
    // Hers alone: the thread is not settled.
    expect(mine.settledAt).toBeNull();
    expect(
      ((await ada.ok("threads.get", { threadId: id })) as ThreadSummary)
        .settledAt,
    ).toBeNull();
    await bea.ok("threads.settle", { threadId: id, settled: false });

    const until = Date.now() + 3_600_000;
    const snoozed = (await bea.ok("threads.snooze", {
      threadId: id,
      until,
    })) as ThreadSummary;
    expect(snoozed.viewer).toMatchObject({ snoozedUntil: until });
    const woken = (await bea.ok("threads.snooze", {
      threadId: id,
      until: null,
    })) as ThreadSummary;
    expect(woken.viewer).toMatchObject({ snoozedUntil: null });

    await bea.ok("threads.markRead", { threadId: id });
    expect(
      ((await bea.ok("threads.get", { threadId: id })) as ThreadSummary).unread,
    ).toBe(false);
    expect(await bea.ok("threads.markUnread", { threadId: id })).toEqual({
      ok: true,
    });
    expect(
      ((await bea.ok("threads.get", { threadId: id })) as ThreadSummary).unread,
    ).toBe(true);

    await bea.ok("threads.watch", { threadId: id, watching: false });
    expect(await listed(bea, { scope: "inbox" })).not.toContain(id);

    // The owner's settle settles the thread for everyone: Bea's list is told.
    at = hers.mark();
    await ada.ok("threads.settle", { threadId: id, settled: true });
    await hers.next(
      at,
      row(
        id,
        (thread) => thread.settledAt !== null && thread.settledBy === "owner",
      ),
    );
    at = hers.mark();
    await ada.ok("threads.settle", { threadId: id, settled: false });
    await hers.next(
      at,
      row(id, (thread) => thread.settledAt === null),
    );
    // Ada's list heard her own row, and nothing of Bea's.
    const rows = his.since(from).filter(viewerOf(id));
    expect(rows.length).toBeGreaterThan(0);
    for (const event of rows) {
      expect(event.type === "thread.viewer" && event.viewer.role).toBe("owner");
    }
  });

  test("older messages, a page at a time, for whoever may read the thread", async () => {
    const thread = (await ada.ok("threads.create", {
      requestId: requestId(),
    })) as ThreadSummary;
    const mine = await ada.follow(thread.id);
    for (const text of ["one", "two", "three"]) {
      await ada.ok("threads.send", {
        threadId: thread.id,
        text,
        requestId: requestId(),
      });
      await mine.until(replied(text));
    }
    const pages = async (client: Client) => {
      const said: string[] = [];
      let before: string | null | undefined;
      for (let reads = 0; before !== null; reads++) {
        expect(reads).toBeLessThan(10);
        const page = (await client.ok("threads.history", {
          threadId: thread.id,
          limit: 2,
          ...(before === undefined ? {} : { before }),
        })) as ChatHistoryPage;
        said.unshift(
          ...page.messages
            .filter((message) => message.role === "user")
            .map(textOf),
        );
        before = page.before;
      }
      return said;
    };
    expect(await pages(ada)).toEqual(["one", "two", "three"]);
    expect(await pages(bea)).toEqual(["one", "two", "three"]);
    await ada.ok("threads.update", { threadId: thread.id, private: true });
    expect(
      await refused(bea, "threads.history", { threadId: thread.id }),
    ).toEqual([422, "NotFound"]);
  });

  test("the queue: a waiting message changed, moved, taken out, held by a stop and not sent now while held, let go, and one sent now", async () => {
    writeFileSync(stall, "");
    const thread = (await ada.ok("threads.create", {
      requestId: requestId(),
    })) as ThreadSummary;
    const threadId = thread.id;
    const view = await ada.follow(threadId);
    await ada.ok("threads.send", {
      threadId,
      text: "Please answer.\n/stall",
      requestId: requestId(),
    });
    await view.until(
      (state) => state.busy && state.messages.at(-1)?.role === "assistant",
    );
    // Home derives both the status and its summary from the same readable directory.
    await expect
      .poll(
        async () => (await ada.person.call("POST", "/shell/items/agents")).body,
      )
      .toMatchObject({
        summary: "1 working, 0 need you",
        items: expect.arrayContaining([
          expect.objectContaining({ path: `/${threadId}`, status: "runtime" }),
        ]),
      });
    const queue = async (text: string) => {
      const sent = (await ada.ok("threads.send", {
        threadId,
        text,
        delivery: "queue",
        requestId: requestId(),
      })) as { messageId: string; queued: boolean };
      expect(sent.queued).toBe(true);
      return sent.messageId;
    };
    const first = await queue("first");
    const second = await queue("second");
    const third = await queue("third");
    const queued = (state: ThreadState) => state.queued.map((one) => one.text);
    await view.until((state) => queued(state).length === 3);

    await ada.ok("threads.queueEdit", {
      threadId,
      queuedId: first,
      text: "first, changed",
    });
    await ada.ok("threads.queueReorder", {
      threadId,
      queuedId: third,
      beforeId: first,
    });
    await ada.ok("threads.queueRemove", { threadId, queuedId: second });
    await view.until(
      (state) =>
        JSON.stringify(queued(state)) ===
        JSON.stringify(["third", "first, changed"]),
    );
    // Bea reads Ada's shared thread and changes nothing in it, its queue included.
    expect(
      await refused(bea, "threads.queueReorder", {
        threadId,
        queuedId: first,
        beforeId: third,
      }),
    ).toEqual([422, "Denied"]);
    await ada.ok("threads.queueReorder", {
      threadId,
      queuedId: first,
      beforeId: third,
    });
    await view.until(
      (state) =>
        JSON.stringify(queued(state)) ===
        JSON.stringify(["first, changed", "third"]),
    );

    // A stop that holds the queue: nothing in it starts until it is let go.
    await ada.ok("threads.stop", { threadId, holdQueue: true });
    await view.until(
      (state) =>
        !state.busy &&
        state.queued.length === 2 &&
        state.queued.every((one) => one.held),
    );
    // Held, nothing in it is sent now either: it is let go first.
    const promoted = await ada.call("threads.queuePromote", {
      threadId,
      queuedId: third,
    });
    expect([promoted.status, promoted.body.error]).toEqual([
      422,
      expect.objectContaining({
        name: "Conflict",
        message:
          "The queue is held. Let it go first, and what waits goes in its turn.",
      }),
    ]);
    expect(view.state!.queued.map((one) => one.text)).toEqual([
      "first, changed",
      "third",
    ]);
    rmSync(stall);
    await ada.ok("threads.queueResume", { threadId });
    await view.until(
      (state) => replied("third")(state) && state.queued.length === 0,
    );
    const asked = view
      .state!.messages.filter((message) => message.role === "user")
      .map(textOf);
    expect(asked.slice(-2)).toEqual(["first, changed", "third"]);

    // One sent now, while a run is going: it joins the run.
    writeFileSync(stall, "");
    await ada.ok("threads.send", {
      threadId,
      text: "Again.\n/stall",
      requestId: requestId(),
    });
    await view.until(
      (state) => state.busy && state.messages.at(-1)?.role === "assistant",
    );
    const now = await queue("join in");
    await view.until((state) => queued(state).includes("join in"));
    await ada.ok("threads.queuePromote", { threadId, queuedId: now });
    rmSync(stall);
    await view.until(
      (state) =>
        settled(state) &&
        state.queued.length === 0 &&
        state.messages.some(
          (message) =>
            message.role === "user" &&
            textOf(message) === "join in" &&
            message.intent === "steer",
        ),
    );
    expect(existsSync(stall)).toBe(false);
  });

  test("what a page keeps comes back after a reload and reaches her other pages, and nobody else's", async () => {
    const other = await Told.open(ada);
    const hers = await Told.open(bea);
    const at = other.mark();
    const herAt = hers.mark();
    const draft = JSON.stringify({ thr_x: { text: "half a thought" } });
    const { revision } = (await ada.ok("users.keep", {
      key: "agents:composer-drafts:v1",
      value: draft,
    })) as { revision: number };
    await other.next(
      at,
      (event) =>
        event.type === "live" &&
        event.name === "users.kept" &&
        JSON.stringify(event.value) ===
          JSON.stringify({ key: "agents:composer-drafts:v1", revision }),
    );
    // A reload: a page of hers with a frame token of its own.
    const reloaded = new Client(platform, people.ada, ws);
    expect(await reloaded.ok("users.kept", {})).toEqual({
      items: [{ key: "agents:composer-drafts:v1", value: draft, revision }],
    });
    expect(await bea.ok("users.kept", {})).toEqual({ items: [] });
    // As much as a value may hold gets past the platform, even where JSON doubles it; more is
    // refused by Agents.
    const most = '"'.repeat(MAX_KEPT_VALUE_BYTES);
    await ada.ok("users.keep", { key: "most", value: most });
    expect(
      (await ada.ok("users.kept", { keys: ["most"] })).items[0].value,
    ).toBe(most);
    expect(
      await refused(ada, "users.keep", { key: "most", value: `${most}"` }),
    ).toEqual([422, "Invalid"]);
    const last = (await ada.ok("users.keep", { key: "most", value: null })) as {
      revision: number;
    };
    expect(await ada.ok("users.kept", { keys: ["most"] })).toEqual({
      items: [],
    });
    // Bea's topic heard nothing of it, up to the last, which her other page has (one loop tells
    // both, in order).
    await other.next(
      at,
      (event) =>
        event.type === "live" &&
        (event.value as { revision?: number }).revision === last.revision,
    );
    expect(JSON.stringify(hers.since(herAt))).not.toContain("users.kept");
  });
  test("titled again by a small model, which the other member's list follows", async () => {
    await ada.ok("modelAccess.setKey", {
      scope: "personal",
      provider: "standin",
      key: "sk-ada",
    });
    const hers = await Told.open(bea);
    const thread = (await ada.ok("threads.create", {
      model: MODEL,
      text: "plan the harbour",
      requestId: requestId(),
    })) as ThreadSummary;
    const mine = await ada.follow(thread.id);
    // Its first title is the model's too.
    await mine.until(
      (state) => settled(state) && state.info.title === "The stand-in answers",
    );
    answer = "Harbour plans, again";
    const at = hers.mark();
    await ada.ok("threads.update", { threadId: thread.id, retitle: true });
    await hers.next(
      at,
      row(thread.id, (row) => row.title === "Harbour plans, again"),
    );
    await mine.until((state) => state.info.title === "Harbour plans, again");
    answer = "The stand-in answers.";
    await ada.ok("modelAccess.signOut", {
      scope: "personal",
      provider: "standin",
    });
  });
});
