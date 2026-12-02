import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  startBackgroundActivityReporter,
  wasRecentlyInteracted,
} from "./backgroundActivityReporter.ts";

describe("wasRecentlyInteracted", () => {
  it("expires interaction independently of window focus", () => {
    expect(wasRecentlyInteracted(10_000, 55_000)).toBe(true);
    expect(wasRecentlyInteracted(10_000, 55_001)).toBe(false);
  });

  it("rejects future timestamps", () => {
    expect(wasRecentlyInteracted(10_001, 10_000)).toBe(false);
  });
});

describe("startBackgroundActivityReporter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const target = new EventTarget();
    const listeners = {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    };
    vi.stubGlobal("window", listeners);
    vi.stubGlobal("document", { ...listeners, visibilityState: "visible", hasFocus: () => true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // As when the gateway is not reached for one report.
  it("keeps reporting after a report fails, and says whether the tab is seen and focused", async () => {
    const said: boolean[] = [];
    const stop = startBackgroundActivityReporter((looking) => {
      said.push(looking);
      return said.length === 1 ? Promise.reject(new Error("not reached")) : Promise.resolve();
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(said).toEqual([true]);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(said).toEqual([true, true]);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(said).toEqual([true, true]);
  });
});
