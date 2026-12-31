import type { PluginThreadSettledEvent } from "@get-bb/plugin-sdk";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { makeQueueEntry, makeThreadResponse } from "@get-bb/plugin/testing";
import { describe, expect, it } from "vitest";
import { createStore } from "../api";
import type { TaskThreadLiveStatus } from "../db";
import { refreshedTags } from "../test-services";
import plugin from "../server";
import { commentsTag, threadsChangedTags } from "../shared/tags";

interface TrackedThreadFixture {
  bb: ReturnType<typeof createFakePluginHost>["bb"];
  harness: ReturnType<typeof createFakePluginHost>["harness"];
  store: ReturnType<typeof createStore>;
  taskId: string;
  taskThreadId: string;
}

function trackedThreadFixture(
  liveStatus: TaskThreadLiveStatus,
  sdkStatus: "idle" | "starting" | "active" | "stopping" | "error",
): TrackedThreadFixture {
  const host = createFakePluginHost({
    pluginId: "tasks",
    sdk: {
      threads: {
        list: async () => [
          makeThreadResponse({
            id: "thr_worker",
            title: "Lifecycle worker",
            status: sdkStatus,
          }),
        ],
        queuedMessages: { list: async () => [] },
      },
    },
  });
  const store = createStore(host.bb.storage.database());
  const project = store.tasks.createProject({
    name: "Tasks plugin",
    prefix: "TASK",
    color: "blue",
  });
  const task = store.tasks.createTask({
    projectId: project.id,
    title: "Track lifecycle",
  });
  const taskThread = store.tasks.upsertTaskThread({
    taskId: task.id,
    threadId: "thr_worker",
    presetName: "GPT-5.6 · high",
    title: "Lifecycle worker",
    liveStatus,
  });

  return {
    ...host,
    store,
    taskId: task.id,
    taskThreadId: taskThread.id,
  };
}

describe("task thread lifecycle", () => {
  const SETTLED_LIVE_STATUS: Record<
    PluginThreadSettledEvent["outcome"],
    {
      event: (
        thread: PluginThreadSettledEvent["thread"],
      ) => PluginThreadSettledEvent;
      liveStatus: TaskThreadLiveStatus;
    }
  > = {
    completed: {
      event: (thread) => ({
        outcome: "completed",
        thread,
        lastAssistantText: null,
      }),
      liveStatus: "idle",
    },
    failed: {
      event: (thread) => ({ outcome: "failed", thread, error: "boom" }),
      liveStatus: "failed",
    },
    cancelled: {
      event: (thread) => ({
        outcome: "cancelled",
        thread: { ...thread, status: "pending" },
        entry: makeQueueEntry({ threadId: thread.id, originPluginId: "tasks" }),
      }),
      liveStatus: "idle",
    },
    archived: {
      event: (thread) => ({ outcome: "archived", thread }),
      liveStatus: "idle",
    },
    deleted: {
      event: (thread) => ({ outcome: "deleted", thread }),
      liveStatus: "completed",
    },
  };

  it.each(Object.entries(SETTLED_LIVE_STATUS))(
    "moves a starting task thread out of starting when its thread settles as %s",
    async (_outcome, expected) => {
      const fixture = trackedThreadFixture("starting", "starting");
      await startPlugin(plugin, { bb: fixture.bb });

      await fixture.harness.emitThreadEvent(
        "experimental_thread.settled",
        expected.event(makeThreadResponse({ id: "thr_worker" })),
      );

      expect(
        fixture.store.tasks.getTaskThread(fixture.taskThreadId)?.liveStatus,
      ).toBe(expected.liveStatus);
      await fixture.harness.dispose();
    },
  );

  it("keeps a pending task thread starting when another queued message is deleted", async () => {
    const fixture = trackedThreadFixture("starting", "starting");
    await startPlugin(plugin, { bb: fixture.bb });
    const thread = makeThreadResponse({ id: "thr_worker", status: "pending" });
    fixture.harness.sdk.stub("threads.queuedMessages.list", async () => [
      makeQueueEntry({ threadId: thread.id, originPluginId: "tasks" }),
    ]);

    await fixture.harness.emitThreadEvent("experimental_thread.settled", {
      outcome: "cancelled",
      thread,
      entry: makeQueueEntry({ threadId: thread.id, originPluginId: null }),
    });

    expect(
      fixture.store.tasks.getTaskThread(fixture.taskThreadId)?.liveStatus,
    ).toBe("starting");
    await fixture.harness.dispose();
  });

  it("reconciles each non-terminal task thread once during startup", async () => {
    const fixture = trackedThreadFixture("working", "active");

    await startPlugin(plugin, { bb: fixture.bb });

    expect(fixture.harness.sdk.callsTo("threads.list")).toEqual([
      [
        expect.objectContaining({
          threadIds: ["thr_worker"],
          includeHidden: true,
          limit: 1,
        }),
      ],
    ]);

    await fixture.harness.dispose();
  });

  it("moves a working thread to completed, comments, and publishes", async () => {
    const fixture = trackedThreadFixture("working", "active");
    await startPlugin(plugin, { bb: fixture.bb });

    await fixture.harness.emitThreadEvent("thread.deleted", {
      thread: makeThreadResponse({
        id: "thr_worker",
        title: "Lifecycle worker",
        deletedAt: Date.now(),
      }),
    });
    await fixture.harness.emitThreadEvent("thread.deleted", {
      thread: makeThreadResponse({ id: "thr_worker", deletedAt: Date.now() }),
    });

    expect(
      fixture.store.tasks.getTaskThread(fixture.taskThreadId)?.liveStatus,
    ).toBe("completed");
    expect(fixture.store.tasks.listComments(fixture.taskId)).toContainEqual(
      expect.objectContaining({
        kind: "system",
        authorName: "Tasks",
        presetName: "GPT-5.6 · high",
        threadId: "thr_worker",
        body: 'Thread "Lifecycle worker" completed — final message posted · thr_worker',
      }),
    );
    expect(fixture.store.tasks.listComments(fixture.taskId)).toHaveLength(1);
    expect(refreshedTags(fixture.harness)).toEqual([
      threadsChangedTags(fixture.taskId),
      [commentsTag(fixture.taskId)],
    ]);

    await fixture.harness.dispose();
  });

  it("recovers a failed thread without recording failure as terminal", async () => {
    const fixture = trackedThreadFixture("working", "active");
    await startPlugin(plugin, { bb: fixture.bb });

    await fixture.harness.emitThreadEvent("thread.failed", {
      thread: makeThreadResponse({
        id: "thr_worker",
        title: "Lifecycle worker",
        status: "error",
      }),
      error: "provider exited",
    });

    expect(
      fixture.store.tasks.getTaskThread(fixture.taskThreadId)?.liveStatus,
    ).toBe("failed");
    const commentsAfterFailure = fixture.store.tasks.listComments(
      fixture.taskId,
    );
    expect(commentsAfterFailure).toContainEqual(
      expect.objectContaining({
        kind: "system",
        body: 'Thread "Lifecycle worker" failed · thr_worker',
      }),
    );
    expect(refreshedTags(fixture.harness)).toEqual([
      threadsChangedTags(fixture.taskId),
      [commentsTag(fixture.taskId)],
    ]);

    await fixture.harness.emitThreadEvent("thread.active", {
      thread: makeThreadResponse({
        id: "thr_worker",
        title: "Lifecycle worker",
        status: "active",
      }),
    });
    expect(
      fixture.store.tasks.getTaskThread(fixture.taskThreadId)?.liveStatus,
    ).toBe("working");
    expect(fixture.store.tasks.listComments(fixture.taskId)).toEqual(
      commentsAfterFailure,
    );

    await fixture.harness.dispose();
  });

  it("reconciles a stale non-terminal row on load", async () => {
    const fixture = trackedThreadFixture("starting", "idle");

    await startPlugin(plugin, { bb: fixture.bb });

    expect(fixture.harness.sdk.callsTo("threads.list")).toHaveLength(1);
    expect(
      fixture.store.tasks.getTaskThread(fixture.taskThreadId)?.liveStatus,
    ).toBe("idle");

    await fixture.harness.dispose();
  });

  it("registers all lifecycle listeners before startup reconciliation", async () => {
    let handlersAtFirstRead:
      | ReturnType<
          typeof createFakePluginHost
        >["harness"]["registrations"]["threadEventHandlers"]
      | undefined;
    const host = createFakePluginHost({
      pluginId: "tasks",
      sdk: {
        threads: {
          list: async () => {
            handlersAtFirstRead =
              host.harness.registrations.threadEventHandlers;
            return [
              makeThreadResponse({
                id: "thr_fast",
                status: "starting",
              }),
            ];
          },
        },
      },
    });
    const store = createStore(host.bb.storage.database());
    const project = store.tasks.createProject({
      name: "Fast lifecycle",
      prefix: "FAST",
      color: "blue",
    });
    const task = store.tasks.createTask({
      projectId: project.id,
      title: "Catch active",
    });
    const tracked = store.tasks.upsertTaskThread({
      taskId: task.id,
      threadId: "thr_fast",
      presetName: "Default",
      title: "Fast worker",
      liveStatus: "starting",
    });

    await startPlugin(plugin, { bb: host.bb });

    expect(handlersAtFirstRead).toMatchObject({
      "thread.created": 1,
      "thread.active": 1,
      "experimental_thread.settled": 1,
      "thread.idle": 0,
      "thread.failed": 0,
      "thread.deleted": 0,
      "interaction.pending": 0,
      "message.queued": 0,
      "message.dispatched": 0,
      "turn.failed": 0,
      "message.cancelled": 0,
      "thread.unarchived": 0,
    });
    expect(host.harness.sdk.callsTo("threads.list")).toHaveLength(1);
    expect(store.tasks.getTaskThread(tracked.id)?.liveStatus).toBe("starting");

    await host.harness.dispose();
  });

  it("moves a starting thread to working from thread.active without an SDK subscription", async () => {
    const fixture = trackedThreadFixture("starting", "starting");
    await startPlugin(plugin, { bb: fixture.bb });

    await fixture.harness.emitThreadEvent("thread.active", {
      thread: makeThreadResponse({
        id: "thr_worker",
        title: "Lifecycle worker",
        status: "active",
      }),
    });

    expect(
      fixture.store.tasks.getTaskThread(fixture.taskThreadId)?.liveStatus,
    ).toBe("working");
    expect(fixture.harness.sdk.callsTo("threads.list")).toHaveLength(1);
    expect(fixture.harness.sdk.callsTo("subscribe")).toEqual([]);

    await fixture.harness.dispose();
  });
});
