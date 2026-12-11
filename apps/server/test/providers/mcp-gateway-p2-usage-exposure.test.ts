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

function toolNames(reply: unknown): string[] {
  const parsed = z
    .object({
      result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
    })
    .safeParse(reply);
  return parsed.success
    ? parsed.data.result.tools.map((tool) => tool.name)
    : [];
}

it("a connection set to On demand leaves a running thread's tool list as it was, is left out of a new thread's list but still answers a call by name, and its calls are counted per thread", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { added } = await rig.addFakeServer("Notes");
  const connectionId = z
    .object({ connection: z.object({ id: z.string() }).loose() })
    .parse(added).connection.id;

  const first = await rig.startNativeAgent();
  const before = toolNames(await first.request("tools/list", {}));
  expect(before).toContain("notes__echo");
  expect(
    JSON.stringify(
      await first.request("tools/call", {
        name: "notes__echo",
        arguments: { text: "listed" },
      }),
    ),
  ).toContain("echo(modern): listed");

  expect(
    await rig.rpc("usage.setExposure", {
      connection: "notes",
      exposure: "on_demand",
    }),
  ).toEqual({ exposure: "on_demand" });

  expect(toolNames(await first.request("tools/list", {}))).toEqual(before);

  const second = await rig.startNativeAgent();
  const later = toolNames(await second.request("tools/list", {}));
  expect(later).not.toContain("notes__echo");
  expect(
    JSON.stringify(
      await second.request("tools/call", {
        name: "notes__echo",
        arguments: { text: "on demand" },
      }),
    ),
  ).toContain("echo(modern): on demand");

  await expect
    .poll(
      async () =>
        Usage.parse(await rig.rpc("usage.get", { connection: "notes" })),
      {
        timeout: 10000,
      },
    )
    .toMatchObject({
      exposure: "on_demand",
      usage: {
        calls: 2,
        outcomes: { ok: 2 },
        threads: { listed: 1, onDemand: 1, called: 2 },
      },
    });
  expect(
    Listed.parse(await rig.rpc("usage.list", {})).connections.map(
      (line) => line.connectionId,
    ),
  ).toContain(connectionId);
});
