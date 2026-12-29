import Database from "better-sqlite3";
import { expect, onTestFinished, test, vi } from "vitest";
import { sweep } from "./scheduler.js";
import { createStore, migrations } from "./store.js";

const schedule = { minutes: 1, prompt: "News please" };
function setup() {
  const db = new Database(":memory:");
  onTestFinished(() => {
    db.close();
  });
  for (const sql of migrations) db.exec(sql);
  const store = createStore(db);
  const add = (key: string) => store.update(key, "alice", { schedule }, 0);
  const read = (key: string) => store.read(key, "alice");
  const run = new AbortController();
  const plugin = new AbortController();
  let acting = false;
  const actAs = vi.fn(async (owner: string, fn: () => Promise<void>) => {
    expect(owner).toBe("alice");
    acting = true;
    try {
      await fn();
    } finally {
      acting = false;
    }
  });
  const bot: {
    status: string;
    archivedAt: number | null;
    queuedMessageCount: number;
  } = {
    status: "idle",
    archivedAt: null,
    queuedMessageCount: 0,
  };
  const target = vi.fn(async (_id: string) => ({
    ownerId: "alice",
    thread: bot,
  }));
  const send = vi.fn(
    async (_id: string): Promise<{ delivery: "sent" | "queued" }> => ({
      delivery: "sent",
    }),
  );
  const warn = vi.fn();
  const refresh = vi.fn();
  const check = (time = 60000) =>
    sweep({
      ctx: {
        people: { actAs },
        threads: { send },
        log: { warn },
        signal: plugin.signal,
      },
      store,
      target,
      provided: { refresh },
      signal: run.signal,
      now: () => time,
    });
  return {
    add,
    read,
    store,
    run,
    plugin,
    bot,
    target,
    send,
    refresh,
    check,
    warn,
    acting: () => acting,
  };
}

test("owner-scoped, visible same-thread check-in is claimed before send, including a queue race", async () => {
  const h = setup();
  h.add("bot");
  const observations: boolean[] = [];
  h.target.mockImplementationOnce(async () => {
    observations.push(h.acting());
    return { ownerId: "alice", thread: h.bot };
  });
  h.send.mockImplementationOnce(async (id) => {
    observations.push(h.acting(), h.read(id).nextAt === 180000);
    return { delivery: "queued" };
  });
  await h.check(125000);
  expect(observations).toEqual([true, true, true]);
  expect(h.send).toHaveBeenCalledWith(
    "bot",
    "Scheduled check-in · 1970-01-01T00:01:00.000Z\nNews please",
    { mode: "queue-if-active" },
  );
  expect(h.read("bot").lastResult).toBe("Queued");
  expect(h.refresh).toHaveBeenCalledWith("profile", "bot");
});

test("a full page of busy and queued conversations cannot starve an idle one", async () => {
  const h = setup();
  for (let i = 0; i < 40; i++) h.add("busy" + i);
  h.add("ready");
  h.target.mockImplementation(async (id) => ({
    ownerId: "alice",
    thread:
      id === "ready"
        ? h.bot
        : id.endsWith("0")
          ? { ...h.bot, queuedMessageCount: 1 }
          : { ...h.bot, status: "active" },
  }));
  await h.check();
  expect(h.target).toHaveBeenCalledTimes(41);
  expect(h.send).toHaveBeenCalledTimes(1);
  expect(h.read("ready").lastResult).toBe("Submitted");
  expect(h.read("busy0").nextAt).toBe(60000);
  expect(h.read("busy1").nextAt).toBe(60000);
  expect(h.refresh).toHaveBeenCalledTimes(1);
});

test("overlapping sweeps can dispatch a due occurrence only once", async () => {
  const h = setup();
  h.add("bot");
  await Promise.all([h.check(), h.check()]);
  expect(h.send).toHaveBeenCalledTimes(1);
  expect(h.read("bot").lastResult).toBe("Submitted");
});

test("archive, owner changes, pauses and deletion while resolving a target prevent dispatch", async () => {
  const h = setup();
  for (const key of ["archive", "owner", "pause", "delete", "replace"])
    h.add(key);
  h.target.mockImplementation(async (id) => {
    if (id === "pause") h.store.pause(id);
    if (id === "delete") h.store.remove(id);
    if (id === "replace") {
      h.store.update(id, "alice", { schedule }, 70000);
      throw new Error("stale lookup");
    }
    return {
      ownerId: id === "owner" ? "bob" : "alice",
      thread: { ...h.bot, archivedAt: id === "archive" ? 5 : null },
    };
  });
  await h.check();
  expect(h.send).not.toHaveBeenCalled();
  for (const key of ["archive", "owner", "pause"])
    expect(h.read(key).paused).toBe(true);
  expect(h.store.looks("alice")).not.toHaveProperty("delete");
  expect(h.read("replace").nextAt).toBe(130000);
});

test("a denied lookup and an uncertain send are isolated, bounded and never blindly retried", async () => {
  const h = setup();
  for (const key of ["a", "b", "c"]) h.add(key);
  const error = new Error("sensitive".repeat(10000));
  h.target.mockRejectedValueOnce(error);
  h.send.mockRejectedValueOnce(error);
  await h.check();
  expect(h.read("a").paused).toBe(true);
  expect(h.read("b")).toMatchObject({
    paused: true,
    nextAt: null,
    lastResult: "Check-in could not be confirmed",
  });
  expect(h.read("c").lastResult).toBe("Submitted");
  h.store.pause("c");
  await h.check(200000);
  expect(h.send).toHaveBeenCalledTimes(2);
  expect(h.warn).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(h.warn.mock.calls)).not.toContain("sensitive");
});

test("shutdown during lookup stops before claim and skips remaining work", async () => {
  const h = setup();
  h.add("a");
  h.add("b");
  h.target.mockImplementationOnce(async () => {
    h.run.abort();
    return { ownerId: "alice", thread: h.bot };
  });
  await h.check();
  expect(h.send).not.toHaveBeenCalled();
  expect(h.target).toHaveBeenCalledTimes(1);
  expect(h.read("a").nextAt).toBe(60000);
  expect(h.refresh).not.toHaveBeenCalled();
});

test("unload during send leaves the durable claim alone, even on rejection", async () => {
  const h = setup();
  h.add("bot");
  h.send.mockImplementationOnce(async () => {
    h.plugin.abort();
    throw new Error("shutdown");
  });
  await h.check();
  expect(h.read("bot")).toMatchObject({
    nextAt: 120000,
    lastResult: expect.stringContaining("unknown"),
  });
  expect(h.refresh).not.toHaveBeenCalled();
  expect(h.warn).not.toHaveBeenCalled();
});

test("a failed profile refresh neither pauses a successful send nor skips the next bot", async () => {
  const h = setup();
  h.add("first");
  h.add("second");
  h.refresh.mockImplementationOnce(() => {
    throw new Error("refresh failed");
  });
  await h.check();
  expect(h.read("first")).toMatchObject({
    paused: false,
    lastResult: "Submitted",
  });
  expect(h.read("second").lastResult).toBe("Submitted");
  expect(h.send).toHaveBeenCalledTimes(2);
});

test("archive or deletion during delivery wins over a late send result", async () => {
  const h = setup();
  h.add("archived");
  h.add("deleted");
  h.send.mockImplementation(async (id) => {
    if (id === "archived") h.store.pause(id);
    else h.store.remove(id);
    return { delivery: "sent" };
  });
  await h.check();
  expect(h.read("archived")).toMatchObject({ paused: true, nextAt: null });
  expect(h.store.looks("alice")).not.toHaveProperty("deleted");
  expect(h.refresh).not.toHaveBeenCalled();
});
