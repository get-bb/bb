import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const Usage = z
  .object({
    usage: z
      .object({
        calls: z.number(),
        outcomes: z.object({ ok: z.number() }).loose(),
        threads: z.object({
          listed: z.number(),
          onDemand: z.number(),
          called: z.number(),
        }),
      })
      .loose(),
    exposure: z.string(),
  })
  .loose();

const Listed = z
  .object({
    connections: z.array(z.object({ connectionId: z.string() }).loose()),
  })
  .loose();

type Agent = Awaited<
  ReturnType<Awaited<ReturnType<typeof startGatewayRig>>["startNativeAgent"]>
>;

async function listOf(agent: Agent): Promise<string> {
  return JSON.stringify(await agent.request("tools/list", {}));
}

async function echo(agent: Agent, text: string): Promise<string> {
  return JSON.stringify(
    await agent.request("tools/call", {
      name: "notes__echo",
      arguments: { text },
    }),
  );
}

it("a running native thread keeps a byte-identical tool list and instructions while its calls are counted and the exposure is switched; a new thread gets the connection on demand, calls it by name, and bb harness finds it with bb_mcp_search_tools and calls it", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { added } = await rig.addFakeServer("Notes");
  const connectionId = z
    .object({ connection: z.object({ id: z.string() }).loose() })
    .parse(added).connection.id;
  const setExposure = (exposure: string) =>
    rig.rpc("usage.setExposure", { connection: "notes", exposure });

  const first = await rig.startNativeAgent();
  const listed = await listOf(first);
  const instructions = (await first.server()).instructions;
  expect(listed).toContain('"name":"notes__echo"');
  expect(await echo(first, "one")).toContain("echo(modern): one");
  expect(await echo(first, "two")).toContain("echo(modern): two");
  expect(await listOf(first)).toBe(listed);

  expect(await setExposure("on_demand")).toEqual({ exposure: "on_demand" });
  expect(await listOf(first)).toBe(listed);
  expect(await echo(first, "three")).toContain("echo(modern): three");
  expect(await listOf(first)).toBe(listed);
  expect((await first.server()).instructions).toBe(instructions);

  const second = await rig.startNativeAgent();
  const onDemand = await listOf(second);
  expect(onDemand).not.toContain('"name":"notes__echo"');
  expect(await echo(second, "by name")).toContain("echo(modern): by name");
  expect(await listOf(second)).toBe(onDemand);

  const harness = await rig.runHarnessScript(
    'const found = await tools.bb_mcp_search_tools({ query: "echo" }); const called = await tools.bb_mcp_call_tool({ name: "notes__echo", arguments: { text: "found by search" } }); return JSON.stringify({ found, called });',
  );
  expect(harness.answer).toContain("notes__echo");
  expect(harness.answer).toContain("echo(modern): found by search");

  expect(await setExposure("listed")).toEqual({ exposure: "listed" });
  expect(await listOf(first)).toBe(listed);
  expect(await listOf(second)).toBe(onDemand);
  const third = await rig.startNativeAgent();
  expect(await listOf(third)).toContain('"name":"notes__echo"');

  await expect
    .poll(
      async () =>
        Usage.parse(await rig.rpc("usage.get", { connection: "notes" })),
      { timeout: 10000 },
    )
    .toMatchObject({
      exposure: "listed",
      usage: { calls: 5, outcomes: { ok: 5 }, threads: { called: 3 } },
    });
  const usage = Usage.parse(
    await rig.rpc("usage.get", { connection: "notes" }),
  ).usage;
  expect(usage.threads.listed).toBeGreaterThanOrEqual(2);
  expect(usage.threads.onDemand).toBeGreaterThanOrEqual(1);
  expect(
    Listed.parse(await rig.rpc("usage.list", {})).connections.map(
      (line) => line.connectionId,
    ),
  ).toContain(connectionId);
}, 120000);
