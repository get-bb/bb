import { threadScope, turnScope } from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEventSink,
  type CreateEventSinkOptions,
  type EventPostResult,
  type EventSink,
  type EventSinkInput,
  MAX_EVENTS_PER_POST,
} from "./event-sink.js";
import { ServerResponseError } from "./server-client.js";

function permanentRejection(bodyMessage: string): ServerResponseError {
  return new ServerResponseError({
    action: "post events",
    bodyMessage,
    code: "invalid_request",
    retryable: false,
    status: 409,
    statusText: "Conflict",
  });
}

function createLogger(): CreateEventSinkOptions["logger"] {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  };
}

function acceptingPostEvents() {
  return vi.fn<CreateEventSinkOptions["postEvents"]>(async (events) => ({
    acceptedEvents: events.map((event, eventIndex) => ({
      eventIndex,
      sequence: eventIndex + 1,
      threadId: event.threadId,
    })),
    rejectedEvents: [],
  }));
}

function systemErrorEvent(threadId: string) {
  return {
    type: "system/error",
    threadId,
    scope: threadScope(),
    message: "boom",
  } as const;
}

describe("event sink", () => {
  it("drains successfully skipped diffs without requiring allocated sequences", async () => {
    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async () => ({
        acceptedEvents: [],
        rejectedEvents: [],
      }),
    );
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });
    sink.emit({
      threadId: "thr_1",
      event: {
        type: "turn/diff/updated",
        threadId: "thr_1",
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
        diff: "discarded snapshot",
      },
    });
    await sink.flush();
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(1);
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
    ]);
  });

  it("holds events while the session is closed, reports their threads, and delivers them once it reopens", async () => {
    let sessionOpen = false;
    const postEvents = acceptingPostEvents();
    const sink = createEventSink({
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();
    expect(sink.listUndeliveredThreadIds()).toEqual(["thr_1", "thr_2"]);

    sessionOpen = true;
    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(postEvents).toHaveBeenCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
      { threadId: "thr_2", event: systemErrorEvent("thr_2") },
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
    ]);
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
  });

  it("keeps events queued after a post failure and redelivers them on the next flush", async () => {
    const postEvents = vi
      .fn<CreateEventSinkOptions["postEvents"]>()
      .mockRejectedValueOnce(new Error("response lost"))
      .mockImplementation(async (events) => ({
        acceptedEvents: events.map((event, eventIndex) => ({
          eventIndex,
          sequence: eventIndex + 1,
          threadId: event.threadId,
        })),
        rejectedEvents: [],
      }));
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await expect(sink.flush()).resolves.toBeUndefined();

    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
    ]);
  });

  it("drops rejected events with a warning without throwing", async () => {
    const logger = createLogger();
    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async () => ({
        acceptedEvents: [],
        rejectedEvents: [
          {
            eventIndex: 0,
            reason: "thread_not_owned_by_host",
            threadId: "thr_1",
          },
        ],
      }),
    );
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger,
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await expect(sink.flush()).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledTimes(1);

    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(1);
  });

  it("drops a permanently rejected event instead of retrying it forever", async () => {
    const logger = createLogger();
    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async (events) => {
        if (events.some((event) => event.threadId === "thr_poison")) {
          throw permanentRejection(
            "Cannot append provider/unhandled for turn auto-compact-1 before turn/started is stored",
          );
        }
        return {
          acceptedEvents: events.map((event, eventIndex) => ({
            eventIndex,
            sequence: eventIndex + 1,
            threadId: event.threadId,
          })),
          rejectedEvents: [],
        };
      },
    );
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger,
      postEvents,
    });

    sink.emit({
      threadId: "thr_poison",
      event: systemErrorEvent("thr_poison"),
    });
    await sink.flush();

    postEvents.mockClear();
    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it("delivers events queued behind a permanently rejected event", async () => {
    const delivered: string[] = [];
    const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
      async (events) => {
        if (events.some((event) => event.threadId === "thr_poison")) {
          throw permanentRejection(
            "Cannot append provider/unhandled for turn auto-compact-1 before turn/started is stored",
          );
        }
        delivered.push(...events.map((event) => event.threadId));
        return {
          acceptedEvents: events.map((event, eventIndex) => ({
            eventIndex,
            sequence: eventIndex + 1,
            threadId: event.threadId,
          })),
          rejectedEvents: [],
        };
      },
    );
    let sessionOpen = false;
    const sink = createEventSink({
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({
      threadId: "thr_poison",
      event: systemErrorEvent("thr_poison"),
    });
    sink.emit({ threadId: "thr_a", event: systemErrorEvent("thr_a") });
    sink.emit({ threadId: "thr_b", event: systemErrorEvent("thr_b") });
    sink.emit({ threadId: "thr_a", event: systemErrorEvent("thr_a") });

    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();

    sessionOpen = true;
    await sink.flush();

    expect(delivered).toEqual(["thr_a", "thr_b", "thr_a"]);

    postEvents.mockClear();
    await sink.flush();
    expect(postEvents).not.toHaveBeenCalled();
  });

  it.each([
    { status: 400, code: "invalid_request", oversizedEvent: false },
    { status: 400, code: "invalid_request", oversizedEvent: true },
    { status: 413, code: null, oversizedEvent: false },
    { status: 413, code: null, oversizedEvent: true },
  ])(
    "drains size-rejected batches in order (status=$status, oversizedEvent=$oversizedEvent)",
    async ({ status, code, oversizedEvent }) => {
      let sessionOpen = false;
      const logger = createLogger();
      const delivered: EventSinkInput[] = [];
      const postEvents = vi.fn<CreateEventSinkOptions["postEvents"]>(
        async (events) => {
          if (Buffer.byteLength(JSON.stringify(events)) > 1_024) {
            throw new ServerResponseError({
              action: "post events",
              bodyMessage: null,
              code,
              retryable: false,
              status,
              statusText: status === 413 ? "Content Too Large" : "Bad Request",
            });
          }
          delivered.push(...events);
          return { acceptedEvents: [], rejectedEvents: [] };
        },
      );
      const sink = createEventSink({
        isSessionOpen: () => sessionOpen,
        logger,
        postEvents,
      });
      const queued = ["first", "middle", "last"].map((message) => ({
        threadId: "thr_delivery",
        event: {
          ...systemErrorEvent("thr_delivery"),
          message: message.padEnd(640, "."),
        },
      }));

      try {
        if (oversizedEvent) {
          sink.emit({
            threadId: "thr_delivery",
            event: {
              ...systemErrorEvent("thr_delivery"),
              message: "oversized".repeat(256),
            },
          });
        }
        for (const envelope of queued) {
          sink.emit(envelope);
        }
        sessionOpen = true;
        await sink.flush();
        await sink.flush();

        expect(delivered).toEqual(queued);
        expect(sink.listUndeliveredThreadIds()).toEqual([]);
        expect(logger.error).toHaveBeenCalledTimes(oversizedEvent ? 1 : 0);
      } finally {
        await sink.dispose();
      }
    },
  );

  it("retries a keyed batch intact before newer events on its threads", async () => {
    const sent = new WeakSet<object>();
    const postEvents = acceptingPostEvents().mockImplementationOnce(
      async (events) => {
        for (const event of events) sent.add(event);
        throw new Error("Lost receipt");
      },
    );
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
      pendingBatchId: (event) => (sent.has(event) ? "batch" : undefined),
    });
    try {
      for (const threadId of ["one", "two"])
        sink.emit({ threadId, event: systemErrorEvent(threadId) });
      await sink.flush();
      sink.emit({ threadId: "one", event: systemErrorEvent("one") });
      await sink.flush();
      expect(
        postEvents.mock.calls.map(([events]) =>
          events.map((event) => event.threadId),
        ),
      ).toEqual([["one", "two"], ["one", "two"], ["one"]]);
      expect(sink.listUndeliveredThreadIds()).toEqual([]);
    } finally {
      await sink.dispose();
    }
  });
  it("keeps retrying a batch that fails for a retryable reason", async () => {
    const postEvents = vi
      .fn<CreateEventSinkOptions["postEvents"]>()
      .mockRejectedValueOnce(
        new ServerResponseError({
          action: "post events",
          bodyMessage: "database is locked",
          code: "internal_error",
          retryable: true,
          status: 500,
          statusText: "Internal Server Error",
        }),
      )
      .mockImplementation(async (events) => ({
        acceptedEvents: events.map((event, eventIndex) => ({
          eventIndex,
          sequence: eventIndex + 1,
          threadId: event.threadId,
        })),
        rejectedEvents: [],
      }));
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    await sink.flush();
    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
    ]);
  });

  it("keeps events queued when the session, not the batch, is rejected", async () => {
    const postEvents = vi
      .fn<CreateEventSinkOptions["postEvents"]>()
      .mockRejectedValueOnce(
        new ServerResponseError({
          action: "post events",
          bodyMessage: "Session is not active",
          code: "inactive_session",
          retryable: false,
          status: 401,
          statusText: "Unauthorized",
        }),
      )
      .mockImplementation(async (events) => ({
        acceptedEvents: events.map((event, eventIndex) => ({
          eventIndex,
          sequence: eventIndex + 1,
          threadId: event.threadId,
        })),
        rejectedEvents: [],
      }));
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });

    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    await sink.flush();

    expect(postEvents).toHaveBeenCalledTimes(1);

    await sink.flush();
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
      { threadId: "thr_2", event: systemErrorEvent("thr_2") },
    ]);
  });

  it("drains a reconnect backlog in bounded posts and keeps it after a failed post", async () => {
    let sessionOpen = false;
    const postEvents = acceptingPostEvents();
    postEvents.mockRejectedValueOnce(new Error("response lost"));
    const sink = createEventSink({
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });
    const threadIds = ["thr_1", "thr_2", "thr_3"];
    const backlog = 150_000;
    const emitted = new Map(
      threadIds.map((threadId): [string, string[]] => [threadId, []]),
    );
    for (let index = 0; index < backlog; index += 1) {
      const threadId = threadIds[index % threadIds.length] ?? "thr_1";
      emitted.get(threadId)?.push(String(index));
      sink.emit({
        threadId,
        event: {
          type: "item/agentMessage/delta",
          threadId,
          providerThreadId: "provider-1",
          scope: turnScope("turn-1"),
          itemId: "item-1",
          delta: String(index),
        },
      });
    }

    sessionOpen = true;
    await expect(sink.flush()).resolves.toBeUndefined();
    await sink.flush();

    const posts = postEvents.mock.calls.map(([events]) => events);
    expect(
      posts.filter((events) => events.length > MAX_EVENTS_PER_POST),
    ).toEqual([]);
    const delivered = posts.slice(1).flat();
    expect(delivered).toHaveLength(backlog);
    for (const threadId of threadIds) {
      const deltas = delivered.flatMap((envelope) =>
        envelope.threadId === threadId &&
        envelope.event.type === "item/agentMessage/delta"
          ? [envelope.event.delta]
          : [],
      );
      expect(deltas).toEqual(emitted.get(threadId));
    }
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
    await sink.dispose();
  });
});

describe("event sink automatic retries", () => {
  let postEvents: ReturnType<typeof acceptingPostEvents>;
  let sink: EventSink;
  let sessionOpen: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    sessionOpen = true;
    postEvents = acceptingPostEvents();
    sink = createEventSink({
      isSessionOpen: () => sessionOpen,
      logger: createLogger(),
      postEvents,
    });
    sink.emit({ threadId: "thr_1", event: systemErrorEvent("thr_1") });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("delivers a completion queued during a failed upload without new activity", async () => {
    const request = createDeferredPromise<EventPostResult>();
    postEvents.mockImplementationOnce(() => request.promise);
    const flush = sink.flush();
    const completion = {
      type: "turn/completed",
      threadId: "thr_1",
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      status: "completed",
    } as const;
    sink.emit({ threadId: "thr_1", event: completion });
    request.reject(new TypeError("fetch failed"));
    await flush;

    await vi.advanceTimersByTimeAsync(1000);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_1", event: systemErrorEvent("thr_1") },
      { threadId: "thr_1", event: completion },
    ]);
    expect(postEvents).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("backs off repeated failures up to a capped interval despite urgent arrivals", async () => {
    postEvents.mockRejectedValue(new Error("offline"));
    await sink.flush();
    let attempts = 1;
    for (const delay of [750, 1500, 3000, 6000, 12000, 22500, 22500]) {
      sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(postEvents).toHaveBeenCalledTimes(attempts);
      await vi.advanceTimersByTimeAsync(1);
      expect(postEvents).toHaveBeenCalledTimes(++attempts);
    }
  });

  it("stops retrying while disconnected and resumes on a session-open flush", async () => {
    postEvents.mockRejectedValueOnce(new Error("offline"));
    await sink.flush();
    sessionOpen = false;
    await vi.advanceTimersByTimeAsync(60000);
    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    sessionOpen = true;
    await sink.flush();
    expect(postEvents).toHaveBeenCalledTimes(2);
  });

  it("cancels a scheduled retry when disposed", async () => {
    postEvents.mockRejectedValue(new Error("offline"));
    await sink.flush();
    await sink.dispose();
    await vi.advanceTimersByTimeAsync(60000);
    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resets backoff after the queue drains successfully", async () => {
    postEvents
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"));
    await sink.flush();
    await vi.advanceTimersByTimeAsync(2250);
    expect(postEvents).toHaveBeenCalledTimes(3);
    postEvents.mockRejectedValueOnce(new Error("offline again"));
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    await sink.flush();
    await vi.advanceTimersByTimeAsync(750);
    expect(postEvents).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("posts another thread beside an in-flight retry without reposting it", async () => {
    const request = createDeferredPromise<EventPostResult>();
    postEvents
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(() => request.promise);
    await sink.flush();
    await vi.advanceTimersByTimeAsync(750);
    expect(postEvents).toHaveBeenCalledTimes(2);
    sink.emit({ threadId: "thr_2", event: systemErrorEvent("thr_2") });
    const flush = sink.flush();
    await vi.advanceTimersByTimeAsync(60000);
    expect(postEvents).toHaveBeenCalledTimes(3);
    expect(postEvents).toHaveBeenLastCalledWith([
      { threadId: "thr_2", event: systemErrorEvent("thr_2") },
    ]);
    request.resolve({ acceptedEvents: [], rejectedEvents: [] });
    await flush;
    expect(postEvents).toHaveBeenCalledTimes(3);
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
  });
});

describe("event sink stream tick", () => {
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function textDelta(threadId: string, delta: string) {
    return {
      type: "item/agentMessage/delta",
      threadId,
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      itemId: "item-1",
      delta,
    } as const;
  }

  function postedDeltas(
    postEvents: ReturnType<typeof acceptingPostEvents>,
  ): string[][] {
    return postEvents.mock.calls.map(([events]) =>
      events.map((envelope) =>
        envelope.event.type === "item/agentMessage/delta"
          ? `${envelope.threadId}:${envelope.event.delta}`
          : envelope.event.type,
      ),
    );
  }

  it("does not count delivered deltas toward the age of pending work", async () => {
    vi.useFakeTimers();
    const logger = createLogger();
    const accept = acceptingPostEvents();
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger,
      postEvents: async (events) => {
        await new Promise((resolve) => setTimeout(resolve, 125));
        return accept(events);
      },
    });

    for (let i = 0; i < 310; i++) {
      sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "x") });
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.runAllTimersAsync();
    expect(accept.mock.calls.flatMap(([events]) => events)).toHaveLength(310);
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
    await sink.dispose();
  });

  it("ages a blocked post even while another thread drains", async () => {
    vi.useFakeTimers();
    const logger = createLogger();
    const slow = createDeferredPromise<EventPostResult>();
    const postEvents = acceptingPostEvents();
    postEvents.mockImplementationOnce(() => slow.promise);
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger,
      postEvents,
    });
    sink.emit({ threadId: "slow", event: textDelta("slow", "a") });
    await vi.advanceTimersByTimeAsync(10_000);
    sink.emit({ threadId: "fast", event: textDelta("fast", "b") });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sink.listUndeliveredThreadIds()).toEqual(["slow"]);

    sink.emit({ threadId: "slow", event: textDelta("slow", "c") });
    sink.emit({ threadId: "slow", event: textDelta("slow", "d") });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { queueDepth: 1, queueAgeMs: 30_000 },
      expect.any(String),
    );
    slow.resolve({ acceptedEvents: [], rejectedEvents: [] });
    await sink.flush();
    await sink.dispose();
  });

  it("preserves the original enqueue time across failed posts", async () => {
    vi.useFakeTimers();
    const logger = createLogger();
    const postEvents = acceptingPostEvents().mockRejectedValue(
      new Error("offline"),
    );
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger,
      postEvents,
    });
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "a") });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(postEvents.mock.calls.length).toBeGreaterThan(1);
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "b") });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { queueDepth: 2, queueAgeMs: 30_000 },
      expect.any(String),
    );
    await sink.dispose();
  });

  it("warns once for a deep disconnected backlog after five seconds", async () => {
    vi.useFakeTimers();
    const logger = createLogger();
    const sink = createEventSink({
      isSessionOpen: () => false,
      logger,
      postEvents: acceptingPostEvents(),
    });
    const delta = { threadId: "thr_1", event: textDelta("thr_1", "x") };
    for (let i = 0; i < 512; i++) {
      sink.emit(delta);
    }
    expect(logger.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    sink.emit(delta);
    sink.emit(delta);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { queueDepth: 513, queueAgeMs: 5_000 },
      expect.any(String),
    );
    await sink.dispose();
  });

  it("keeps a slow thread's POST from holding back another thread", async () => {
    vi.useFakeTimers();
    const slow = createDeferredPromise<EventPostResult>();
    const postEvents = acceptingPostEvents();
    postEvents.mockImplementationOnce(() => slow.promise);
    const sink = createEventSink({
      isSessionOpen: () => true,
      logger: createLogger(),
      postEvents,
    });
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "a") });
    await vi.advanceTimersByTimeAsync(0);
    sink.emit({ threadId: "thr_1", event: textDelta("thr_1", "b") });
    sink.emit({ threadId: "thr_2", event: textDelta("thr_2", "x") });
    await vi.advanceTimersByTimeAsync(50);
    expect(postedDeltas(postEvents)).toEqual([["thr_1:a"], ["thr_2:x"]]);
    expect(sink.listUndeliveredThreadIds()).toEqual(["thr_1"]);

    slow.resolve({ acceptedEvents: [], rejectedEvents: [] });
    await vi.advanceTimersByTimeAsync(50);
    expect(postedDeltas(postEvents)).toEqual([
      ["thr_1:a"],
      ["thr_2:x"],
      ["thr_1:b"],
    ]);
    expect(sink.listUndeliveredThreadIds()).toEqual([]);
    await sink.dispose();
  });
});
