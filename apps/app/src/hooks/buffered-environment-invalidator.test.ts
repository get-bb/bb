import { afterEach, describe, expect, it, vi } from "vitest";
import { createBufferedEnvironmentInvalidator } from "./buffered-environment-invalidator";

describe("createBufferedEnvironmentInvalidator", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels pending flushes during dispose", () => {
    vi.useFakeTimers();
    const flushChangedEnvironmentIds = vi.fn();
    const invalidator = createBufferedEnvironmentInvalidator({
      debounceMs: 100,
      flushChangedEnvironmentIds,
      maxWaitMs: 250,
    });

    invalidator.markChanged("env-1", ["work-status-changed"]);
    invalidator.dispose();
    vi.runAllTimers();

    expect(flushChangedEnvironmentIds).not.toHaveBeenCalled();
  });
});
