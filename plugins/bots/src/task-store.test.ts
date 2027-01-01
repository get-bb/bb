import Database from "better-sqlite3";
import { expect, onTestFinished, test } from "vitest";
import { migrations } from "./store.js";
import { taskStore } from "./task-store.js";
import { publicTask, type Task } from "./tasks.js";
import { matchesRun } from "./task-runner.js";

const start = 1000000;
const spec = {
  title: "Printer",
  description: "Check the proof",
  code: 'return wake("Check");',
  everyMinutes: 5,
};
const key = ({ id, revision }: Task) => ({ id, revision });
const checked = { complete: false, message: "proof" } as const;
const ok = { failed: false, text: "Still waiting" };
function setup() {
  const db = new Database(":memory:");
  onTestFinished(() => {
    db.close();
  });
  for (const migration of migrations) db.exec(migration);
  const store = taskStore(db);
  const item = store.change("t", "owner", { action: "create", ...spec }, start);
  return { db, store, item, read: () => store.list("t", "owner")[0] };
}

test("each task has its own revision, cadence and history, scoped to owner and thread", () => {
  const { store, item, db } = setup();
  const second = store.change(
    "t",
    "owner",
    { action: "create", ...spec, title: "Brief" },
    start + 1,
  );
  const pause = { action: "pause", ...key(item) } as const;
  expect(() => store.change("t", "other", pause)).toThrow();
  expect(() => store.change("other", "owner", pause)).toThrow();
  expect(store.list("t", "other")).toEqual([]);
  expect(store.list("other", "owner")).toEqual([]);
  store.change("t", "owner", pause, start + 2);
  expect(() => store.change("t", "owner", pause)).toThrow("changed");
  const reloaded = taskStore(db);
  expect(reloaded.list("t", "owner")).toMatchObject([
    { id: second.id, status: "active" },
    { id: item.id, status: "paused" },
  ]);
  const run = reloaded.claim("t", "owner", 22, start + 3)!;
  expect(run.id).toBe(second.id);
  expect(publicTask(run).run).toEqual({ startedAt: start + 3 });
  expect(reloaded.claim("t", "owner", 22, start + 4)).toBeNull();
  const id = run.run!.id;
  expect(reloaded.commitProgram("t", "owner", "wrong", {}, checked)).toBe(
    false,
  );
  expect(reloaded.commitProgram("t", "owner", id, { count: 1 }, checked)).toBe(
    true,
  );
  expect(reloaded.commitProgram("t", "owner", id, { count: 2 }, checked)).toBe(
    false,
  );
  const restarted = taskStore(db);
  const activeRun = restarted.current("t", "owner")!;
  expect(activeRun.state).toEqual({ count: 1 });
  expect(activeRun.run?.wake).toEqual(checked);
  const visible = publicTask(activeRun);
  expect(visible).not.toHaveProperty("state");
  expect(visible).not.toHaveProperty("code");
  expect(visible.run).toEqual({ startedAt: start + 3 });
  expect(activeRun.code).toBe(spec.code);
  expect(restarted.sending("t", "owner", id)).toBeTruthy();
  expect(store.sending("t", "owner", id)).toBeNull();
  expect(store.settle("t", "owner", run.run!.id, ok, start + 920000)).toBe(
    true,
  );
  expect(store.settle("t", "owner", run.run!.id, ok)).toBe(false);
  const [active, paused] = store.list("t", "owner");
  expect(active.nextAt).toBe(start + 1 + 4 * 300000);
  expect(active.history[0]).toMatchObject({
    text: "Still waiting",
    result: true,
  });
  expect(paused.state).toEqual({});
  expect(paused.history[0].text).toBe("Paused");
  expect(store.pending(start + 930000)).toEqual([]);
});

test("pause and cancellation during a check never restart it; archive invalidates claims", () => {
  const { store, read } = setup();
  const first = store.claim("t", "owner", 0, start)!;
  store.change("t", "owner", { action: "pause", ...key(first) });
  expect(
    store.commitProgram("t", "owner", first.run!.id, { dirty: 1 }, checked),
  ).toBe(false);
  store.settle("t", "owner", first.run!.id, ok, start + 1);
  expect(read().status).toBe("paused");
  const again = store.change("t", "owner", {
    action: "resume",
    ...key(read()),
  });
  store.change("t", "owner", { action: "run", ...key(again) }, start + 2);
  const next = store.claim("t", "owner", 10, start + 3)!;
  store.change("t", "owner", { action: "cancel", ...key(next) });
  expect(store.commitProgram("t", "owner", next.run!.id, {}, checked)).toBe(
    false,
  );
  store.settle("t", "owner", next.run!.id, ok);
  expect(read().status).toBe("cancelled");
  store.change("t", "owner", { action: "create", ...spec }, start);
  const claimed = store.claim("t", "owner", 5, start)!;
  store.archive("t");
  expect(store.settle("t", "owner", claimed.run!.id, ok)).toBe(false);
  expect(read()).toMatchObject({ status: "paused", run: null });
  expect(store.pending()).toEqual([]);
  store.remove("t");
  expect(store.list("t", "owner")).toEqual([]);
});

test("a daily task retries soon after a failure and keeps its time of day", () => {
  const { store, item, read } = setup();
  const day = 24 * 60 * 60000;
  store.change(
    "t",
    "owner",
    { action: "edit", ...key(item), ...spec, everyMinutes: 1440, at: start },
    start,
  );
  const first = store.claim("t", "owner", 0, start)!;
  store.settle(
    "t",
    "owner",
    first.run!.id,
    { failed: true, retry: true, text: "Program stopped: offline" },
    start + 1,
  );
  const retryAt = start + 1 + 5 * 60000;
  expect(read()).toMatchObject({ nextAt: start + day, retryAt });
  expect(publicTask(read())).toMatchObject({ nextAt: retryAt });
  expect(publicTask(read()).history[0].text).toBe(
    "Check failed. It will try again.",
  );
  expect(store.claim("t", "owner", 0, retryAt - 1)).toBeNull();
  const second = store.claim("t", "owner", 0, retryAt)!;
  store.settle("t", "owner", second.run!.id, ok, retryAt + 1);
  expect(read().nextAt).toBe(start + day);
  expect(read()).not.toHaveProperty("retryAt");
  expect(read()).not.toHaveProperty("failing");
});

test("a check that must not repeat blocks until explicitly resumed, and editing can make it one-off", () => {
  const { store, read } = setup();
  const first = store.claim("t", "owner", 0, start)!;
  expect(() =>
    store.commitProgram(
      "t",
      "owner",
      first.run!.id,
      { oversize: "界".repeat(30000) },
      checked,
    ),
  ).toThrow();
  expect(read().state).toEqual({});
  store.settle("t", "owner", first.run!.id, { failed: true, text: "Error" });
  expect(read().status).toBe("blocked");
  expect(store.pending()).toEqual([]);
  store.change("t", "owner", { action: "resume", ...key(read()) });
  const second = store.claim("t", "owner", 3, start)!;
  store.commitProgram("t", "owner", second.run!.id, { sent: true }, checked);
  store.sending("t", "owner", second.run!.id);
  store.settle("t", "owner", second.run!.id, { failed: true, text: "Stopped" });
  expect(read().history[0].text).toBe("Stopped");
  const edited = store.change(
    "t",
    "owner",
    {
      action: "edit",
      ...key(read()),
      title: "Proof",
      description: "Check once",
      code: "return 1;",
    },
    start,
  );
  expect(edited.everyMinutes).toBeUndefined();
  expect(edited.status).toBe("blocked");
  store.change("t", "owner", { action: "resume", ...key(edited) });
  const last = store.claim("t", "owner", 5, start)!;
  expect(last.state).toEqual({});
  store.commitProgram("t", "owner", last.run!.id, {}, { complete: false });
  expect(read().status).toBe("completed");
  expect(store.pending()).toEqual([]);
});

test("a chat message cannot masquerade as a scheduled run", () => {
  const part = {
    type: "text",
    text: "Bot task run: abc\ncheck",
    visibility: "agent-only",
  };
  expect(matchesRun({ input: [part] }, "abc")).toBe(false);
  expect(matchesRun({ originPluginId: "bb--bots", input: [part] }, "ab")).toBe(
    false,
  );
  expect(matchesRun({ originPluginId: "bb--bots", input: [part] }, "abc")).toBe(
    true,
  );
});

test("Activity keeps source and raw failures private in past and recent results", () => {
  const { store, read } = setup();
  const run = store.claim("t", "owner", 0, start)!;
  store.settle(
    "t",
    "owner",
    run.run!.id,
    { failed: true, text: "Program stopped: " + spec.code },
    start + 1,
  );
  const { id, revision } = read();
  store.change("t", "owner", { action: "resume", id, revision }, start + 2);
  const visible = publicTask(read());
  expect(visible.history[1].text).toContain("Check failed");
  expect(JSON.stringify(visible)).not.toContain("wake");
  expect(read().code).toBe(spec.code);
});
