import { ThreadEvents, ThreadSummary } from "@get-bb/plugin/thread-events";
import { installServiceReader } from "../helpers/service-reader.js";
import {
  encodeClientTurnRequestIdNumber,
  threadSchema,
  threadScope,
  turnScope,
} from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedThreadRuntimeState,
  seedEvent,
  seedQueuedMessage,
  seedThreadFixture,
} from "../helpers/seed.js";
import {
  startTestServer,
  type TestAppHarness,
  withTestHarness,
} from "../helpers/test-app.js";
import { moveThreadStatus } from "../helpers/thread-status.js";

function observeStatusWait(harness: TestAppHarness, threadId: string) {
  const register = harness.hub.registerThreadEventWaiter.bind(harness.hub);
  const spy = vi.spyOn(harness.hub, "registerThreadEventWaiter");
  return async () => {
    const registered = createDeferredPromise<{
      id: string;
      cancel: () => void;
    }>();
    spy.mockImplementationOnce((id, timeoutMs) => {
      const waiter = register(id, timeoutMs);
      registered.resolve({ id, cancel: vi.spyOn(waiter, "cancel") });
      return waiter;
    });
    const waiter = await registered.promise;
    expect(waiter.id).toBe(threadId);
    return waiter;
  };
}

it("separates bounded event history from message previews and context usage", async () => {
  const server = await startTestServer();
  try {
    const { thread, environment } = seedThreadFixture(server);
    const threadId = thread.id,
      environmentId = environment.id;
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client: events, refused } = await installServiceReader(
      server,
      "events",
      ThreadEvents,
      (c) => c.list(threadId),
    );
    const { client: summary } = await installServiceReader(
      server,
      "summary",
      ThreadSummary,
      (c) => c.context(threadId),
    );
    expect(refused).toContain("active plugin");
    expect(summary).not.toHaveProperty("wait");
    const sdk = server.pluginService.getApi("events")!.sdk.threads;
    expect(await summary.context(threadId)).toEqual({ usage: null });
    const seed = {
      threadId,
      environmentId,
      providerThreadId: "provider-history",
    };
    seedThreadRuntimeState(server.deps, {
      ...seed,
      inputText: "Check the reply",
    });
    const type = "item/completed";
    seedEvent(server.deps, {
      ...seed,
      sequence: 3,
      scope: turnScope("turn-1"),
      type: "turn/started",
      data: {},
    });
    seedEvent(server.deps, {
      ...seed,
      sequence: 4,
      scope: turnScope("turn-1"),
      type: "turn/input/accepted",
      data: { clientRequestId: encodeClientTurnRequestIdNumber({ value: 1 }) },
    });
    seedEvent(server.deps, {
      ...seed,
      sequence: 5,
      scope: turnScope("turn-1"),
      type,
      data: { item: { type: "agentMessage", id: "msg-1", text: "Reply" } },
    });
    const usage = {
      usedTokens: 123,
      modelContextWindow: 1000,
      estimated: false,
    };
    seedEvent(server.deps, {
      ...seed,
      sequence: 6,
      scope: threadScope(),
      type: "thread/contextWindowUsage/updated",
      data: { contextWindowUsage: usage },
    });
    expect(await summary.context(threadId)).toEqual(
      await sdk.context({ threadId }),
    );
    expect(await summary.context(threadId)).toMatchObject({ usage });
    expect(await summary.outline(threadId)).toEqual(
      await sdk.conversationOutline({ threadId }),
    );
    expect(
      (await summary.outline(threadId, { role: "user" })).items,
    ).toMatchObject([{ messageSeq: 2, preview: "Check the reply" }]);
    const page = {
      types: [type, "client/turn/requested"] as const,
      afterSeq: 1,
      beforeSeq: 6,
      order: "desc" as const,
      limit: 2,
    };
    const rows = await events.list(threadId, page);
    expect(rows).toEqual(await sdk.events.list({ threadId, ...page }));
    expect(rows.map((r) => r.seq)).toEqual([5, 2]);
    expect(rows[0]?.scope).toEqual(turnScope("turn-1"));
    expect((await events.list(threadId)).length).toBe(6);
    const query = { type, afterSeq: 2, waitMs: 0 } as const;
    expect(await events.next(threadId, query)).toEqual(rows[0]);
    expect(await events.next(threadId, { ...query, afterSeq: 5 })).toBeNull();
    expect(
      await events.wait(threadId, { event: type, timeoutMs: 0 }),
    ).toMatchObject({ matched: true, event: rows[0], threadId });
    await expect(
      events.wait(threadId, { event: "turn/completed", timeoutMs: 0 }),
    ).rejects.toMatchObject({ name: "ThreadWaitTimeoutError" });
    await expect(events.list(threadId, { limit: 101 })).rejects.toThrow();
    await expect(
      Reflect.apply(events.list, null, [threadId, { types: ["unknown"] }]),
    ).rejects.toThrow();
    await expect(
      Reflect.apply(events.wait, null, [
        threadId,
        { event: type, status: "idle" },
      ]),
    ).rejects.toThrow();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

it("releases live event and status waits on request or installed scope cancellation", async () => {
  const server = await startTestServer();
  try {
    const { thread } = seedThreadFixture(server, {
      thread: { status: "active" },
    });
    const threadId = thread.id;
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client, scoped } = await installServiceReader(
      server,
      "waiter",
      ThreadEvents,
      (c) => c.wait(threadId),
    );
    const observe = observeStatusWait(server, threadId);
    const ready = observe();
    const pending = client.wait(threadId, { status: "idle", timeoutMs: 10000 });
    await ready;
    moveThreadStatus(server.deps, { move: "run.succeeded", threadId });
    expect(await pending).toMatchObject({
      threadId,
      target: { kind: "status", status: "idle" },
      thread: { id: threadId, status: "idle" },
    });
    expect(await client.wait(threadId)).toMatchObject({
      threadId,
      thread: { status: "idle" },
    });
    for (const kind of ["request", "scope", "unload"]) {
      const controller = new AbortController();
      const registered = observe();
      const result =
        kind === "request"
          ? client.next(
              threadId,
              { type: "item/completed", waitMs: 10000 },
              controller.signal,
            )
          : scoped(controller.signal).wait(threadId, {
              status: "active",
              timeoutMs: 10000,
            });
      const assertion = expect(result).rejects.toThrow();
      const handle = await registered;
      if (kind === "unload")
        await server.pluginService.setEnabled("waiter", false);
      else controller.abort();
      await assertion;
      await vi.waitFor(() => expect(handle.cancel).toHaveBeenCalled(), {
        timeout: 2000,
      });
    }
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("GET /threads/:id/status/wait", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns the thread at once when its status is already not notStatus", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/status/wait?notStatus=active&waitMs=60000`,
      );

      expect(response.status).toBe(200);
      const body = threadSchema.parse(await readJson(response));
      expect(body).toMatchObject({ id: thread.id, status: "idle" });
    });
  });

  it("ignores appended events and returns the thread when its status changes", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      const nextWaiter = observeStatusWait(harness, thread.id);
      const first = nextWaiter();
      const pending = harness.app.request(
        `/api/v1/threads/${thread.id}/status/wait?notStatus=active&waitMs=60000`,
      );
      expect((await first).cancel).not.toHaveBeenCalled();
      const rearmed = nextWaiter();
      harness.hub.notifyThread(thread.id, ["events-appended"]);
      expect((await rearmed).cancel).not.toHaveBeenCalled();

      moveThreadStatus(harness.deps, {
        move: "run.succeeded",
        threadId: thread.id,
      });

      const response = await pending;
      expect(response.status).toBe(200);
      const body = threadSchema.parse(await readJson(response));
      expect(body.status).toBe("idle");
    });
  });

  it("returns the thread when its queued messages change", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "error" },
      });

      const nextWaiter = observeStatusWait(harness, thread.id);
      const first = nextWaiter();
      const pending = harness.app.request(
        `/api/v1/threads/${thread.id}/status/wait?notStatus=error&waitMs=60000`,
      );
      expect((await first).cancel).not.toHaveBeenCalled();

      seedQueuedMessage(harness.deps, {
        content: textInput("Follow up"),
        threadId: thread.id,
      });

      const response = await pending;
      expect(response.status).toBe(200);
      const body = threadSchema.parse(await readJson(response));
      expect(body.status).toBe("error");
    });
  });

  it("returns 204 when the deadline passes with the status unchanged", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      try {
        const nextWaiter = observeStatusWait(harness, thread.id);
        const first = nextWaiter();
        const pending = harness.app.request(
          `/api/v1/threads/${thread.id}/status/wait?notStatus=active&waitMs=50`,
        );
        const waiter = await first;
        await vi.advanceTimersByTimeAsync(49);
        expect(waiter.cancel).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect((await pending).status).toBe(204);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("returns 404 thread_not_found for a missing thread", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request(
        `/api/v1/threads/missing-thread/status/wait?notStatus=active&waitMs=50`,
      );

      expect(response.status).toBe(404);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "thread_not_found",
      });
    });
  });
});
