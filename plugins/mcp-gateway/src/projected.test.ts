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

const LIMITS = { toolsPerConnection: 3, tools: 4, bytes: 10_000 };

describe("projecting a thread's tools", () => {
  it("projects the real catalog of two servers, each tool under its connection", async () => {
    rig = createTestRig({ servers: { one: "modern", two: "legacy" } });
    const { tools } = await rig.gateway.listTools(EVERYWHERE);
    const projection = projectTools(tools, "namespaced");
    expect(projection.onDemand).toEqual([]);
    expect(projection.tools.map((entry) => entry.name)).toEqual(
      tools.map((entry) => entry.name).sort(),
    );
    const echo = projection.tools.find((entry) => entry.name === "two__echo");
    expect(echo).toMatchObject({
      description: "two server: Echo text back.",
      namespace: { name: "two" },
      connection: "two",
      tool: "echo",
      inputSchema: { type: "object" },
    });
  });

  it("lists a connection with many tools only on demand, and keeps to the thread's budget", () => {
    const projection = projectTools(
      [
        tool("big", "a"),
        tool("big", "b"),
        tool("big", "c"),
        tool("big", "d"),
        tool("small", "a"),
        tool("small", "b"),
        tool("small", "off", { enabled: false }),
        tool("tiny", "a"),
        tool("tiny", "b"),
        tool("tiny", "c"),
      ],
      "listed",
      LIMITS,
    );
    expect(projection.tools.map((entry) => entry.name)).toEqual([
      "small__a",
      "small__b",
      "tiny__a",
      "tiny__b",
    ]);
    expect(projection.onDemand).toEqual([
      { connection: "big", count: 4 },
      { connection: "tiny", count: 1 },
    ]);
  });

  it("keeps the size of what it lists under the byte budget", () => {
    const long = "x".repeat(600);
    const projection = projectTools(
      [
        tool("docs", "a", { description: long }),
        tool("docs", "b", { description: long }),
      ],
      "listed",
      { toolsPerConnection: 40, tools: 64, bytes: 1_000 },
    );
    expect(projection.tools.map((entry) => entry.name)).toEqual(["docs__a"]);
    expect(projection.onDemand).toEqual([{ connection: "docs", count: 1 }]);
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
    const projection = projectTools(many, "namespaced", LIMITS);
    expect(projection.tools).toHaveLength(50);
    expect(projection.onDemand).toEqual([]);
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
  it("names how many tools each connection has once bb knows", () => {
    const enabled = [
      { slug: "docs", name: "Docs" },
      { slug: "jobs", name: "Jobs" },
    ];
    expect(connectionsLine(enabled, null)).toBe("docs (Docs), jobs (Jobs)");
    expect(
      connectionsLine(enabled, [
        tool("docs", "a"),
        tool("docs", "b"),
        tool("docs", "c", { enabled: false }),
        tool("jobs", "a"),
      ]),
    ).toBe("docs (Docs, 2 tools), jobs (Jobs, 1 tool)");
  });

  it("says a connection needs a sign-in instead of counting its tools", () => {
    expect(
      connectionsLine(
        [
          { slug: "docs", name: "Docs", needsSignIn: true },
          { slug: "jobs", name: "Jobs", needsSignIn: false },
        ],
        [tool("jobs", "a")],
      ),
    ).toBe("docs (Docs, needs sign-in), jobs (Jobs, 1 tool)");
  });
});
