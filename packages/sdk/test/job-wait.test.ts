import { expect, it, vi } from "vitest";
import { waitForJob } from "../src/job-wait.js";

it.each(["running", "completed"])(
  "retries a transient read but never replays a failing %s observer",
  async (state) => {
    const failure = new TypeError("Observer refused");
    const read = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new TypeError("Network unreachable"))
      .mockResolvedValueOnce(state)
      .mockResolvedValue("completed");
    const onJob = vi.fn().mockImplementationOnce(() => {
      throw failure;
    });
    await expect(
      waitForJob({
        job: null,
        intervalMs: 1,
        read,
        isActive: (job) => job === "running",
        onJob,
      }),
    ).rejects.toBe(failure);
    expect(read).toHaveBeenCalledTimes(2);
    expect(onJob).toHaveBeenCalledExactlyOnceWith(state);
  },
);

it("does not poll again if the reader cancels while receiving progress", async () => {
  const abort = new AbortController();
  const reason = new Error("Stopped");
  const read = vi
    .fn()
    .mockResolvedValueOnce("running")
    .mockResolvedValue("completed");
  await expect(
    waitForJob({
      job: null,
      signal: abort.signal,
      intervalMs: 1,
      read,
      isActive: (job) => job === "running",
      onJob: () => abort.abort(reason),
    }),
  ).rejects.toBe(reason);
  expect(read).toHaveBeenCalledTimes(1);
});
