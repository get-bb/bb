import { expect, it, vi } from "vitest";
import { createBbSdk } from "../src/core.js";
import { createHttpTransport } from "../src/transport-http.js";
import type { BbRealtimeSocket } from "../src/transport.js";

function createTestClient() {
  const sockets: BbRealtimeSocket[] = [];
  const sdk = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://bb.test",
      runtime: "node",
      websocket: () => {
        const socket: BbRealtimeSocket = {
          close() {
            socket.readyState = 2;
          },
          onclose: null,
          onerror: null,
          onmessage: null,
          onopen: null,
          readyState: 0,
          send() {},
        };
        sockets.push(socket);
        return socket;
      },
    }),
  });
  return { sdk, sockets };
}

it("ignores messages from a closing socket after resubscribing", () => {
  const { sdk, sockets } = createTestClient();
  const unsubscribe = sdk.subscribe({
    event: "system:changed",
    callback: vi.fn(),
  });
  const first = sockets[0]!;
  first.readyState = 1;
  first.onopen?.();
  unsubscribe();

  const callback = vi.fn();
  const stop = sdk.subscribe({ event: "system:changed", callback });
  const second = sockets[1]!;
  second.readyState = 1;
  second.onopen?.();

  const message = {
    type: "changed",
    entity: "system",
    changes: ["config-changed"],
  };
  const event = { data: JSON.stringify(message) };
  first.onmessage?.(event);
  expect(callback).not.toHaveBeenCalled();
  second.onmessage?.(event);
  expect(callback).toHaveBeenCalledExactlyOnceWith(message);
  stop();
});

it("closes a failing socket once even when close reports another error", () => {
  const { sdk, sockets } = createTestClient();
  const unsubscribe = sdk.subscribe({
    event: "thread:changed",
    callback: () => {},
  });
  const socket = sockets[0]!;
  socket.close = vi.fn(() => socket.onerror?.());
  expect(() => socket.onerror?.()).not.toThrow();
  expect(socket.close).toHaveBeenCalledOnce();
  unsubscribe();
});

it("reconnects after a first connection fails without a close event", async () => {
  vi.useFakeTimers();
  try {
    const { sdk, sockets } = createTestClient();
    const unsubscribe = sdk.subscribe({
      event: "thread:changed",
      callback: () => {},
    });
    expect(sockets).toHaveLength(1);
    sockets[0]?.onerror?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets.length).toBeGreaterThan(1);
    unsubscribe();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["connected", "disconnected"])(
  "retires obsolete connection events if a %s callback drops the last target",
  (state) => {
    vi.useFakeTimers();
    try {
      const { sdk, sockets } = createTestClient();
      const stop = sdk.subscribe({
        event: "system:changed",
        callback: () => {},
      });
      const first = sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          if (event.state === state) stop();
        },
      });
      const seen: Array<[string, number | null]> = [];
      const second = sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          seen.push([event.state, event.reconnectDelayMs]);
        },
      });
      const socket = sockets[0]!;
      socket.readyState = 1;
      socket.onopen?.();
      if (state === "disconnected") {
        socket.readyState = 3;
        socket.onclose?.();
      }
      expect(seen.at(-1)).toEqual(["disconnected", null]);
      expect(vi.getTimerCount()).toBe(0);
      first();
      second();
    } finally {
      vi.useRealTimers();
    }
  },
);
