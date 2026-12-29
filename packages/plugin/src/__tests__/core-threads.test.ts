import { describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeQueueEntry,
  makeThreadResponse,
  startPlugin,
} from "../bb-only/testing/index.js";
import { Threads, Workspace } from "../index.js";
import { definePlugin } from "../server.js";
import { cancellable, proveCalls, startWith } from "./core-calls.js";

const text = (value: string) => [
  { type: "text" as const, text: value, mentions: [] },
];

describe("threads", () => {
  it("sends every call about one thread with that thread's ID", async () => {
    await proveCalls([Threads], {
      byId({ threads }, id) {
        const threadId = id;
        const of = (more: object = {}) => [{ threadId, ...more }];
        const read = (more: object = {}) => [
          cancellable({ threadId, ...more }),
        ];
        const execution = { reason: "reset", sendAt: 123, turnRequestId: "r" };
        const summary = { turnId: "turn", sourceSeqStart: 1, sourceSeqEnd: 2 };
        const paths = { includeFiles: true, includeDirectories: false };
        const order = { previousThreadId: "a", nextThreadId: null };
        return [
          [
            "threads.get",
            read({ include: "environment" }),
            () => threads.get(id, { include: "environment" }),
          ],
          [
            "threads.update",
            of({ title: "New" }),
            () => threads.update(id, { title: "New" }),
          ],
          [
            "threads.delete",
            of({ childThreadsConfirmed: true }),
            () => threads.delete(id, { childThreadsConfirmed: true }),
          ],
          ["threads.stop", read(), () => threads.stop(id)],
          ["threads.retry", of(execution), () => threads.retry(id, execution)],
          [
            "threads.wait",
            read({ status: "idle", timeoutMs: 300 }),
            () => threads.wait(id, { status: "idle", timeoutMs: 300 }),
          ],
          ["threads.archive", read(), () => threads.archive(id)],
          ["threads.unarchive", read(), () => threads.unarchive(id)],
          ["threads.pin", read(), () => threads.pin(id)],
          ["threads.unpin", read(), () => threads.unpin(id)],
          [
            "threads.reorderPinned",
            of(order),
            () => threads.reorderPinned(id, order),
          ],
          ["threads.markRead", read(), () => threads.markRead(id)],
          ["threads.markUnread", read(), () => threads.markUnread(id)],
          ["threads.compact", read(), () => threads.compact(id)],
          ["threads.clearContext", read(), () => threads.clearContext(id)],
          ["threads.clearGoal", read(), () => threads.clearGoal(id)],
          ["threads.cancelPlan", read(), () => threads.cancelPlan(id)],
          ["threads.context", read(), () => threads.context(id)],
          [
            "threads.experimental_headState",
            read(),
            () => threads.headState(id),
          ],
          [
            "threads.experimental_regenerateTitle",
            read(),
            () => threads.regenerateTitle(id),
          ],
          ["threads.experimental_export", read(), () => threads.export(id)],
          [
            "threads.defaultExecutionOptions",
            read(),
            () => threads.defaultExecutionOptions(id),
          ],
          [
            "threads.promptHistory",
            read({ limit: 5 }),
            () => threads.promptHistory(id, { limit: 5 }),
          ],
          [
            "threads.message",
            read({ seq: 1, before: 2 }),
            () => threads.messages.get(id, 1, { before: 2 }),
          ],
          [
            "threads.editMessage",
            of({ operationId: "op", input: text("fixed") }),
            () => threads.messages.edit(id, "op", "fixed"),
          ],
          [
            "threads.getPluginMetadata",
            read({ pluginId: "reader" }),
            () => threads.metadata.get(id),
          ],
          [
            "threads.updatePluginMetadata",
            read({ pluginId: "reader", set: { level: "all" } }),
            () => threads.metadata.update(id, { set: { level: "all" } }),
          ],
          [
            "threads.events.list",
            read({ order: "asc", limit: 10 }),
            () => threads.events.list(id, { order: "asc", limit: 10 }),
          ],
          [
            "threads.events.wait",
            read({ type: "turn", afterSeq: 10, waitMs: 20 }),
            () => threads.events.wait(id, "turn", { afterSeq: 10, waitMs: 20 }),
          ],
          [
            "threads.events.wait",
            read({ type: "turn", waitMs: 30000 }),
            () => threads.events.wait(id, "turn"),
          ],
          [
            "threads.timeline",
            read({ afterTag: "tag" }),
            () => threads.timeline.list(id, { afterTag: "tag" }),
          ],
          [
            "threads.conversationOutline",
            read(),
            () => threads.timeline.outline(id),
          ],
          [
            "threads.timelineTurnSummaryDetails",
            read(summary),
            () => threads.timeline.turnSummary(id, summary),
          ],
          [
            "threads.storageLocation",
            read(),
            () => threads.storage.location(id),
          ],
          [
            "threads.storageFiles",
            read({ limit: 10 }),
            () => threads.storage.files(id, { limit: 10 }),
          ],
          [
            "threads.storagePaths",
            read(paths),
            () => threads.storage.paths(id, paths),
          ],
          [
            "threads.experimental_backgroundTasks.list",
            read(),
            () => threads.tasks.list(id),
          ],
          [
            "threads.experimental_backgroundTasks.stop",
            of({ itemId: "task" }),
            () => threads.tasks.stop(id, "task"),
          ],
          [
            "threads.experimental_environments.list",
            read(),
            () => threads.environments.list(id),
          ],
          [
            "threads.experimental_environments.attach",
            of({ environmentId: "env" }),
            () => threads.environments.attach(id, "env"),
          ],
          [
            "threads.experimental_environments.detach",
            of({ environmentId: "env" }),
            () => threads.environments.detach(id, "env"),
          ],
          [
            "threads.restoreEnvironment",
            read(),
            () => threads.environments.restore(id),
          ],
          [
            "threads.childSummary",
            read(),
            () => threads.relationships.childSummary(id),
          ],
        ];
      },
    });
  });

  it("sends messages, queued messages and answers with the thread's ID", async () => {
    await proveCalls([Threads], {
      byId({ threads: { queue, interactions, send } }, id) {
        const threadId = id;
        const row = { threadId, queuedMessageId: "row" };
        const ask = { threadId, interactionId: "ask" };
        const patch = { expectedUpdatedAt: 5, sendAt: null };
        const place = {
          previousQueuedMessageId: "a",
          nextQueuedMessageId: null,
        };
        const group = {
          expectedGroupedPrefixQueuedMessageIds: ["a", "b"],
          groupBoundaryQueuedMessageId: "b",
        };
        const resolution = {
          decision: "allow_once",
          grantedPermissions: null,
        } as const;
        return [
          [
            "threads.send",
            [{ threadId, input: text("hello"), mode: "auto" }],
            () => send(id, "hello"),
          ],
          [
            "threads.send",
            [{ threadId, input: text("more"), mode: "steer-if-active" }],
            () => send(id, text("more"), { mode: "steer-if-active" }),
          ],
          [
            "threads.queuedMessages.list",
            [cancellable({ threadId })],
            () => queue.list(id),
          ],
          [
            "threads.queuedMessages.create",
            [{ threadId, input: text("later") }],
            () => queue.add(id, "later"),
          ],
          [
            "threads.queuedMessages.update",
            [{ ...patch, ...row }],
            () => queue.update(id, "row", patch),
          ],
          [
            "threads.queuedMessages.send",
            [{ ...row, mode: "auto" }],
            () => queue.send(id, "row"),
          ],
          [
            "threads.queuedMessages.send",
            [{ ...row, mode: "steer" }],
            () => queue.send(id, "row", "steer"),
          ],
          [
            "threads.queuedMessages.send",
            [{ ...row, mode: "steer" }],
            () => queue.send({ threadId, id: "row" }, "steer"),
          ],
          [
            "threads.queuedMessages.delete",
            [row],
            () => queue.cancel(id, "row"),
          ],
          [
            "threads.queuedMessages.delete",
            [row],
            () => queue.cancel({ threadId, id: "row" }),
          ],
          [
            "threads.queuedMessages.experimental_holdForEdit",
            [row],
            () => queue.holdForEdit(id, "row"),
          ],
          [
            "threads.queuedMessages.experimental_releaseEditHold",
            [row],
            () => queue.releaseEditHold(id, "row"),
          ],
          [
            "threads.queuedMessages.reorder",
            [{ ...place, ...row }],
            () => queue.reorder(id, "row", place),
          ],
          [
            "threads.queuedMessages.setGroupBoundary",
            [{ ...group, threadId }],
            () => queue.setGroupBoundary(id, group),
          ],
          [
            "threads.interactions.list",
            [cancellable({ threadId })],
            () => interactions.list(id),
          ],
          [
            "threads.interactions.get",
            [cancellable(ask)],
            () => interactions.get(id, "ask"),
          ],
          [
            "threads.interactions.respond",
            [{ ...ask, value: { yes: true } }],
            () => interactions.respond(id, "ask", { yes: true }),
          ],
          [
            "threads.interactions.resolve",
            [{ ...ask, resolution }],
            () => interactions.resolve(id, "ask", resolution),
          ],
          [
            "threads.interactions.cancel",
            [ask],
            () => interactions.cancel(id, "ask"),
          ],
        ];
      },
    });
  });

  it("sends calls about many threads as they are", async () => {
    await proveCalls([Threads], {
      others({ threads }) {
        const threadIds = ["a", "b"];
        const list = { limit: 5, projectId: "p" };
        const file = new Uint8Array([1]);
        const cascade = { threadIds, action: "archive" } as const;
        const { relationships } = threads;
        return [
          ["threads.list", [cancellable(list)], () => threads.list(list)],
          ["threads.listRunning", [cancellable()], () => threads.listRunning()],
          [
            "threads.count",
            [cancellable({ status: "idle" })],
            () => threads.count({ status: "idle" }),
          ],
          [
            "threads.search",
            [cancellable({ query: "find", limitPerGroup: 3 })],
            () => threads.search("find", { limitPerGroup: 3 }),
          ],
          [
            "threads.resolveMentions",
            [cancellable({ threadIds })],
            () => threads.resolveMentions({ threadIds }),
          ],
          [
            "threads.experimental_import",
            [cancellable({ file })],
            () => threads.import({ file }),
          ],
          [
            "threads.sidebarPage",
            [cancellable({ cursor: "two" })],
            () => threads.sidebarPage({ cursor: "two" }),
          ],
          [
            "threads.queue.list",
            [cancellable({ threadId: "a" })],
            () => threads.queue.list({ threadId: "a" }),
          ],
          ["threads.queue.list", [cancellable()], () => threads.queue.list()],
          [
            "threads.experimental_listPluginMetadata",
            [cancellable({ pluginId: "reader", threadIds })],
            () => threads.metadata.list({ pluginId: "reader", threadIds }),
          ],
          [
            "threads.experimental_listAncestors",
            [cancellable({ threadIds: ["a"] })],
            () => relationships.ancestors("a"),
          ],
          [
            "threads.experimental_listAncestors",
            [cancellable({ threadIds })],
            () => relationships.ancestors({ threadIds }),
          ],
          [
            "threads.experimental_listDescendants",
            [cancellable({ threadIds: ["a"], includeArchived: true })],
            () => relationships.descendants("a", { includeArchived: true }),
          ],
          [
            "threads.experimental_listDescendants",
            [cancellable({ threadIds })],
            () => relationships.descendants({ threadIds }),
          ],
          [
            "threads.experimental_listCascade",
            [cancellable(cascade)],
            () => relationships.cascade(cascade),
          ],
        ];
      },
    });
  });

  it("gives a new thread's ID next to the answer that created it", async () => {
    const { ctx, sdk } = await startWith([Threads]);
    const { threads } = ctx;
    const initial = makeThreadResponse({ id: "created" });
    sdk.stub("threads.spawn", async () => initial);
    sdk.stub("threads.fork", async () => makeThreadResponse({ id: "child" }));
    sdk.stub("threads.get", async () => ({ ...initial, title: "Current" }));
    sdk.stub("threads.output", async () => ({ output: "done" }));
    const created = await threads.spawn({
      projectId: "project",
      environment: { type: "project-default" },
      prompt: "start",
    });
    expect(created).toEqual({ id: "created", initial });
    expect(created.initial).toBe(initial);
    expect((await threads.fork("source", { title: "Fork" })).id).toBe("child");
    expect(await threads.get(created.id)).toMatchObject({ title: "Current" });
    expect(created.initial.title).toBe(initial.title);
    expect(await threads.output(created.id)).toBe("done");
    expect(sdk.callsTo("threads.spawn")[0]![0]).toMatchObject({
      origin: "plugin",
      originPluginId: "reader",
    });
    expect(sdk.callsTo("threads.fork")).toEqual([
      [
        {
          sourceThreadId: "source",
          title: "Fork",
          origin: "plugin",
          originPluginId: "reader",
        },
      ],
    ]);
  });

  it("gives a stopping plugin the thread that the server already created", async () => {
    const { ctx, sdk, stop } = await startWith([Threads]);
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    for (const [path, id] of [
      ["threads.spawn", "spawned"],
      ["threads.fork", "forked"],
    ] as const)
      sdk.stub(path, async () => {
        await answered;
        return makeThreadResponse({ id });
      });
    const created = Promise.all([
      ctx.threads.spawn({
        projectId: "project",
        environment: { type: "project-default" },
        prompt: "start",
      }),
      ctx.threads.fork("source"),
    ]);
    await stop();
    answer();

    expect((await created).map(({ id }) => id)).toEqual(["spawned", "forked"]);
    await expect(ctx.threads.send("spawned", "late")).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("keeps the IDs it was given when the options name others", async () => {
    const { ctx, sdk } = await startWith([Threads]);
    sdk.stub("threads.queuedMessages.update", async () => null);
    sdk.stub("threads.queuedMessages.send", async () => null);
    const stale = {
      threadId: "wrong",
      queuedMessageId: "wrong",
      expectedUpdatedAt: 5,
      sendAt: null,
    };
    const row = makeQueueEntry({ id: "row", threadId: "thread" });
    await ctx.threads.queue.update("thread", "row", stale);
    await ctx.threads.queue.send(row);
    expect(sdk.calls.map(({ args }) => args)).toEqual([
      [{ ...stale, threadId: "thread", queuedMessageId: "row" }],
      [{ threadId: "thread", queuedMessageId: "row", mode: "auto" }],
    ]);
    const { cancel, send } = ctx.threads.queue;
    await expect(Reflect.apply(send, null, ["thread"])).rejects.toThrow(
      "queued message id",
    );
    await expect(Reflect.apply(cancel, null, ["thread"])).rejects.toThrow(
      "queued message id",
    );
    expect(sdk.calls).toHaveLength(2);
  });

  it("passes a failure on once, without trying again", async () => {
    const { ctx, sdk } = await startWith([Threads]);
    const failure = new Error("turn moved on");
    sdk.stub("threads.retry", async () => {
      throw failure;
    });
    await expect(ctx.threads.retry("thread")).rejects.toBe(failure);
    expect(sdk.calls).toHaveLength(1);
  });

  it("ends a read when the caller gives up or the plugin stops", async () => {
    const { ctx, sdk, stop } = await startWith([Threads]);
    const { list } = ctx.threads.queue;
    sdk.stub(
      "threads.queue.list",
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        ),
    );
    const caller = new AbortController();
    const first = list({ signal: caller.signal });
    caller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await expect(list({ signal: caller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    const second = expect(list()).rejects.toMatchObject({ name: "AbortError" });
    await stop();
    await second;
    await expect(list()).rejects.toMatchObject({ name: "AbortError" });
    expect(sdk.calls).toHaveLength(2);
  });
});

describe("following a thread's history", () => {
  const appended = "experimental_thread.events";

  it("replays, reads again after news that came during a read, and lets go", async () => {
    const { ctx, harness, sdk } = await startWith([Threads]);
    const listening = () => harness.registrations.threadEventHandlers[appended];
    const tell = (id: string, sequence: number) =>
      harness.emitThreadEvent(appended, {
        thread: makeThreadResponse({ id }),
        sequence,
      });
    const cursors: number[] = [];
    sdk.stub(
      "threads.events.list",
      async ({ afterSeq, order }: { afterSeq: number; order: string }) => {
        expect(order).toBe("asc");
        cursors.push(afterSeq);
        if (cursors.length === 1) return [{ seq: 3 }, { seq: 4 }];
        if (cursors.length === 2) await tell("a", 5);
        return cursors.length === 3 ? [{ seq: 5 }] : [];
      },
    );
    const history = ctx.threads.events.follow("a", { afterSeq: 2 });
    const rows = history[Symbol.asyncIterator]();
    expect(listening()).toBe(0);
    for (const seq of [3, 4, 5]) {
      expect(await rows.next()).toMatchObject({ done: false, value: { seq } });
      expect(listening()).toBe(0);
    }
    const next = rows.next();
    await tell("b", 42);
    expect(cursors).toEqual([2, 4, 4, 5]);
    expect(listening()).toBe(1);
    await rows.return?.();
    await expect(next).resolves.toMatchObject({ done: true });
    expect(listening()).toBe(0);
  });

  it("stops waiting when the caller gives up or the plugin stops, without polling", async () => {
    const { ctx, harness, sdk, stop } = await startWith([Threads]);
    sdk.stub("threads.events.list", async () => []);
    const { follow } = ctx.threads.events;
    const next = (options = {}) =>
      expect(
        follow("t", options)[Symbol.asyncIterator]().next(),
      ).rejects.toMatchObject({ name: "AbortError" });
    const caller = new AbortController();
    const first = next({ signal: caller.signal });
    caller.abort();
    await first;
    const second = next();
    await stop();
    await second;
    expect(sdk.calls).toHaveLength(2);
    expect(harness.registrations.threadEventHandlers[appended]).toBe(0);
  });

  it("refuses a page that does not move on", async () => {
    const { ctx, sdk } = await startWith([Threads]);
    sdk.stub("threads.events.list", async () => [{ seq: 2 }]);
    const rows = ctx.threads.events
      .follow("t", { afterSeq: 2 })
      [Symbol.asyncIterator]();
    await expect(rows.next()).rejects.toThrow("did not advance");
  });
});

it("stops telling a listener that left, and all of them after a stop", async () => {
  const { bb, harness } = createFakePluginHost();
  const caller = new AbortController();
  const heard: string[] = [];
  let off!: () => void;
  const plugin = await startPlugin(
    definePlugin({
      inject: [Threads],
      apply(ctx) {
        const hear = (name: string) => () => void heard.push(name);
        off = ctx.on("threads/idle", hear("off"));
        ctx.on("threads/idle", hear("signal"), { signal: caller.signal });
        ctx.once("threads/idle", hear("once"));
        ctx.on("threads/idle", hear("stays"));
      },
    }),
    { bb },
  );
  const tell = async () => {
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "t" }),
      lastAssistantText: null,
    });
    return heard.splice(0).sort();
  };
  expect(await tell()).toEqual(["off", "once", "signal", "stays"]);
  off();
  caller.abort();
  expect(await tell()).toEqual(["stays"]);
  await plugin.stop();
  expect(await tell()).toEqual([]);
});

it("opens and changes the panes of one thread", async () => {
  await proveCalls([Workspace], {
    byId({ workspace }, id) {
      const tabs = { expectedRevision: 4, tabs: [] };
      const file = {
        source: "workspace",
        path: "a.md",
        lineNumber: null,
      } as const;
      return [
        [
          "threads.open",
          [{ threadId: id, split: "right", file: null }],
          () => workspace.thread(id).open({ split: "right" }),
        ],
        [
          "threads.open",
          [{ threadId: id, split: undefined, file }],
          () => workspace.thread(id).open({ file }),
        ],
        [
          "threads.paneAction",
          [{ threadId: id, action: "toggle" }],
          () => workspace.thread(id).pane("toggle"),
        ],
        [
          "threads.tabs.get",
          [cancellable({ threadId: id })],
          () => workspace.thread(id).tabs.get(),
        ],
        [
          "threads.tabs.update",
          [{ ...tabs, threadId: id }],
          () => workspace.thread(id).tabs.update(tabs),
        ],
      ];
    },
  });
});
