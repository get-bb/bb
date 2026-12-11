import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const Tools = z.object({
  tools: z.array(z.object({ name: z.string() }).loose()),
});

it("a native Claude thread reaches a connection's tools through the gateway's MCP server only, never also as bb's own tools", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Colors");
  const agent = await rig.startNativeAgent({
    waitForTool: "colors__echo",
    recordArgv: true,
  });

  expect(agent.offered).toContain("colors__echo");
  const argv = (await agent.argv()).join(" ");
  expect(argv).toContain("mcp__bb-bridge__bb_mcp_call_tool");
  expect(argv).not.toContain("colors__echo");

  const listed = Tools.parse(await agent.result("tools/list"));
  expect(listed.tools.map((tool) => tool.name)).toContain("colors__echo");
  expect(
    JSON.stringify(
      await agent.result("tools/call", {
        name: "colors__echo",
        arguments: { text: "from claude" },
      }),
    ),
  ).toContain("from claude");
}, 120000);
