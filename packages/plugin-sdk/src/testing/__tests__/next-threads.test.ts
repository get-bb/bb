import { expect, it } from "vitest";
import {
  definePlugin,
  testFactory,
  threads,
  type Threads,
} from "../../next.js";
import {
  createFakePluginHost,
  makeQueueEntry,
  makeThreadResponse,
} from "../index.js";

async function mount(id: string) {
  const host = createFakePluginHost({ pluginId: id });
  let bound: Threads | undefined;
  const entry = definePlugin({
    inject: { work: threads },
    apply(ctx) {
      expect(ctx).not.toHaveProperty("legacy");
      expect(ctx).not.toHaveProperty("threads");
      bound = ctx.work;
    },
  });
  expect(entry.inject).toEqual({ work: "@bb/threads" });
  await testFactory(entry)(host.bb);
  if (!bound) throw new Error("missing injected service");
  return { api: bound, harness: host.harness };
}

it("uses the consumer's own SDK and projects only the selected row's identity", async () => {
  const first = await mount("one");
  const second = await mount("two");
  const row = makeQueueEntry({ id: "pending", threadId: "thread" });
  const sdk = first.harness.sdk;
  sdk.stub("threads.queue.list", async () => [row]);
  sdk.stub("threads.queuedMessages.send", async () => ({
    ok: true,
    delivery: "sent",
  }));
  sdk.stub("threads.queuedMessages.delete", async () => ({ ok: true }));
  const { list, send, cancel } = first.api.queue;
  const [pending] = await list({ threadId: "thread" });
  if (!pending) throw new Error("missing row");
  await expect(send(pending)).resolves.toEqual({ ok: true, delivery: "sent" });
  await send(pending, "steer");
  await cancel(pending);
  const target = { threadId: "thread", queuedMessageId: "pending" };
  expect(sdk.callsTo("threads.queuedMessages.send")).toEqual([
    [{ ...target, mode: "auto" }],
    [{ ...target, mode: "steer" }],
  ]);
  expect(sdk.callsTo("threads.queuedMessages.delete")).toEqual([[target]]);
  expect(second.harness.sdk.calls).toEqual([]);
  await first.harness.dispose();
  await second.harness.dispose();
});

it("propagates retry failures once, and never calls a retired service", async () => {
  const { api, harness } = await mount("plugin");
  const error = new Error("turn moved on");
  harness.sdk.stub("threads.retry", async () => {
    throw error;
  });
  await expect(
    api.retry("thread", {
      turnRequestId: "failed",
      sendAt: 123,
      reason: "reset",
    }),
  ).rejects.toBe(error);
  expect(harness.sdk.callsTo("threads.retry")).toEqual([
    [
      {
        threadId: "thread",
        turnRequestId: "failed",
        sendAt: 123,
        reason: "reset",
      },
    ],
  ]);
  await harness.dispose();
  const row = { threadId: "thread", id: "q" };
  for (const action of [
    api.retry("thread"),
    api.queue.list(),
    api.queue.send(row),
    api.queue.cancel(row),
  ]) {
    await expect(action).rejects.toMatchObject({ name: "AbortError" });
  }
  expect(harness.sdk.calls).toHaveLength(1);
});

it("cancels queue reads with either signal and skips pre-cancelled requests", async () => {
  const { api, harness } = await mount("plugin");
  const signals: AbortSignal[] = [];
  harness.sdk.stub(
    "threads.queue.list",
    async ({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    },
  );
  const controller = new AbortController();
  const pending = api.queue.list({ signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    api.queue.list({ signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  const next = expect(api.queue.list()).rejects.toMatchObject({
    name: "AbortError",
  });
  await harness.dispose();
  await next;
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
});

it("keeps creation snapshots separate and dispatches text and structured input once", async () => {
  const { api, harness } = await mount("dispatch");
  const { sdk } = harness;

  expect(api).not.toHaveProperty("byId");
  await expect(api.get(" ")).rejects.toThrow(/resource id/u);
  expect(sdk.calls).toEqual([]);
  const initial = makeThreadResponse({ id: "created" });
  sdk.stub("threads.spawn", async () => initial);
  sdk.stub("threads.fork", async () => makeThreadResponse({ id: "child" }));
  sdk.stub("threads.get", async () => ({ ...initial, title: "Current" }));
  sdk.stub("threads.send", async () => ({
    delivery: "queued",
    queuedMessageId: "q",
  }));
  sdk.stub("threads.output", async () => ({ output: "done" }));
  const created = await api.spawn({
    projectId: "project",
    environment: { type: "project-default" },
    prompt: "start",
  });
  const child = await api.fork("source", { title: "fork" });
  expect(Object.keys(created).sort()).toEqual(["id", "initial"]);
  expect([created.id, child.id]).toEqual(["created", "child"]);
  expect(sdk.calls).toHaveLength(2);
  expect(sdk.callsTo("threads.spawn")[0]?.[0]).toMatchObject({
    originPluginId: "dispatch",
    origin: "plugin",
  });
  expect(sdk.callsTo("threads.fork")[0]?.[0]).toMatchObject({
    sourceThreadId: "source",
    originPluginId: "dispatch",
    title: "fork",
  });
  const { get, send } = api;
  expect(await get(created.id, { include: "environment" })).toMatchObject({
    title: "Current",
  });
  expect(created.initial).toBe(initial);
  expect(sdk.callsTo("threads.get")[0]?.[0]).toMatchObject({
    threadId: "created",
    include: "environment",
  });
  expect(await send(created.id, "hello")).toMatchObject({ delivery: "queued" });
  const parts = [{ type: "text" as const, text: "follow up", mentions: [] }];
  await api.send(child.id, parts, { mode: "steer-if-active" });
  expect(sdk.callsTo("threads.send")).toEqual([
    [
      {
        threadId: "created",
        input: [{ type: "text", text: "hello", mentions: [] }],
        mode: "auto",
      },
    ],
    [{ threadId: "child", input: parts, mode: "steer-if-active" }],
  ]);
  expect(await api.output(child.id)).toBe("done");
  await harness.dispose();
  await expect(send(created.id, "late")).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(sdk.callsTo("threads.send")).toHaveLength(2);
});

it("returns a thread that the server created while the plugin unloads", async () => {
  const { api, harness } = await mount("unloading");
  let unload: () => void = () => undefined;
  const unloaded = new Promise<void>((resolve) => {
    unload = resolve;
  });
  harness.sdk.stub("threads.spawn", async () => {
    await unloaded;
    return makeThreadResponse({ id: "spawned" });
  });
  harness.sdk.stub("threads.fork", async () => {
    await unloaded;
    return makeThreadResponse({ id: "forked" });
  });
  const spawned = api.spawn({
    projectId: "project",
    environment: { type: "project-default" },
    prompt: "start",
  });
  const forked = api.fork("source");
  await harness.dispose();
  unload();

  expect([(await spawned).id, (await forked).id]).toEqual([
    "spawned",
    "forked",
  ]);
  await expect(api.send("spawned", "late")).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("binds row, interaction and metadata commands to the thread, preserving optimistic checks", async () => {
  const { api, harness } = await mount("owner");
  const { sdk } = harness;

  for (const name of [
    "queuedMessages.list",
    "queuedMessages.create",
    "queuedMessages.send",
    "queuedMessages.update",
    "queuedMessages.delete",
    "interactions.respond",
    "updatePluginMetadata",
    "experimental_listAncestors",
    "retry",
  ]) {
    sdk.stub("threads." + name, async () => ({ ok: true }));
  }
  const stale = {
    threadId: "wrong",
    queuedMessageId: "wrong",
    expectedUpdatedAt: 5,
    sendAt: null,
  };
  await api.queue.list("bound");
  await api.queue.add("bound", "later");
  await api.queue.update("bound", "r", stale);
  await api.queue.send("bound", "r", "steer");
  await api.queue.cancel("bound", "r");
  await api.interactions.respond("bound", "ask", { answer: true });
  await api.metadata.update("bound", { set: { level: "all" } });
  await api.relationships.ancestors("bound");
  await api.retry("bound", { turnRequestId: "failed" });
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { threadId: "bound" },
    {
      threadId: "bound",
      input: [{ type: "text", text: "later", mentions: [] }],
    },
    { ...stale, threadId: "bound", queuedMessageId: "r" },
    { threadId: "bound", queuedMessageId: "r", mode: "steer" },
    { threadId: "bound", queuedMessageId: "r" },
    { threadId: "bound", interactionId: "ask", value: { answer: true } },
    { threadId: "bound", pluginId: "owner", set: { level: "all" } },
    { threadIds: ["bound"] },
    { threadId: "bound", turnRequestId: "failed" },
  ]);
  await harness.dispose();
});

it("replays events, tolerates a wakeup during a read and releases subscriptions on return", async () => {
  const { api, harness } = await mount("watch");
  const { sdk } = harness;
  const stream = api.events.follow("a", { afterSeq: 2 });
  const iterator = stream[Symbol.asyncIterator]();
  const handlers = () =>
    harness.registrations.threadEventHandlers["experimental_thread.events"];
  expect(handlers()).toBe(0);
  const cursors: number[] = [];
  sdk.stub(
    "threads.events.list",
    async ({ afterSeq, order }: { afterSeq: number; order: string }) => {
      expect(order).toBe("asc");
      cursors.push(afterSeq);
      if (cursors.length === 1) return [{ seq: 3 }, { seq: 4 }];
      if (cursors.length === 2) {
        await harness.emitThreadEvent("experimental_thread.events", {
          thread: makeThreadResponse({ id: "a" }),
          sequence: 5,
        });
        return [];
      }
      if (cursors.length === 3) return [{ seq: 5 }];
      return [];
    },
  );
  for (const seq of [3, 4, 5]) {
    expect(await iterator.next()).toMatchObject({
      done: false,
      value: { seq },
    });
    expect(handlers()).toBe(0);
  }
  const pending = iterator.next();
  await harness.emitThreadEvent("experimental_thread.events", {
    thread: makeThreadResponse({ id: "b" }),
    sequence: 42,
  });
  expect(cursors).toEqual([2, 4, 4, 5]);
  expect(handlers()).toBe(1);
  await iterator.return?.();
  await expect(pending).resolves.toMatchObject({ done: true });
  expect(handlers()).toBe(0);
  await harness.dispose();
});

it("stops pending followers on caller cancellation and unload without polling", async () => {
  const { api, harness } = await mount("watch");
  harness.sdk.stub("threads.events.list", async () => []);

  const controller = new AbortController();
  const next = (signal?: AbortSignal) =>
    api.events
      .follow("t", signal ? { signal } : {})
      [Symbol.asyncIterator]()
      .next();
  const first = expect(next(controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  controller.abort();
  await first;
  const last = expect(next()).rejects.toMatchObject({ name: "AbortError" });
  await harness.dispose();
  await last;
  expect(harness.sdk.calls).toHaveLength(2);
  expect(
    harness.registrations.threadEventHandlers["experimental_thread.events"],
  ).toBe(0);
});

it("does not lose the thread scope for state, timeline, storage or environment reads", async () => {
  const { api, harness } = await mount("reader");
  const { sdk } = harness;

  for (const name of [
    "wait",
    "events.wait",
    "timeline",
    "message",
    "storageFiles",
    "experimental_environments.attach",
    "experimental_backgroundTasks.stop",
    "experimental_listDescendants",
    "experimental_export",
    "archive",
    "getPluginMetadata",
  ]) {
    sdk.stub("threads." + name, async () => null);
  }
  await api.wait("t", { status: "idle", timeoutMs: 300 });
  await api.events.wait("t", "client/turn/requested", {
    afterSeq: 10,
    waitMs: 20,
  });
  await api.timeline.list("t", { afterTag: "tag" });
  await api.messages.get("t", 1, { before: 2 });
  await api.storage.files("t", { limit: 10 });
  await api.environments.attach("t", "env");
  await api.tasks.stop("t", "task");
  await api.relationships.descendants("t", { includeArchived: true });
  await api.export("t");
  await api.archive("t");
  await api.metadata.get("t");
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { threadId: "t", status: "idle", timeoutMs: 300 },
    { threadId: "t", type: "client/turn/requested", afterSeq: 10, waitMs: 20 },
    { threadId: "t", afterTag: "tag" },
    { threadId: "t", seq: 1, before: 2 },
    { threadId: "t", limit: 10 },
    { threadId: "t", environmentId: "env" },
    { threadId: "t", itemId: "task" },
    { threadIds: ["t"], includeArchived: true },
    { threadId: "t" },
    { threadId: "t" },
    { threadId: "t", pluginId: "reader" },
  ]);
  const controller = new AbortController();
  controller.abort();
  await expect(
    api.wait("t", { status: "idle", signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(sdk.calls).toHaveLength(11);
  await harness.dispose();
});
