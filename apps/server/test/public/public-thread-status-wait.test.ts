import { threadSchema } from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedQueuedMessage, seedThreadFixture } from "../helpers/seed.js";
import { type TestAppHarness, withTestHarness } from "../helpers/test-app.js";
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
