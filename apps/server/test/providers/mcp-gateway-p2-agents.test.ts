import { expect, it } from "vitest";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

it("a native agent and a bb harness thread both reach a connection's tools through bb", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Notes");

  const agent = await rig.startNativeAgent();
  const listed = await agent.result("tools/list");
  expect(JSON.stringify(listed)).toContain("notes__echo");
  expect(
    await agent.result("tools/call", {
      name: "notes__echo",
      arguments: { text: "from the agent" },
    }),
  ).toMatchObject({
    content: [{ type: "text", text: "echo(modern): from the agent" }],
  });

  const run = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "notes__echo", arguments: { text: "from bb harness" } });',
  );
  expect(run.answer).toContain("echo(modern): from bb harness");
}, 120000);
