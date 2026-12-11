import { afterEach, describe, expect, it } from "vitest";
import { EVERYWHERE } from "./access.js";
import { connectionsLine } from "./agent-tools.js";
import type { CatalogTool } from "./engine/gateway.js";
import { createToolSnapshots, projectTools } from "./projected.js";
import { createTestRig } from "./testing/harness.js";
import type { TestRig } from "./testing/harness.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

function tool(
  slug: string,
  name: string,
  extra: { enabled?: boolean; description?: string } = {},
): CatalogTool {
  return {
    name: `${slug}__${name}`,
    connection: { id: `mcpc_${slug}`, slug, name: `${slug} server` },
    tool: {
      name,
      description: extra.description ?? `Does ${name}.`,
      inputSchema: { type: "object", properties: {} },
    },
    enabled: extra.enabled ?? true,
  };
}

const LIMITS = {
  toolsPerConnection: 3,
  tools: 4,
  bytes: 10_000,
  namespacedTools: 4,
};

describe("projecting a thread's tools", () => {
  it("projects the real catalog of two servers, each tool under its connection", async () => {
    rig = createTestRig({ servers: { one: "modern", two: "legacy" } });
    const { tools } = await rig.gateway.listTools(EVERYWHERE);
    const projection = projectTools(tools, "namespaced");
    expect(projection.onDemand).toEqual([]);
    expect(projection.dropped).toEqual([]);
    expect(projection.tools.map((entry) => entry.name)).toEqual(
      tools.map((entry) => entry.name).sort(),
    );
    const echo = projection.tools.find((entry) => entry.name === "two__echo");
    expect(echo).toMatchObject({
      description: "two server: Echo text back.",
      connection: "two",
      tool: "echo",
      inputSchema: { type: "object" },
    });
  });

  it("lists a connection with many tools only on demand, and leaves out a whole connection that does not fit the thread's budget", () => {
    const projection = projectTools(
      [
        tool("tiny", "c"),
        tool("big", "a"),
        tool("big", "b"),
        tool("big", "c"),
        tool("big", "d"),
        tool("small", "b"),
        tool("small", "a"),
        tool("small", "off", { enabled: false }),
        tool("tiny", "a"),
        tool("tiny", "b"),
        tool("zed", "a"),
      ],
      "listed",
      LIMITS,
    );
    expect(projection.tools.map((entry) => entry.name)).toEqual([
      "small__a",
      "small__b",
      "zed__a",
    ]);
    expect(projection.dropped).toEqual(["big", "tiny"]);
    expect(projection.onDemand).toEqual([
      { connection: "big", count: 4 },
      { connection: "tiny", count: 3 },
    ]);
  });

  it("leaves out a whole connection that does not fit the byte budget, never part of one", () => {
    const long = "x".repeat(600);
    const projection = projectTools(
      [
        tool("docs", "a", { description: long }),
        tool("docs", "b", { description: long }),
        tool("jobs", "a"),
      ],
      "listed",
      { ...LIMITS, toolsPerConnection: 40, tools: 64, bytes: 1_000 },
    );
    expect(projection.tools.map((entry) => entry.name)).toEqual(["jobs__a"]);
    expect(projection.dropped).toEqual(["docs"]);
    expect(projection.onDemand).toEqual([{ connection: "docs", count: 2 }]);
  });

  it("leaves a tool whose name no model accepts to the search tools", () => {
    const projection = projectTools(
      [
        tool("docs", "has space"),
        tool("docs", "x".repeat(70)),
        tool("docs", "ok"),
      ],
      "namespaced",
    );
    expect(projection.tools.map((entry) => entry.name)).toEqual(["docs__ok"]);
    expect(projection.onDemand).toEqual([{ connection: "docs", count: 2 }]);
  });

  it("puts every tool of a big connection into its namespace for code mode", () => {
    const many = Array.from({ length: 50 }, (_, index) =>
      tool("big", `t${String(index).padStart(2, "0")}`),
    );
    const projection = projectTools(many, "namespaced");
    expect(projection.tools).toHaveLength(50);
    expect(projection.onDemand).toEqual([]);
  });

  it("keeps code mode to its tool limit by leaving out whole connections, in name order", () => {
    const entries = [
      tool("cc", "a"),
      tool("bb", "a"),
      tool("aa", "b"),
      tool("bb", "b"),
      tool("aa", "a"),
      tool("bb", "c"),
    ];
    const projection = projectTools(entries, "namespaced", LIMITS);
    expect(projection.tools.map((entry) => entry.name)).toEqual([
      "aa__a",
      "aa__b",
      "cc__a",
    ]);
    expect(projection.dropped).toEqual(["bb"]);
    expect(
      JSON.stringify(
        projectTools([...entries].reverse(), "namespaced", LIMITS),
      ),
    ).toBe(JSON.stringify(projection));
  });
});

describe("the tool snapshot behind a turn", () => {
  it("answers at once, from the last list, and lists again after a change or when old", async () => {
    let clock = 0;
    let calls = 0;
    let tools = [tool("docs", "a")];
    const snapshots = createToolSnapshots({
      list: () => {
        calls += 1;
        return Promise.resolve(tools);
      },
      log: () => undefined,
      now: () => clock,
      ttlMs: 1_000,
    });
    const scope = { threadId: "thr_1", projectId: "proj_1" };
    expect(snapshots.get(scope)).toBeNull();
    await expect.poll(() => snapshots.get(scope)?.length).toBe(1);
    expect(calls).toBe(1);

    tools = [tool("docs", "a"), tool("docs", "b")];
    snapshots.invalidate();
    expect(snapshots.get(scope)?.length).toBe(1);
    await expect.poll(() => snapshots.get(scope)?.length).toBe(2);
    expect(calls).toBe(2);

    expect(
      snapshots.get({ threadId: "thr_2", projectId: "proj_1" }),
    ).toBeNull();
    tools = [tool("docs", "a")];
    clock = 1_000;
    snapshots.get(scope);
    await expect.poll(() => snapshots.get(scope)?.length).toBe(1);
  });

  it("logs a failed list and keeps nothing", async () => {
    const events: string[] = [];
    const snapshots = createToolSnapshots({
      list: () => Promise.reject(new Error("down")),
      log: (event) => events.push(event),
    });
    expect(snapshots.get(EVERYWHERE)).toBeNull();
    await expect.poll(() => events).toEqual(["tool-snapshot-failed"]);
    expect(snapshots.get(EVERYWHERE)).toBeNull();
  });
});

describe("the connections line in the thread instructions", () => {
  it("names each connection and never how many tools it has", () => {
    expect(
      connectionsLine([
        { slug: "docs", name: "Docs" },
        { slug: "jobs", name: "Jobs" },
      ]),
    ).toBe("docs (Docs), jobs (Jobs)");
  });

  it("says nothing about a connection's sign-in", () => {
    const connections = [
      { slug: "docs", name: "Docs", needsSignIn: true },
      { slug: "jobs", name: "Jobs", machine: { refusedAt: 1 } },
      { slug: "logs", name: "Logs", needsSignIn: false },
    ];
    expect(connectionsLine(connections)).toBe(
      "docs (Docs), jobs (Jobs), logs (Logs)",
    );
  });
});
