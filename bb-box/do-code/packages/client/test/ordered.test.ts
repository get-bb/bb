import { describe, expect, it } from "vitest";
import { createOrderedWrites } from "../src/panels/ordered.ts";

describe("a terminal's writes", () => {
  it("arrive in the order made though each send takes its own time, joined while one is on its way", async () => {
    const write = createOrderedWrites();
    const arrived: string[] = [];
    // The first sends are the slowest: sent side by side they would arrive last.
    const send = (data: string) =>
      new Promise<void>((resolve) =>
        setTimeout(
          () => {
            arrived.push(data);
            resolve();
          },
          Math.max(0, 12 - arrived.length * 4),
        ),
      );
    await Promise.all([..."echo hello\n"].map((key) => write("t1", key, send)));
    expect(arrived.join("")).toBe("echo hello\n");
    // One send at a time: the first key alone, then what was typed meanwhile as one.
    expect(arrived).toEqual(["e", "cho hello\n"]);
  });

  it("are kept apart by terminal, and one that fails fails only those who wrote it", async () => {
    const write = createOrderedWrites();
    const arrived: string[] = [];
    const ok = async (data: string) => void arrived.push(data);
    const broken = async () => Promise.reject(new Error("gone"));
    const results = await Promise.allSettled([
      write("a", "1", ok),
      write("b", "x", broken),
      write("a", "2", ok),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "rejected",
      "fulfilled",
    ]);
    expect(arrived.join("")).toBe("12");
    // A terminal whose write failed takes the next one.
    await write("b", "y", ok);
    expect(arrived.join("")).toBe("12y");
  });
});
