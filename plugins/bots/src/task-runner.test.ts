import Database from "better-sqlite3";
import { expect, onTestFinished, test, vi } from "vitest";
import { migrations } from "./store.js";
import { taskStore } from "./task-store.js";
import { taskRunner } from "./task-runner.js";
import type { RunProgram } from "./program.js";

function setup() {
  const db = new Database(":memory:");
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  onTestFinished(() => {
    vi.restoreAllMocks();
    db.close();
  });
  const advance = (ms = 300000) => {
    now += ms;
  };
  for (const sql of migrations) db.exec(sql);
  const tasks = taskStore(db);
  const input = {
    action: "create",
    title: "CI",
    description: "Only new failures",
    everyMinutes: 5,
    code: 'const status=await tools.status({}); if(status!==load("last")){store("last",status);if(status!=="green") return wake(status)}',
  } as const;
  const item = tasks.change("t", "owner", input);
  const read = () => tasks.get("t", "owner", item.id);
  const bot = { archivedAt: null, status: "idle", queuedMessageCount: 0 };
  const send = vi.fn(async () => {});
  const events = vi.fn<
    Parameters<typeof taskRunner>[0]["threads"]["events"]["list"]
  >(async () => []);
  const mayWrite = vi.fn(async (_thread: string, _person: string) => true);
  let status = "green";
  const execute = vi.fn<RunProgram>(async (_, program) => ({
    store: { last: status },
    value: {
      complete: false,
      ...(status !== "green" && status !== program.store.last
        ? { message: status }
        : {}),
    },
  }));
  const mount = () =>
    taskRunner({
      tasks: taskStore(db),
      execute,
      threads: { send, events: { list: events } },
      actAs: async (_, fn) => fn(),
      mayWrite,
      target: async () => ({ ownerId: "owner", thread: bot }),
      signal: new AbortController().signal,
      warn: vi.fn(),
      refresh: vi.fn(),
    });
  return {
    tasks,
    read,
    mount,
    advance,
    send,
    events,
    bot,
    execute,
    mayWrite,
    fail: () => {
      status = "build 42 failed";
    },
  };
}

test("100 unchanged checks need no turn, one new failure needs one and ten duplicates need none", async () => {
  const { tasks, read, mount, advance, send, bot, fail, execute } = setup();
  let runner = mount();
  bot.status = "active";
  await runner.sweep(true);
  expect(execute).not.toHaveBeenCalled();
  bot.status = "idle";
  for (let i = 0; i < 100; i++) {
    await runner.sweep(true);
    advance();
  }
  expect(send).not.toHaveBeenCalled();
  expect(read().history).toHaveLength(20);
  fail();
  await Promise.all([runner.sweep(true), runner.sweep(true)]);
  const id = read().run!.id;
  expect(read().state).toEqual({ last: "build 42 failed" });
  expect(send).toHaveBeenCalledWith(
    "t",
    [
      expect.objectContaining({
        visibility: "agent-only",
        text: expect.stringContaining("build 42 failed"),
      }),
    ],
    { mode: "queue-if-active" },
  );
  tasks.settle("t", "owner", id, { failed: false, text: "Wake finished" });
  runner = mount();
  for (let i = 0; i < 10; i++) {
    advance();
    await runner.sweep(true);
  }
  expect(execute).toHaveBeenCalledTimes(111);
  expect(send).toHaveBeenCalledTimes(1);
  expect(read().status).toBe("active");
});

test("prepared wakes survive restart; an uncertain submission is never sent twice", async () => {
  const { tasks, read, mount, advance, send, execute } = setup();
  const id = tasks.claim("t", "owner", 4)!.run!.id;
  tasks.commitProgram(
    "t",
    "owner",
    id,
    { seen: true },
    { message: "new", complete: true },
  );
  send.mockRejectedValueOnce(new Error("disconnected"));
  await mount().sweep(true);
  await mount().sweep(true);
  advance();
  await mount().sweep(true);
  expect(read()).toMatchObject({ status: "blocked", state: { seen: true } });
  expect(send).toHaveBeenCalledTimes(1);
  expect(execute).not.toHaveBeenCalled();
});

test("a program cut off by a restart waits, then runs again", async () => {
  const { tasks, read, mount, execute, advance } = setup();
  tasks.claim("t", "owner", 0);
  const runner = mount();
  await runner.sweep(true);
  await runner.sweep(true);
  expect(read().status).toBe("active");
  expect(execute).not.toHaveBeenCalled();
  advance();
  await runner.sweep(true);
  expect(execute).toHaveBeenCalledTimes(1);
});

test("overlapping sweeps start a task once, and at most four programs run at a time", async () => {
  const { tasks, read, mount, execute, mayWrite } = setup();
  const { id, revision, title, description, code } = read();
  tasks.change(
    "t",
    "owner",
    { id, revision, action: "run" },
    Date.now(),
    "ann",
  );
  let allow = (_: boolean) => {};
  mayWrite.mockReturnValueOnce(new Promise((resolve) => (allow = resolve)));
  let finish = () => {};
  const finished = new Promise<void>((resolve) => (finish = resolve));
  execute.mockImplementation(async () => {
    await finished;
    return { store: {}, value: { complete: false } };
  });
  const runner = mount();
  const first = runner.sweep(true);
  await vi.waitFor(() => expect(mayWrite).toHaveBeenCalled());
  await runner.sweep(true);
  expect(read()).toMatchObject({ run: { phase: "executing" } });
  allow(true);
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
  for (const thread of ["a", "b", "c", "d"])
    tasks.change(thread, "owner", {
      action: "create",
      title,
      description,
      code,
    });
  const second = runner.sweep(true);
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(4));
  await runner.sweep(true);
  expect(execute).toHaveBeenCalledTimes(4);
  finish();
  await Promise.all([first, second]);
  await runner.sweep(true);
  expect(execute).toHaveBeenCalledTimes(5);
});

test("tasks keep running after a turn in the thread failed", async () => {
  const { mount, bot, execute } = setup();
  bot.status = "error";
  bot.queuedMessageCount = 1;
  await mount().sweep(true);
  expect(execute).not.toHaveBeenCalled();
  bot.queuedMessageCount = 0;
  await mount().sweep(true);
  expect(execute).toHaveBeenCalledTimes(1);
});

test.each(["failed", "interrupted"] as const)(
  "a wake whose turn %s is sent again only if nobody stopped it",
  async (status) => {
    const { read, mount, advance, send, events, bot, fail, execute } = setup();
    fail();
    const runner = mount();
    await runner.sweep(true);
    expect(send).toHaveBeenCalledTimes(1);
    const text = "Bot task run: " + read().run!.id + "\n";
    const scope = { kind: "turn", turnId: "turn" };
    events.mockResolvedValueOnce([
      {
        seq: 1,
        type: "client/turn/requested",
        scope: { kind: "thread" },
        data: {
          requestId: "r",
          originPluginId: "bb--bots",
          input: [{ type: "text", visibility: "agent-only", text }],
        },
      },
      {
        seq: 2,
        type: "turn/input/accepted",
        scope,
        data: { clientRequestId: "r" },
      },
      { seq: 3, type: "turn/completed", scope, data: { status } },
    ] as never);
    bot.status = "error";
    await runner.sweep(false, "t");
    expect(read().status).toBe(status === "failed" ? "active" : "blocked");
    advance();
    await runner.sweep(true);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(status === "failed" ? 2 : 1);
    if (status === "failed")
      expect(send).toHaveBeenLastCalledWith(
        "t",
        [
          expect.objectContaining({
            text: expect.stringContaining("build 42 failed"),
          }),
        ],
        expect.anything(),
      );
  },
);

test("a task stops once whoever set it up can no longer write, until someone else resumes it", async () => {
  const { tasks, read, mount, execute, mayWrite, send } = setup();
  const change = (action: "run" | "resume", by: string) => {
    const { id, revision } = read();
    tasks.change("t", "owner", { id, revision, action }, Date.now(), by);
  };
  change("run", "guest");
  mayWrite.mockImplementation(async (_, person) => person !== "guest");
  await mount().sweep(true);
  expect(mayWrite).toHaveBeenCalledWith("t", "guest");
  expect(execute).not.toHaveBeenCalled();
  expect(read()).toMatchObject({ status: "blocked", run: null });
  expect(read().history[0].text).toContain("can no longer write");
  change("resume", "ann");
  const { id } = tasks.claim("t", "owner", 0)!.run!;
  tasks.commitProgram(
    "t",
    "owner",
    id,
    {},
    { message: "new", complete: false },
  );
  mayWrite.mockResolvedValue(false);
  await mount().sweep(true);
  expect(send).not.toHaveBeenCalled();
  expect(read().status).toBe("blocked");
});

test("a thrown program discards state, backs off, and needs someone after a day of failures", async () => {
  const { tasks, read, mount, execute, send, advance } = setup();
  const runner = mount();
  execute.mockRejectedValue(new Error("Denied"));
  const minutes = [];
  for (let i = 0; i < 6; i++) {
    await runner.sweep(true);
    expect(read()).toMatchObject({ state: {}, status: "active" });
    expect(read().history[0].text).toContain("Denied");
    minutes.push((read().retryAt! - Date.now()) / 60000);
    advance(read().retryAt! - Date.now());
  }
  expect(minutes).toEqual([5, 10, 20, 40, 60, 60]);
  while (read().status === "active") {
    await runner.sweep(true);
    advance(3600000);
  }
  expect(execute.mock.calls.length).toBeLessThan(30);
  const { id, revision } = read();
  tasks.change("t", "owner", { id, revision, action: "resume" });
  execute.mockResolvedValueOnce({ store: {}, value: { complete: true } });
  await runner.sweep(true);
  expect(read().status).toBe("completed");
  expect(send).not.toHaveBeenCalled();
});

test("cancelling an executing program signals the worker and invalidates late output", async () => {
  const { tasks, read, mount, execute, send } = setup();
  const runner = mount();
  execute.mockImplementationOnce(async (_, program) => {
    const { id, revision } = read();
    tasks.change("t", "owner", { id, revision, action: "cancel" });
    runner.cancel("t", id);
    expect(program.signal.aborted).toBe(true);
    return {
      store: { dirty: true },
      value: { message: "late", complete: false },
    };
  });
  await runner.sweep(true);
  expect(read()).toMatchObject({ state: {}, run: null, status: "cancelled" });
  expect(send).not.toHaveBeenCalled();
});
