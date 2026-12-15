import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createTestRig, firstText } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const ERAS = ["modern", "legacy"] as const;
const discoverResponseSchema = z.looseObject({
  result: z.looseObject({
    instructions: z.string().optional(),
  }),
});

function interceptDiscover(
  rigInstance: TestRig,
  slug: string,
  override: () => { instructions: string | undefined; ttlMs?: number },
): { probes: () => number; pauseNext: () => { release: () => void } } {
  const server = rigInstance.servers[slug];
  if (server === undefined) throw new Error(`Missing server ${slug}`);
  const original = server.fetch;
  let count = 0;
  let gate: Promise<void> | null = null;
  server.fetch = async (resource, init) => {
    const request = new Request(resource, init);
    const response = await original(request);
    if (request.headers.get("mcp-method") !== "server/discover")
      return response;
    count += 1;
    if (gate !== null) {
      const wait = gate;
      gate = null;
      await wait;
    }
    const body = discoverResponseSchema.parse(await response.json());
    const next = override();
    const { instructions: _dropped, ...rest } = body.result;
    return Response.json(
      {
        ...body,
        result: {
          ...rest,
          ...(next.ttlMs === undefined ? {} : { ttlMs: next.ttlMs }),
          ...(next.instructions === undefined
            ? {}
            : { instructions: next.instructions }),
        },
      },
      { headers: response.headers },
    );
  };
  return {
    probes: () => count,
    pauseNext: () => {
      let release = (): void => undefined;
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { release };
    },
  };
}

describe("gateway server instructions", () => {
  describe.each(
    ERAS.flatMap((client) => ERAS.map((server) => ({ client, server }))),
  )("$client client, $server server, aggregate", ({ client: era, server }) => {
    it("merges attributed upstream instructions alongside bb's naming preamble", async () => {
      rig = createTestRig({ servers: { zeta: server, alpha: server } });
      const client = await rig.connect({ era, view: { kind: "aggregate" } });
      const instructions = client.getInstructions() ?? "";
      expect(instructions).toContain(
        "Tools, resources and prompts from the MCP servers connected to bb.",
      );
      expect(instructions).toContain(
        "## alpha (alpha server)\nInstructions of alpha.",
      );
      expect(instructions).toContain(
        "## zeta (zeta server)\nInstructions of zeta.",
      );
      expect(instructions.indexOf("## alpha (alpha server)")).toBeLessThan(
        instructions.indexOf("## zeta (zeta server)"),
      );
    });
  });

  it("skips unreachable connections and caps oversized instructions", async () => {
    rig = createTestRig({
      servers: { good: "modern", broken: "modern", huge: "modern" },
    });
    const broken = rig.servers.broken;
    if (broken === undefined) throw new Error("Missing broken server");
    broken.fetch = () => Promise.reject(new Error("connection refused"));
    interceptDiscover(rig, "huge", () => ({
      instructions: "x".repeat(10_000),
      ttlMs: 60_000,
    }));
    const client = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
    });
    const instructions = client.getInstructions() ?? "";
    expect(instructions).toContain(
      "## good (good server)\nInstructions of good.",
    );
    expect(instructions).not.toContain("broken");
    expect(instructions).toContain("## huge (huge server)\n");
    expect(instructions.length).toBeLessThanOrEqual(16_384);
    expect(instructions).toContain("...");
  });

  it("returns only the preamble when no visible connection has instructions", async () => {
    rig = createTestRig({ servers: { silent: "modern" } });
    interceptDiscover(rig, "silent", () => ({
      instructions: undefined,
      ttlMs: 60_000,
    }));
    const client = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
    });
    expect(client.getInstructions()).toBe(
      "Tools, resources and prompts from the MCP servers connected to bb. Each tool and prompt name starts with its connection's short name, and each resource address names its connection.",
    );
  });

  describe.each(ERAS)(
    "%s client refreshes expired modern discovery instructions",
    (era) => {
      it("re-probes on zero TTL for one-connection view and clears removed instructions", async () => {
        rig = createTestRig({ servers: { lake: "modern" } });
        let current: string | undefined = "First revision";
        const spy = interceptDiscover(rig, "lake", () => ({
          instructions: current,
          ttlMs: 0,
        }));
        const view = { kind: "connection", slug: "lake" } as const;

        const first = await rig.connect({ era, view });
        expect(first.getInstructions()).toBe("First revision");
        expect(spy.probes()).toBe(1);

        const called = await first.callTool({
          name: "echo",
          arguments: { text: "ping" },
        });
        expect(firstText(called)).toBe("echo(modern): ping");
        expect(spy.probes()).toBe(1);

        current = "Second revision";
        const second = await rig.connect({ era, view });
        expect(second.getInstructions()).toBe("Second revision");
        expect(spy.probes()).toBe(2);

        current = undefined;
        const third = await rig.connect({ era, view });
        expect(third.getInstructions()).toBeUndefined();
        expect(spy.probes()).toBe(3);
      });

      it("honors positive ttlMs until expiry and refreshes aggregate instructions", async () => {
        let clock = 1_000;
        rig = createTestRig({
          servers: { lake: "modern" },
          gateway: { now: () => clock },
        });
        let current = "Version 1";
        const spy = interceptDiscover(rig, "lake", () => ({
          instructions: current,
          ttlMs: 30_000,
        }));

        const first = await rig.connect({ era, view: { kind: "aggregate" } });
        expect(first.getInstructions()).toContain(
          "## lake (lake server)\nVersion 1",
        );
        expect(spy.probes()).toBe(1);

        current = "Version 2";
        clock += 10_000;
        const cached = await rig.connect({ era, view: { kind: "aggregate" } });
        expect(cached.getInstructions()).toContain(
          "## lake (lake server)\nVersion 1",
        );
        expect(spy.probes()).toBe(1);

        clock += 20_000;
        const refreshed = await rig.connect({
          era,
          view: { kind: "aggregate" },
        });
        expect(refreshed.getInstructions()).toContain(
          "## lake (lake server)\nVersion 2",
        );
        expect(spy.probes()).toBe(2);
      });
    },
  );

  it("coalesces concurrent refreshes of expired discovery", async () => {
    rig = createTestRig({ servers: { lake: "modern" } });
    let current = "Initial";
    const spy = interceptDiscover(rig, "lake", () => ({
      instructions: current,
      ttlMs: 0,
    }));
    const view = { kind: "connection", slug: "lake" } as const;

    const first = await rig.connect({ era: "modern", view });
    expect(first.getInstructions()).toBe("Initial");
    expect(spy.probes()).toBe(1);

    current = "Coalesced";
    const paused = spy.pauseNext();
    const pending = Promise.all([
      rig.connect({ era: "modern", view }),
      rig.connect({ era: "legacy", view }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    paused.release();
    const [modernClient, legacyClient] = await pending;
    expect(modernClient.getInstructions()).toBe("Coalesced");
    expect(legacyClient.getInstructions()).toBe("Coalesced");
    expect(spy.probes()).toBe(2);
  });

  it("keeps the last instructions when a discovery refresh fails", async () => {
    rig = createTestRig({ servers: { lake: "modern" } });
    let failing = false;
    let current = "Before outage";
    interceptDiscover(rig, "lake", () => {
      if (failing) throw new Error("discovery unavailable");
      return { instructions: current, ttlMs: 0 };
    });
    const view = { kind: "connection", slug: "lake" } as const;

    const first = await rig.connect({ era: "modern", view });
    expect(first.getInstructions()).toBe("Before outage");

    failing = true;
    const during = await rig.connect({ era: "modern", view });
    expect(during.getInstructions()).toBe("Before outage");
    const aggregate = await rig.connect({
      era: "legacy",
      view: { kind: "aggregate" },
    });
    expect(aggregate.getInstructions()).toContain(
      "## lake (lake server)\nBefore outage",
    );

    failing = false;
    current = "After outage";
    const after = await rig.connect({ era: "modern", view });
    expect(after.getInstructions()).toBe("After outage");
  });

  it("does not re-initialize a legacy upstream on subsequent handshakes", async () => {
    rig = createTestRig({ servers: { old: "legacy" } });
    const oldServer = rig.servers.old;
    if (oldServer === undefined) throw new Error("Missing old server");
    const view = { kind: "connection", slug: "old" } as const;

    const first = await rig.connect({ era: "legacy", view });
    expect(first.getInstructions()).toBe("Instructions of old.");
    const second = await rig.connect({ era: "modern", view });
    expect(second.getInstructions()).toBe("Instructions of old.");

    const initializations = oldServer.received.filter(
      (entry) => entry.rpcMethod === "initialize",
    );
    expect(initializations).toHaveLength(1);
  });
});
