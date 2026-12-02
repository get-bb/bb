// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { planTopDownReveal, useTopDownReveal } from "./top-down-reveal";

afterEach(() => {
  vi.useRealTimers();
});

const NONE: ReadonlySet<string> = new Set();

describe("planTopDownReveal", () => {
  it("shows a loading section but holds every section below it", () => {
    expect(
      planTopDownReveal(
        [
          { key: "a", ready: true },
          { key: "b", ready: false },
          { key: "c", ready: true },
          { key: "d", ready: true },
        ],
        { shown: NONE, expired: NONE },
      ),
    ).toEqual([true, true, false, false]);
  });

  it("lets later sections through once a slow section's deadline expires", () => {
    expect(
      planTopDownReveal(
        [
          { key: "a", ready: false },
          { key: "b", ready: true },
        ],
        { shown: NONE, expired: new Set(["a"]) },
      ),
    ).toEqual([true, true]);
  });

  it("keeps a section that has appeared even if a section above starts loading again", () => {
    expect(
      planTopDownReveal(
        [
          { key: "a", ready: false },
          { key: "b", ready: true },
        ],
        { shown: new Set(["b"]), expired: NONE },
      ),
    ).toEqual([true, true]);
  });
});

describe("useTopDownReveal", () => {
  it("starts a section's deadline when that section appears, not when the page mounts", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ firstReady }: { firstReady: boolean }) =>
        useTopDownReveal(
          [
            { key: "first", ready: firstReady },
            { key: "second", ready: false },
            { key: "third", ready: true },
          ],
          1_000,
        ),
      { initialProps: { firstReady: false } },
    );
    act(() => {
      vi.advanceTimersByTime(800);
    });
    rerender({ firstReady: true });
    expect(result.current).toEqual([true, true, false]);
    act(() => {
      vi.advanceTimersByTime(800);
    });
    expect(result.current).toEqual([true, true, false]);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(result.current).toEqual([true, true, true]);
  });

  it("opens the sections below a slow section when its deadline passes", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() =>
      useTopDownReveal(
        [
          { key: "slow", ready: false },
          { key: "next", ready: true },
        ],
        1_000,
      ),
    );
    expect(result.current).toEqual([true, false]);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current).toEqual([true, true]);
  });
});
