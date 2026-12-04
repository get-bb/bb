/**
 * The hub in process (src/live/hub.ts), with the clock in the test's hands: what is kept and
 * for how long, what is forgotten, which positions are gone, and closing a connection whose
 * reader has stopped.
 */
import { Effect } from "effect";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  closeGraceMs,
  Hub,
  type HubShape,
  keptBytes,
  keptMs,
  sweepMs,
} from "../src/live/hub.ts";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  });
});
afterEach(() => vi.useRealTimers());

const withHub = (body: (hub: HubShape) => void | Promise<void>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const hub = yield* Hub;
      yield* Effect.promise(async () => body(hub));
    }).pipe(Effect.provide(Hub.layer), Effect.scoped),
  );

/** A response that takes what is written, or (with `stuck`) never finishes ending. */
const fakeResponse = (stuck = false) => {
  const response = Object.assign(new EventEmitter(), {
    written: [] as string[],
    destroyed: false,
    ended: false,
    writableLength: 0,
    writableFinished: false,
    socket: { setNoDelay: () => undefined },
    writeHead: () => response,
    flushHeaders: () => undefined,
    write: (text: string) => {
      response.written.push(text);
      return true;
    },
    end: (text: string) => {
      response.written.push(text);
      response.ended = true;
      if (!stuck) {
        response.writableFinished = true;
        response.emit("close");
      }
    },
    destroy: () => {
      if (response.destroyed) return;
      response.destroyed = true;
      response.emit("close");
    },
  });
  return response;
};
const open = (hub: HubShape, response = fakeResponse()) =>
  hub.open(
    response as unknown as ServerResponse,
    { memberId: "m", sessionId: "s", appId: "a" },
    {},
  );

const positionOf = (hub: HubShape, address: string) => {
  const connection = open(hub);
  const result = hub.subscribe(connection, address);
  connection.close();
  return (result as { position: string }).position;
};

test("a quiet address is forgotten: its old events go, and then the address itself", () =>
  withHub((hub) => {
    for (let i = 0; i < 3; i++)
      hub.publish("api/thread/th_1", { type: "message", i });
    expect(hub.held()).toMatchObject({ addresses: 1 });
    expect(hub.held().bytes).toBeGreaterThan(0);
    vi.advanceTimersByTime(keptMs + sweepMs);
    expect(hub.held()).toEqual({ addresses: 0, bytes: 0 });
  }));

test("an address someone subscribes to is kept while they do, with no events", () =>
  withHub((hub) => {
    const connection = open(hub);
    hub.subscribe(connection, "api/thread/th_2");
    hub.publish("api/thread/th_2", { type: "message" });
    vi.advanceTimersByTime(keptMs + sweepMs);
    expect(hub.held()).toEqual({ addresses: 1, bytes: 0 });
    hub.unsubscribe(connection, "api/thread/th_2");
    hub.sweep();
    expect(hub.held()).toEqual({ addresses: 0, bytes: 0 });
  }));

test("one address keeps at most 4 MB; a position before what was dropped is gone", () =>
  withHub((hub) => {
    const big = "x".repeat(60 * 1024);
    const start = positionOf(hub, "api/topic");
    const positions = Array.from({ length: 100 }, () =>
      hub.publish("api/topic", { type: "big", big }),
    );
    expect(hub.held().bytes).toBeLessThanOrEqual(keptBytes);
    expect(hub.held().bytes).toBeGreaterThan(keptBytes - 70 * 1024);
    const connection = open(hub);
    expect(hub.subscribe(connection, "api/topic", start)).toBe("PositionGone");
    expect(hub.subscribe(connection, "api/topic", positions[0])).toBe(
      "PositionGone",
    );
    // Six events (360 KB) after it: kept, and small enough to replay on one connection.
    expect(hub.subscribe(connection, "api/topic", positions[93])).toEqual({
      position: positions[99],
    });
  }));

test("a position belongs to its address: another address's is gone", () =>
  withHub((hub) => {
    const a = hub.publish("api/thread/a", { type: "m" });
    hub.publish("api/thread/b", { type: "m" });
    hub.publish("api/thread/b", { type: "m" });
    const connection = open(hub);
    // Same count on both addresses: still not the same position.
    expect(hub.subscribe(connection, "api/thread/b", a)).toBe("PositionGone");
    expect(hub.subscribe(connection, "api/thread/a", a)).toEqual({
      position: a,
    });
  }));

test("an address forgotten and seen again does not take its old positions", () =>
  withHub((hub) => {
    const old = hub.publish("api/thread/c", { type: "m" });
    vi.advanceTimersByTime(keptMs + sweepMs);
    hub.publish("api/thread/c", { type: "m" });
    hub.publish("api/thread/c", { type: "m" });
    expect(hub.subscribe(open(hub), "api/thread/c", old)).toBe("PositionGone");
  }));

test("the boundary: the event at the position need not be kept, every event after it must be", () =>
  withHub((hub) => {
    const connection = open(hub);
    const before = (hub.subscribe(connection, "api/t") as { position: string })
      .position;
    hub.unsubscribe(connection, "api/t");
    const first = hub.publish("api/t", { type: "m", n: 1 });
    vi.advanceTimersByTime(2 * 60 * 1000);
    const second = hub.publish("api/t", { type: "m", n: 2 });
    // Five minutes after the first: it is dropped, the second is not.
    vi.advanceTimersByTime(keptMs - 2 * 60 * 1000 + 1);
    expect(hub.subscribe(open(hub), "api/t", before)).toBe("PositionGone");
    expect(hub.subscribe(open(hub), "api/t", first)).toEqual({
      position: second,
    });
    expect(hub.subscribe(open(hub), "api/t", second)).toEqual({
      position: second,
    });
    // Once the second is dropped too, only its own position still resumes.
    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(hub.subscribe(open(hub), "api/t", first)).toBe("PositionGone");
    expect(hub.subscribe(open(hub), "api/t", second)).toEqual({
      position: second,
    });
  }));

test("replay sends exactly the kept events after the position", () =>
  withHub((hub) => {
    const positions = [1, 2, 3].map((n) =>
      hub.publish("api/r", { type: "m", n }),
    );
    const response = fakeResponse();
    const connection = open(hub, response);
    hub.subscribe(connection, "api/r", positions[0]);
    const replayed = response.written
      .filter((text) => text.includes('"topic"'))
      .map((text) => JSON.parse(text.slice("data: ".length)).event.n);
    expect(replayed).toEqual([2, 3]);
  }));

test("a connection told it is closed whose reader never takes the last event is destroyed", () =>
  withHub((hub) => {
    const response = fakeResponse(true);
    const connection = open(hub, response);
    connection.close({
      name: "Unauthenticated",
      message: "Your access here has ended.",
    });
    expect(response.ended).toBe(true);
    expect(response.destroyed).toBe(false);
    vi.advanceTimersByTime(closeGraceMs);
    expect(response.destroyed).toBe(true);
  }));

test("PositionGone at its exact boundary, by count and by age", () =>
  withHub((hub) => {
    const start = positionOf(hub, "api/count");
    const positions = Array.from({ length: 1001 }, (_, n) =>
      hub.publish("api/count", { type: "m", n }),
    );
    // 1,001 published, 1,000 kept: the first is dropped. From the first's own position every
    // later event is kept; from before it, the first is missing.
    expect(hub.subscribe(open(hub), "api/count", positions[0])).toEqual({
      position: positions[1000],
    });
    expect(hub.subscribe(open(hub), "api/count", start)).toBe("PositionGone");

    const before = positionOf(hub, "api/age");
    hub.publish("api/age", { type: "m" });
    // Exactly five minutes old: still kept. A millisecond more: gone.
    vi.advanceTimersByTime(keptMs);
    expect(hub.subscribe(open(hub), "api/age", before)).not.toBe(
      "PositionGone",
    );
    vi.advanceTimersByTime(1);
    expect(hub.subscribe(open(hub), "api/age", before)).toBe("PositionGone");
  }));
