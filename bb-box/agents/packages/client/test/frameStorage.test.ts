// What the page keeps, kept by the backend: read first, written through, read again when another
// page of the person's kept a key. The backend's side is apps/agents/test/threads.test.ts ("what
// a page keeps") and packages/server/test/kept.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  flushFrameStorage,
  frameStorage,
  keepFrameStorage,
  type KeptItem,
} from "../src/frameStorage.ts";

class Away extends Error {}

/** A backend that keeps items as `users.kept` and `users.keep` do, and tells the page's topic. */
function backend(items: Record<string, string> = {}) {
  let revision = 0;
  const kept = new Map<string, KeptItem>(
    Object.entries(items).map(([key, value]) => [
      key,
      { key, value, revision: ++revision },
    ]),
  );
  const writes: [string, string | null][] = [];
  /** Each write's `keepalive`, as it was sent. */
  const keepalive: boolean[] = [];
  let heard: ((key: string, revision: number) => void) | undefined;
  let closed: (() => void) | undefined;
  const state = {
    writes,
    keepalive,
    kept,
    away: false,
    refuse: undefined as string | undefined,
    /** Holds each `users.keep` until `answer()`. */
    held: [] as (() => void)[],
    holding: false,
    /** Another page of the person's keeps a value. */
    another(key: string, value: string | null) {
      revision++;
      if (value === null) kept.delete(key);
      else kept.set(key, { key, value, revision });
      heard?.(key, revision);
    },
    close: () => closed?.(),
    answer() {
      for (const release of state.held.splice(0)) release();
    },
  };
  const keeper = {
    kept: async (keys?: readonly string[]) => {
      if (state.away) throw new Away("away");
      return [...kept.values()].filter(
        (item) => keys === undefined || keys.includes(item.key),
      );
    },
    keep: async (
      key: string,
      value: string | null,
      options?: { keepalive?: boolean },
    ) => {
      keepalive.push(options?.keepalive === true);
      if (state.away) throw new Away("away");
      if (state.refuse !== undefined) throw new Error(state.refuse);
      if (state.holding)
        await new Promise<void>((release) => state.held.push(release));
      writes.push([key, value]);
      revision++;
      if (value === null) kept.delete(key);
      else kept.set(key, { key, value, revision });
      heard?.(key, revision);
      return revision;
    },
    follow: async (handlers: {
      changed(key: string, revision: number): void;
      closed(): void;
    }) => {
      heard = handlers.changed;
      closed = handlers.closed;
      return () => {
        heard = undefined;
      };
    },
  };
  return { state, keeper };
}

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  frameStorage.clear();
  vi.useRealTimers();
});

const start = async (world: ReturnType<typeof backend>, options = {}) => {
  stop = await keepFrameStorage(world.keeper, {
    unreached: (error) => error instanceof Away,
    ...options,
  });
};

describe("keepFrameStorage", () => {
  it("reads what is kept before anything reads it, and writes each change through", async () => {
    vi.useFakeTimers();
    const world = backend({ "agents:theme": "dark" });
    await start(world);
    expect(frameStorage.getItem("agents:theme")).toBe("dark");
    frameStorage.setItem("agents:theme", "light");
    frameStorage.setItem("agents:theme", "light");
    // Set and taken out again before it was sent: nothing to send.
    frameStorage.setItem("agents:sidebar:lines", "2");
    frameStorage.removeItem("agents:sidebar:lines");
    await vi.runAllTimersAsync();
    frameStorage.setItem("agents:sidebar:lines", "3");
    await vi.runAllTimersAsync();
    frameStorage.removeItem("agents:sidebar:lines");
    // The same as the backend holds: not sent again.
    frameStorage.setItem("agents:theme", "light");
    await vi.runAllTimersAsync();
    expect(world.state.writes).toEqual([
      ["agents:theme", "light"],
      ["agents:sidebar:lines", "3"],
      ["agents:sidebar:lines", null],
    ]);
  });

  it("waits for more of a draft before writing it", async () => {
    vi.useFakeTimers();
    const world = backend();
    await start(world, {
      delayOf: (key: string) => (key.includes("draft") ? 500 : 0),
    });
    for (const text of ["H", "He", "Hello"]) {
      frameStorage.setItem("agents:composer-draft:v1:t1", text);
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(world.state.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(world.state.writes).toEqual([
      ["agents:composer-draft:v1:t1", "Hello"],
    ]);
  });

  it("sends what waits at once when flushed, so that it leaves as the page goes", async () => {
    vi.useFakeTimers();
    const world = backend();
    await start(world, { delayOf: () => 600 });
    // Sooner than its wait (K24): sent as any write is.
    frameStorage.setItem("agents:composer-draft:v1:t1", "Sent");
    flushFrameStorage();
    // The page going (`pagehide`): sent so that it still leaves after the page has gone.
    frameStorage.setItem("agents:composer-draft:v1:t2", "Typed a moment ago");
    flushFrameStorage({ keepalive: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(world.state.writes).toEqual([
      ["agents:composer-draft:v1:t1", "Sent"],
      ["agents:composer-draft:v1:t2", "Typed a moment ago"],
    ]);
    expect(world.state.keepalive).toEqual([false, true]);
  });

  it("keeps the page's own items to itself", async () => {
    vi.useFakeTimers();
    const world = backend();
    await start(world);
    frameStorage.setItem("agents:image-sizes:v1", "{}");
    frameStorage.setItem("agents:hidden-pause-ms", "5");
    await vi.runAllTimersAsync();
    expect(world.state.writes).toEqual([]);
  });

  it("takes what another page kept, and says so", async () => {
    vi.useFakeTimers();
    const world = backend({ "agents:theme": "dark" });
    const changed = vi.fn();
    await start(world, { changed });
    world.state.another("agents:theme", "light");
    world.state.another("agents:sidebar:lines", "2");
    await vi.runAllTimersAsync();
    expect(frameStorage.getItem("agents:theme")).toBe("light");
    expect(frameStorage.getItem("agents:sidebar:lines")).toBe("2");
    world.state.another("agents:theme", null);
    await vi.runAllTimersAsync();
    expect(frameStorage.getItem("agents:theme")).toBeNull();
    expect(changed.mock.calls).toEqual([
      ["agents:theme", "dark", "light"],
      ["agents:sidebar:lines", null, "2"],
      ["agents:theme", "light", null],
    ]);
    // Nothing of it was written back.
    expect(world.state.writes).toEqual([]);
  });

  it("does not take its own write back, nor another page's older value while it writes", async () => {
    vi.useFakeTimers();
    const world = backend();
    const changed = vi.fn();
    await start(world, { changed });
    world.state.holding = true;
    frameStorage.setItem("agents:composer-draft:v1:t1", "mine");
    await vi.runAllTimersAsync();
    // Another page's write lands while this page's is on its way, and this page types more.
    world.state.another("agents:composer-draft:v1:t1", "theirs");
    frameStorage.setItem("agents:composer-draft:v1:t1", "mine, and more");
    world.state.holding = false;
    world.state.answer();
    await vi.runAllTimersAsync();
    expect(frameStorage.getItem("agents:composer-draft:v1:t1")).toBe(
      "mine, and more",
    );
    expect(world.state.kept.get("agents:composer-draft:v1:t1")?.value).toBe(
      "mine, and more",
    );
    expect(changed).not.toHaveBeenCalled();
  });

  it("holds a change made before the first read came back, and sends it after", async () => {
    vi.useFakeTimers();
    const world = backend({ "agents:theme": "dark" });
    world.state.away = true;
    await start(world);
    // The backend was away: nothing came back, and the page goes on with what it has.
    frameStorage.setItem("agents:theme", "light");
    await vi.advanceTimersByTimeAsync(100);
    expect(world.state.writes).toEqual([]);
    world.state.away = false;
    await vi.runAllTimersAsync();
    expect(frameStorage.getItem("agents:theme")).toBe("light");
    expect(world.state.writes).toEqual([["agents:theme", "light"]]);
  });

  it("says a refusal once, in the backend's words, and keeps the page's value", async () => {
    vi.useFakeTimers();
    const world = backend();
    const refused = vi.fn();
    await start(world, { refused });
    world.state.refuse = "A value may be at most 256 KB.";
    frameStorage.setItem("agents:composer-draft:v1:t1", "x".repeat(10));
    await vi.runAllTimersAsync();
    frameStorage.setItem("agents:composer-draft:v1:t1", "x".repeat(11));
    await vi.runAllTimersAsync();
    expect(refused).toHaveBeenCalledTimes(1);
    expect(refused.mock.calls[0]![1]).toMatchObject({
      message: "A value may be at most 256 KB.",
    });
    expect(frameStorage.getItem("agents:composer-draft:v1:t1")).toBe(
      "x".repeat(11),
    );
  });

  it("reads everything again when the topic was heard again after a break", async () => {
    vi.useFakeTimers();
    const world = backend();
    await start(world);
    world.state.close();
    // Kept while nothing was heard.
    world.state.kept.set("agents:theme", {
      key: "agents:theme",
      value: "dark",
      revision: 9,
    });
    await vi.runAllTimersAsync();
    expect(frameStorage.getItem("agents:theme")).toBe("dark");
  });
});
