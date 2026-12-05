import { describe, expect, it } from "vite-plus/test";

import { computersSeen, FIRST_RETRY_MS, LAST_RETRY_MS } from "./computers";

type Handlers = { changed(machine: string): void; gone(): void };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the person's computers, as Machines tells of them", () => {
  it("moves the count when one changed, was removed, events were missed, and once followed", async () => {
    let told: Handlers | undefined;
    const seen = computersSeen(async (handlers) => {
      told = handlers;
      return () => {};
    });
    let heard = 0;
    seen.subscribe(() => heard++);
    await settle();
    // Once followed: a change between the card's first read and the follow is not lost.
    expect([seen.now(), heard]).toEqual([1, 1]);
    told!.changed("lab"); // renamed, no longer shared, made read-only, or removed
    told!.gone();
    expect([seen.now(), heard]).toEqual([3, 3]);
  });

  it("follows once for every reader", async () => {
    let follows = 0;
    const seen = computersSeen(async () => {
      follows++;
      return () => {};
    });
    seen.subscribe(() => {});
    const stop = seen.subscribe(() => {});
    stop();
    seen.subscribe(() => {});
    await settle();
    expect(follows).toBe(1);
  });

  it("tries a follow that failed again, a little later each time; none where Machines is not", async () => {
    const waits: number[] = [];
    const later: Array<() => void> = [];
    let tries = 0;
    const seen = computersSeen(
      async () => {
        tries++;
        if (tries <= 5) throw new Error("Not reached.");
        return () => {};
      },
      (then, ms) => {
        waits.push(ms);
        later.push(then);
      },
    );
    seen.subscribe(() => {});
    for (let i = 0; i < 5; i++) {
      await settle();
      later.shift()!();
    }
    await settle();
    expect(waits).toEqual([
      FIRST_RETRY_MS,
      1_000,
      2_000,
      LAST_RETRY_MS,
      LAST_RETRY_MS,
    ]);
    expect([tries, seen.now()]).toEqual([6, 1]);

    const none = computersSeen(async () => undefined);
    none.subscribe(() => {});
    await settle();
    expect(none.now()).toBe(0);
  });
});
