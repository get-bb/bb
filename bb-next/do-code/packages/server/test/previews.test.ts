import { describe, expect, it } from "vitest";
import { PREVIEW_USE_EVERY_MS, seldom, servePreview, type Preview } from "../src/index.ts";

const ID = "a".repeat(26);
const preview: Preview = {
  previewId: ID,
  threadId: "thread-1",
  machineId: "machine-1",
  machine: "sandbox",
  port: 5173,
  url: `http://${ID}.localhost/`,
  expiresAt: Number.MAX_SAFE_INTEGER,
};

/** Preview serving with a machine that answers (or does not), and a clock the test moves. */
function served(answers: () => boolean = () => true) {
  let clock = 1_000_000;
  const told: { threadId: string; machineId: string; at: number }[] = [];
  const lookedAt = seldom(PREVIEW_USE_EVERY_MS, () => clock);
  const deps = {
    address: { host: "localhost", scheme: "http" as const },
    store: { use: async (id: string) => (id === ID ? preview : undefined) } as never,
    computers: {
      get: () => ({
        fetch: async () =>
          answers()
            ? new Response("hello", {
                headers: {
                  "x-tunnel": encodeURIComponent(JSON.stringify({ status: 200, headers: [] })),
                },
              })
            : Response.json({ error: "The machine is not connected" }, { status: 503 }),
      }),
    } as never,
    now: () => clock,
    used: (one: Preview) => {
      if (lookedAt(`${one.threadId}\n${one.machineId}`)) {
        told.push({ threadId: one.threadId, machineId: one.machineId, at: clock });
      }
    },
  };
  return {
    told,
    pass: (ms: number) => void (clock += ms),
    ask: (path = "/") => servePreview(new Request(`http://${ID}.localhost${path}`), deps),
  };
}

describe("a request to a preview as use of the machine behind it", () => {
  it("says the machine was used when it answered, once for a burst and again past the interval", async () => {
    const { told, pass, ask } = served();
    for (let i = 0; i < 25; i++) {
      expect((await ask(`/asset-${i}.js`))?.status).toBe(200);
      pass(100);
    }
    expect(told).toEqual([{ threadId: "thread-1", machineId: "machine-1", at: 1_000_000 }]);

    pass(PREVIEW_USE_EVERY_MS);
    await ask();
    await ask();
    expect(told).toHaveLength(2);
    expect(told[1]!.at).toBeGreaterThanOrEqual(1_000_000 + PREVIEW_USE_EVERY_MS);
  });

  it("says nothing of a machine that did not answer, or of an address that is no preview", async () => {
    const { told, ask } = served(() => false);
    expect((await ask())?.status).toBe(503);
    expect(told).toEqual([]);
    const elsewhere = served();
    expect(
      await servePreview(new Request("http://localhost/"), {
        address: { host: "localhost", scheme: "http" },
        store: {} as never,
        computers: {} as never,
        now: () => 0,
        used: () => elsewhere.told.push({ threadId: "", machineId: "", at: 0 }),
      }),
    ).toBeUndefined();
    expect(elsewhere.told).toEqual([]);
  });

  it("keeps each key's own time, and lets one through again when the clock went back", () => {
    let clock = 50_000;
    const pass = seldom(1_000, () => clock);
    expect([pass("a"), pass("a"), pass("b")]).toEqual([true, false, true]);
    clock += 999;
    expect(pass("a")).toBe(false);
    clock += 1;
    expect(pass("a")).toBe(true);
    clock -= 10_000;
    expect(pass("a")).toBe(true);
  });
});
