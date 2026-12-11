import { afterEach, describe, expect, it } from "vitest";
import type { OAuthConnection } from "./manager.js";
import { createSignInWatch } from "./watch.js";
import type { SignInWatch } from "./watch.js";

const NOTES: OAuthConnection = {
  id: "mcpc_notes",
  slug: "notes",
  name: "Notes",
  url: "http://notes.test/mcp",
};
const DOCS: OAuthConnection = { ...NOTES, id: "mcpc_docs", slug: "docs" };

const watches: SignInWatch[] = [];
afterEach(() => {
  for (const watch of watches.splice(0)) watch.close();
});

function world(
  endNext: OAuthConnection[] = [],
  reachable: (threadId: string) => Promise<boolean> = async () => true,
) {
  const clock = { now: 1_800_000_000_000 };
  const plans: { renews: string[]; aheadMs: number }[] = [];
  const ended: { slug: string; threads: string[] }[] = [];
  let pending = endNext;
  const watch = createSignInWatch({
    oauth: {
      renewDue: async (connections, plan) => {
        plans.push({
          renews: connections
            .filter((connection) => plan.renews(connection.id))
            .map((connection) => connection.slug),
          aheadMs: plan.aheadMs,
        });
        const due = pending;
        pending = [];
        return due;
      },
    },
    connections: () => [NOTES, DOCS],
    ended: (connection, threads) =>
      ended.push({ slug: connection.slug, threads }),
    reachable: (threadId) => reachable(threadId),
    log: () => undefined,
    now: () => clock.now,
    intervalMs: 60_000,
    windowMs: 3_600_000,
  });
  watches.push(watch);
  return {
    clock,
    plans,
    ended,
    watch,
    end: (next: OAuthConnection[]) => {
      pending = next;
    },
  };
}

describe("watching sign-ins in the background", () => {
  it("renews only connections a thread used lately, a little ahead of the next look", async () => {
    const made = world();
    await made.watch.check();
    made.watch.used("thr_a", NOTES.id);
    await made.watch.check();
    made.clock.now += 3_600_001;
    await made.watch.check();
    expect(made.plans).toEqual([
      { renews: [], aheadMs: 120_000 },
      { renews: ["notes"], aheadMs: 120_000 },
      { renews: [], aheadMs: 120_000 },
    ]);
  });

  it("names the threads that used a connection whose sign-in ended, once", async () => {
    const made = world();
    made.watch.used("thr_a", NOTES.id);
    made.watch.used("thr_b", NOTES.id);
    made.watch.used("thr_c", DOCS.id);
    made.watch.used("thr_gone", NOTES.id);
    made.watch.forgetThread("thr_gone");
    made.end([NOTES]);
    await made.watch.check();
    await made.watch.check();
    expect(made.ended).toEqual([
      { slug: "notes", threads: ["thr_a", "thr_b"] },
    ]);
  });

  it("asks again whether each thread can still use the connection before naming it", async () => {
    const asked: string[] = [];
    const made = world([NOTES], async (threadId) => {
      asked.push(threadId);
      if (threadId === "thr_broken") throw new Error("no such thread");
      return threadId === "thr_on";
    });
    for (const threadId of ["thr_on", "thr_off", "thr_archived", "thr_broken"])
      made.watch.used(threadId, NOTES.id);
    await made.watch.check();
    expect(asked).toEqual(["thr_on", "thr_off", "thr_archived", "thr_broken"]);
    expect(made.ended).toEqual([{ slug: "notes", threads: ["thr_on"] }]);
  });

  it("looks once at a time", async () => {
    const made = world([NOTES]);
    await Promise.all([made.watch.check(), made.watch.check()]);
    expect(made.plans).toHaveLength(1);
    expect(made.ended).toEqual([{ slug: "notes", threads: [] }]);
  });
});
