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
        { shown: NONE, expired: false },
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
        { shown: NONE, expired: true },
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
        { shown: new Set(["b"]), expired: false },
      ),
    ).toEqual([true, true]);
  });
});

describe("useTopDownReveal", () => {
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
