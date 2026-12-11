import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCatalogRefresh,
  type CatalogRefreshResult,
} from "./catalog-refresh.js";

afterEach(() => {
  vi.useRealTimers();
});

const NOTHING: CatalogRefreshResult = { changed: false, errors: new Map() };

describe("model list refresh", () => {
  it("runs at once, folds requests made while running into one more run, and tells pickers only on change", async () => {
    const results: CatalogRefreshResult[] = [
      { changed: true, errors: new Map() },
      NOTHING,
    ];
    let runs = 0;
    let release: () => void = () => {};
    const changed = vi.fn();
    const refresh = createCatalogRefresh({
      refresh: async () => {
        runs += 1;
        if (runs === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return results[runs - 1] ?? NOTHING;
      },
      changed,
      log: () => {},
      everyMs: 60_000,
    });
    refresh.request();
    refresh.request();
    release();
    await refresh.settled();
    refresh.dispose();

    expect(runs).toBe(2);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("logs each provider that failed and runs again on its timer", async () => {
    vi.useFakeTimers();
    const log = vi.fn();
    let runs = 0;
    const refresh = createCatalogRefresh({
      refresh: async () => {
        runs += 1;
        return {
          changed: false,
          errors: new Map([["openai-codex", new Error("503")]]),
        };
      },
      changed: () => {},
      log,
      everyMs: 60_000,
    });
    await refresh.settled();
    await vi.advanceTimersByTimeAsync(60_000);
    await refresh.settled();
    refresh.dispose();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(runs).toBe(2);
    expect(log).toHaveBeenCalledWith(
      "the model list of openai-codex was not refreshed",
      expect.any(Error),
    );
  });
});
