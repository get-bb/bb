import { afterEach, expect, it, vi } from "vitest";
import { fetchHostStatus } from "./api-host-daemon";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("aborts a stalled status request after 800 ms and clears the timer", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("aborted")),
        );
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const result = fetchHostStatus(38887);
  await vi.advanceTimersByTimeAsync(800);
  await expect(result).resolves.toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("clears the timeout when the status request finishes", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 503 })),
  );
  await expect(fetchHostStatus(38887)).resolves.toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});
