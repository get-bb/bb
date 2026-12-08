import { describe, expect, it } from "vitest";
import { mapFilesConcurrently } from "../src/index.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("mapFilesConcurrently", () => {
  it("returns results in input order when work finishes out of order", async () => {
    const items = Array.from({ length: 40 }, (_, index) => index);
    const results = await mapFilesConcurrently(items, async (item) => {
      await new Promise((resolve) => setTimeout(resolve, (40 - item) % 7));
      return item * 2;
    });
    expect(results).toEqual(items.map((item) => item * 2));
  });

  it("runs at most 16 items at a time", async () => {
    let running = 0;
    let peak = 0;
    await mapFilesConcurrently(
      Array.from({ length: 100 }, (_, index) => index),
      async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running -= 1;
      },
    );
    expect(peak).toBe(16);
  });

  it("reports the earliest failing item when several fail out of order", async () => {
    await expect(
      mapFilesConcurrently([0, 1, 2], async (item) => {
        await new Promise((resolve) => setTimeout(resolve, 10 - item * 5));
        if (item > 0) throw new Error(`item ${item} failed`);
      }),
    ).rejects.toThrow("item 1 failed");
  });

  it("starts no new work after a failure and settles in-flight work before rejecting", async () => {
    const release = deferred();
    const started: number[] = [];
    let settled = 0;
    const run = mapFilesConcurrently(
      Array.from({ length: 100 }, (_, index) => index),
      async (item) => {
        started.push(item);
        if (item === 0) throw new Error("disk full");
        await release.promise;
        settled += 1;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    release.resolve();
    await expect(run).rejects.toThrow("disk full");
    expect(started).toHaveLength(16);
    expect(settled).toBe(15);
  });
});
