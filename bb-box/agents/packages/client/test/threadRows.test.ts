// The page's rows (`createThreadRows`): what is a row, how the gateway's events change them, what
// a command shows before its answer, and what is kept between visits.
import type {
  ThreadSummary,
  ThreadViewer,
  MemberEvent,
} from "@bb-box/agents-protocol";
import { describe, expect, it } from "vitest";
import {
  createThreadRows,
  inInbox,
  type ThreadRowsOptions,
} from "../src/threadRows.ts";

const T0 = 1_700_000_000_000;

const viewerOf = (patch: Partial<ThreadViewer> = {}): ThreadViewer => ({
  role: "owner",
  inboxAt: T0,
  pinnedAt: null,
  pinOrderKey: null,
  activeOrderKey: null,
  snoozedUntil: null,
  snoozedAt: null,
  lastSnoozeWakeAt: null,
  settledAt: null,
  unsettledAt: null,
  visitedAt: T0,
  ...patch,
});

function summaryOf(patch: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: "thr_1",
    title: "A thread",
    kind: "chat",
    status: "idle",
    private: false,
    createdBy: "me",
    parentId: null,
    place: null,
    model: "anthropic/claude",
    thinking: "medium",
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    unread: false,
    pinnedAt: null,
    ownerId: "me",
    settledAt: null,
    settledBy: null,
    autoSettleDisabledAt: null,
    viewer: viewerOf(),
    ...patch,
  } as ThreadSummary;
}

class Refused extends Error {
  constructor(readonly status: number) {
    super(`refused ${status}`);
  }
}

/** One person's gateway: threads the test keeps, and the member's events it sends. */
function gateway(
  listed: ThreadSummary[],
  options: Partial<ThreadRowsOptions> = {},
) {
  const kept = new Map(listed.map((summary) => [summary.id, summary]));
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  let send: ((event: MemberEvent) => void) | undefined;
  let unreachable = false;
  const answers = new Map<
    string,
    (input: Record<string, unknown>) => unknown
  >();
  const rows = createThreadRows({
    me: "me",
    call: async (op, input) => {
      calls.push({ op, input });
      if (unreachable) throw new TypeError("Failed to fetch");
      const answer = answers.get(op);
      if (answer !== undefined) return answer(input);
      if (op === "threads.list") {
        return {
          threads: [...kept.values()].filter(
            (one) => (one.archivedAt !== null) === (input.archived === true),
          ),
        };
      }
      if (op === "threads.get") {
        const found = kept.get(String(input.threadId));
        if (found === undefined) throw new Refused(404);
        return found;
      }
      return { ok: true };
    },
    statusOf: (error) => (error instanceof Refused ? error.status : undefined),
    follow: async (handlers) => {
      send = handlers.event;
      return () => {};
    },
    ...options,
  });
  return {
    rows,
    kept,
    calls,
    answers,
    event: (event: MemberEvent) => send!(event),
    offline: (value: boolean) => void (unreachable = value),
    ids: () => [...rows.state().rows.keys()].toSorted(),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the inbox", () => {
  it("is a person's own threads and those they joined, never a child thread", () => {
    expect(inInbox(summaryOf({ ownerId: "me" }), "me")).toBe(true);
    expect(
      inInbox(
        summaryOf({
          ownerId: "other",
          viewer: viewerOf({ inboxAt: null, role: null }),
        }),
        "me",
      ),
    ).toBe(false);
    expect(
      inInbox(
        summaryOf({ ownerId: "other", viewer: viewerOf({ role: "watcher" }) }),
        "me",
      ),
    ).toBe(true);
    expect(inInbox(summaryOf({ ownerId: "me", parentId: "p" }), "me")).toBe(
      false,
    );
  });
});

describe("the rows", () => {
  it("are the inbox, archived threads too, once the list is read", async () => {
    const { rows, ids } = gateway([
      summaryOf({ id: "a" }),
      summaryOf({ id: "b", archivedAt: T0 }),
      summaryOf({
        id: "theirs",
        ownerId: "other",
        viewer: viewerOf({ role: null, inboxAt: null }),
      }),
    ]);
    expect(rows.state().status).toBe("empty");
    await rows.listed();
    expect(ids()).toEqual(["a", "b"]);
    expect(rows.state().status).toBe("live");
    // A summary the rows do not show is still known, for a page that reads it.
    expect(rows.get("theirs")).toMatchObject({ id: "theirs" });
  });

  it("with every thread, are each thread the person may read, listed as all of them", async () => {
    const { rows, ids, calls } = gateway(
      [
        summaryOf({ id: "a" }),
        summaryOf({
          id: "theirs",
          ownerId: "other",
          viewer: viewerOf({ role: null, inboxAt: null }),
        }),
        summaryOf({ id: "child", parentId: "a" }),
      ],
      { everyThread: true },
    );
    await rows.listed();
    expect(ids()).toEqual(["a", "child", "theirs"]);
    expect(rows.ofInbox(rows.get("theirs")!)).toBe(true);
    expect(rows.ofInbox(rows.get("child")!)).toBe(false);
    expect(
      calls
        .filter((call) => call.op === "threads.list")
        .map((call) => call.input),
    ).toEqual([
      { scope: "all", archived: false },
      { scope: "all", archived: true },
    ]);
  });

  it("change with the member's events, keeping the person's own fields from the last read", async () => {
    const { rows, event, kept } = gateway([
      summaryOf({ id: "a", viewer: viewerOf({ pinnedAt: 5 }) }),
    ]);
    await rows.listed();
    const { viewer: _viewer, ...told } = summaryOf({
      id: "a",
      title: "Renamed",
    });
    event({ type: "thread", thread: told });
    await settle();
    expect(rows.state().rows.get("a")).toMatchObject({
      title: "Renamed",
      viewer: { pinnedAt: 5 },
    });
    event({
      type: "thread.viewer",
      threadId: "a",
      viewer: viewerOf({ settledAt: 9 }),
    });
    expect(rows.state().rows.get("a")?.viewer?.settledAt).toBe(9);
    event({ type: "thread.deleted", threadId: "a" });
    expect(rows.state().rows.has("a")).toBe(false);
    // A thread heard of for the first time is read to see whose it is.
    kept.set("new", summaryOf({ id: "new" }));
    event({ type: "thread", thread: summaryOf({ id: "new" }) });
    await expect.poll(() => rows.state().rows.has("new")).toBe(true);
  });

  it("tell their listeners once for many changes at a time", async () => {
    const { rows, event } = gateway([
      summaryOf({ id: "a" }),
      summaryOf({ id: "b" }),
    ]);
    await rows.listed();
    let told = 0;
    rows.subscribe(() => told++);
    event({
      type: "thread.viewer",
      threadId: "a",
      viewer: viewerOf({ pinnedAt: 1 }),
    });
    event({
      type: "thread.viewer",
      threadId: "b",
      viewer: viewerOf({ pinnedAt: 2 }),
    });
    await settle();
    expect(told).toBe(1);
  });
});

describe("a thread another thread started", () => {
  // A sub-thread keeps no people of its own: nobody owns it and it is in nobody's inbox.
  const parent = summaryOf({ id: "thr_parent" });
  const child = summaryOf({
    id: "thr_child",
    kind: "sub",
    parentId: "thr_parent",
    ownerId: null,
    viewer: undefined,
  });

  it("is a row as soon as it is heard of, under the thread that started it, so that its card can open it", async () => {
    const { rows, kept, event, ids } = gateway([parent]);
    await rows.listed();
    expect(ids()).toEqual(["thr_parent"]);
    kept.set(child.id, child);
    event({ type: "thread", thread: child });
    await expect.poll(ids).toEqual(["thr_child", "thr_parent"]);
    // A thread somebody else's thread started is not this person's to be told of.
    const stray = summaryOf({
      id: "thr_stray",
      kind: "sub",
      parentId: "thr_of_someone_else",
      ownerId: null,
    });
    kept.set(stray.id, stray);
    event({ type: "thread", thread: stray });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ids()).toEqual(["thr_child", "thr_parent"]);
  });

  it("is a row when the list names it before the thread that started it, as a newest-first list does", async () => {
    const { rows, ids } = gateway([child, parent]);
    await rows.listed();
    expect(ids()).toEqual(["thr_child", "thr_parent"]);
  });
});

describe("a teammate's thread open here", () => {
  const theirs = summaryOf({
    id: "theirs",
    ownerId: "other",
    viewer: viewerOf({ role: null, inboxAt: null }),
  });

  it("is a row while a page reads it, and not after", async () => {
    const { rows, kept, ids } = gateway([summaryOf({ id: "mine" })]);
    await rows.listed();
    kept.set("theirs", theirs);
    const release = rows.read("theirs");
    await rows.refresh("theirs");
    expect(ids()).toEqual(["mine", "theirs"]);
    release();
    expect(ids()).toEqual(["mine"]);
  });

  it("opened, is a row when its summary and its state are the person's to read, until let go", async () => {
    const { rows, kept, calls, answers, ids } = gateway([
      summaryOf({ id: "mine" }),
    ]);
    await rows.listed();
    kept.set("theirs", theirs);
    answers.set("threads.state", (input) => {
      if (input.threadId === "secret") throw new Refused(403);
      return { messages: [] };
    });
    const before = calls.length;
    expect(await rows.open("theirs")).toBe(true);
    expect(calls.slice(before).map((call) => call.op)).toEqual([
      "threads.state",
      "threads.get",
    ]);
    expect(ids()).toEqual(["mine", "theirs"]);
    // A page that read it and lets go of it lets go of the row.
    rows.read("theirs")();
    expect(ids()).toEqual(["mine"]);
    // Refused (a private thread, its creator's alone), or not there at all: not a row.
    expect(await rows.open("secret")).toBe(false);
    expect(await rows.open("nowhere")).toBe(false);
    expect(ids()).toEqual(["mine"]);
  });
});

describe("a thread the person lost here", () => {
  it("is not asked for when they are told they have no part in it now, and is when they have one again", async () => {
    const secret = summaryOf({ id: "secret", private: true, ownerId: "other" });
    const { rows, kept, calls, event, ids } = gateway([
      summaryOf({ id: "mine" }),
      secret,
    ]);
    await rows.listed();
    // Open here when they are taken out of it.
    const release = rows.read("secret");
    rows.lost("secret");
    kept.delete("secret");
    const before = calls.length;
    event({
      type: "thread.viewer",
      threadId: "secret",
      viewer: viewerOf({ role: null, inboxAt: null }),
    });
    event({ type: "thread.deleted", threadId: "secret" });
    await settle();
    expect(calls.slice(before).map((call) => call.op)).toEqual([]);
    // Theirs to read again (shared again, and watched): a row again.
    kept.set("secret", secret);
    event({
      type: "thread.viewer",
      threadId: "secret",
      viewer: viewerOf({ role: "watcher" }),
    });
    await expect.poll(ids).toEqual(["mine", "secret"]);
    release();
  });
});

describe("a command", () => {
  it("shows what it will change at once, and the row read after it once answered", async () => {
    const { rows, kept, answers } = gateway([summaryOf({ id: "a" })]);
    await rows.listed();
    let answer: () => void = () => {};
    answers.set(
      "threads.pin",
      () =>
        new Promise<unknown>(
          (resolve) => (answer = () => resolve({ ok: true })),
        ),
    );
    const acted = rows.act("a", "threads.pin", { pinned: true }, (row) => ({
      ...row,
      viewer: { ...row.viewer!, pinnedAt: 7 },
    }));
    expect(rows.state().rows.get("a")?.viewer?.pinnedAt).toBe(7);
    kept.set("a", summaryOf({ id: "a", viewer: viewerOf({ pinnedAt: 8 }) }));
    await settle();
    answer();
    await acted;
    expect(rows.state().rows.get("a")?.viewer?.pinnedAt).toBe(8);
  });

  it("takes back what it showed when it is refused", async () => {
    const { rows, answers } = gateway([summaryOf({ id: "a" })]);
    await rows.listed();
    answers.set("threads.settle", () => Promise.reject(new Refused(403)));
    const acted = rows.act("a", "threads.settle", { settled: true }, (row) => ({
      ...row,
      settledAt: 1,
    }));
    expect(rows.state().rows.get("a")?.settledAt).toBe(1);
    await expect(acted).rejects.toThrow("refused 403");
    expect(rows.state().rows.get("a")?.settledAt).toBeNull();
  });

  it("on one thread waits for the one before it", async () => {
    const { rows, calls, answers } = gateway([summaryOf({ id: "a" })]);
    await rows.listed();
    let first: () => void = () => {};
    answers.set(
      "threads.pin",
      () =>
        new Promise<unknown>(
          (resolve) => (first = () => resolve({ ok: true })),
        ),
    );
    const pinned = rows.act("a", "threads.pin", { pinned: true });
    const reordered = rows.act("a", "threads.reorder", {
      shelf: "pinned",
      orderKey: "b",
    });
    await settle();
    expect(calls.map((call) => call.op)).not.toContain("threads.reorder");
    first();
    await Promise.all([pinned, reordered]);
    expect(
      calls
        .map((call) => call.op)
        .filter(
          (op) =>
            op.startsWith("threads.") &&
            op !== "threads.list" &&
            op !== "threads.get",
        ),
    ).toEqual(["threads.pin", "threads.reorder"]);
  });

  it("to delete a thread that is not there has done what it was asked", async () => {
    const { rows, answers, ids } = gateway([summaryOf({ id: "a" })]);
    await rows.listed();
    answers.set("threads.delete", () => Promise.reject(new Refused(404)));
    await rows.act("a", "threads.delete", {});
    expect(ids()).toEqual([]);
  });
});

describe("rows kept between visits", () => {
  const storage = () => {
    let kept: readonly ThreadSummary[] | undefined;
    return {
      read: () => kept,
      write: (rows: readonly ThreadSummary[]) => void (kept = rows),
    };
  };

  it("are shown as kept until the list is read, and a page that cannot reach the server keeps them", async () => {
    const store = storage();
    const first = gateway([summaryOf({ id: "a" })], { storage: store });
    await first.rows.listed();
    first.rows.flush();
    expect(store.read()?.map((row) => row.id)).toEqual(["a"]);
    first.rows.close();

    let unreachable = 0;
    const second = gateway([], {
      storage: store,
      unreachable: () => unreachable++,
    });
    second.offline(true);
    expect(second.rows.state()).toMatchObject({ status: "cached" });
    expect(second.ids()).toEqual(["a"]);
    await second.rows.listed();
    expect(unreachable).toBe(1);
    expect(second.ids()).toEqual(["a"]);
    expect(second.rows.state().status).toBe("cached");
    second.rows.close();
  });
});
