import { afterEach, expect, it, vi } from "vitest";
import { waitForJob } from "../src/job-wait.js";

afterEach(() => {
  vi.useRealTimers();
});

const base = {
  job: null,
  isActive: (state: string) => state === "running",
  intervalMs: 1000,
};

it.each(["before", "in flight", "in callback"])(
  "stops polling on cancellation %s",
  async (when) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const reason = new TypeError("cancelled");
    const cancel = () => controller.abort(reason);
    if (when === "before") cancel();
    const read = vi.fn(async () => {
      if (when === "in flight") {
        cancel();
        throw reason;
      }
      return "running";
    });
    const wait = waitForJob({
      ...base,
      read,
      signal: controller.signal,
      onJob: cancel,
    });
    const settled = vi.fn();
    void wait.then(settled, settled);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledWith(reason);
    expect(read).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("reports an observer error instead of treating it as a dropped request", async () => {
  vi.useFakeTimers();
  const error = new TypeError("invalid progress value");
  const read = vi.fn(async () => "completed");
  const wait = waitForJob({
    ...base,
    read,
    onJob: () => {
      throw error;
    },
  });
  await expect(wait).rejects.toBe(error);
  expect(read).toHaveBeenCalledTimes(1);
});
