// How Machines' page follows the member's computers: a follow that fails is tried again, and the
// list is read again when the page is shown, not only on focus.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { followFresh, LAST_RETRY_MS, type Seen } from "../src/page/follow.ts";

function page(shown = true) {
  const listeners = {
    focus: new Set<() => void>(),
    shown: new Set<() => void>(),
  };
  const seen: Seen = {
    visible: () => shown,
    on(event, then) {
      listeners[event].add(then);
      return () => void listeners[event].delete(then);
    },
  };
  return {
    seen,
    hide: () => void (shown = false),
    show: () => {
      shown = true;
      for (const then of listeners.shown) then();
    },
    focus: () => {
      for (const then of listeners.focus) then();
    },
  };
}

/** A topic whose subscribe fails the first `failures` times. */
function topic(failures: number) {
  let tries = 0;
  const stopped: number[] = [];
  let changed = () => {};
  return {
    tries: () => tries,
    stopped,
    change: () => changed(),
    subscribe: (onChange: () => void) => {
      tries += 1;
      if (tries <= failures)
        return Promise.reject(new Error("the platform is away"));
      changed = onChange;
      const one = tries;
      return Promise.resolve(() => void stopped.push(one));
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Machines' page follows the member's computers", () => {
  test("a first subscribe that fails is tried again, backing off, and then followed", async () => {
    const computers = topic(4);
    const reads: number[] = [];
    const stop = followFresh({
      subscribe: computers.subscribe,
      reload: () => void reads.push(Date.now()),
      page: page().seen,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(computers.tries()).toBe(1);
    // 0.5 s, 1 s, 2 s, then followed: four tries failed, the fifth holds.
    await vi.advanceTimersByTimeAsync(500);
    expect(computers.tries()).toBe(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(computers.tries()).toBe(3);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(computers.tries()).toBe(4);
    await vi.advanceTimersByTimeAsync(LAST_RETRY_MS);
    expect(computers.tries()).toBe(5);
    // Read once the follow is there, and again on each change.
    expect(reads).toHaveLength(1);
    computers.change();
    expect(reads).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(computers.tries()).toBe(5);
    stop();
    expect(computers.stopped).toEqual([5]);
  });

  test("never waits more than a few seconds between tries", async () => {
    const computers = topic(20);
    const stop = followFresh({
      subscribe: computers.subscribe,
      reload: () => {},
      page: page().seen,
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10_000);
    const tries = computers.tries();
    await vi.advanceTimersByTimeAsync(LAST_RETRY_MS);
    expect(computers.tries()).toBe(tries + 1);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(computers.tries()).toBe(tries + 1);
  });

  test("reads the list again when the page is shown, and tries a failed follow then", async () => {
    const computers = topic(1);
    const view = page(false);
    let reads = 0;
    const stop = followFresh({
      subscribe: computers.subscribe,
      reload: () => void (reads += 1),
      page: view.seen,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    // Hidden: not tried again on a clock.
    expect(computers.tries()).toBe(1);
    view.show();
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(computers.tries()).toBe(2);
    expect(reads).toBe(2);
    view.hide();
    view.show();
    expect(reads).toBe(3);
    view.focus();
    expect(reads).toBe(4);
    stop();
  });
});
