import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

async function cards(rig: Rig, threadId: string): Promise<unknown[]> {
  const response = await fetch(
    new URL(
      "/api/v1/threads/" + threadId + "/interactions",
      rig.server.baseUrl,
    ),
    { headers: { authorization: rig.server.localAuthorization } },
  );
  return z.array(z.unknown()).parse(await response.json());
}

it("a native client that declares sampling and roots gets a legacy server's requests relayed and answers them, with no card; bb harness, which declares neither, is refused cleanly", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Legacy", { mode: "legacy", relayTools: true });
  const agent = await rig.startNativeAgent({
    capabilities: { sampling: {}, roots: {} },
    waitForTool: "legacy__ask_model",
  });

  const sampled = await agent.result("tools/call", {
    name: "legacy__ask_model",
    arguments: {},
  });
  expect(JSON.stringify(sampled)).toContain(
    "model(legacy): fake-agent-model: Hello from the fake agent",
  );
  const roots = await agent.result("tools/call", {
    name: "legacy__list_roots",
    arguments: {},
  });
  expect(JSON.stringify(roots)).toContain(
    "roots(legacy): file:///fake-agent/root",
  );
  expect(await cards(rig, agent.threadId)).toEqual([]);

  const harness = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "legacy__ask_model", arguments: {} });',
  );
  expect(harness.answer).toContain("Method not found: sampling/createMessage");
  expect(harness.answer).not.toContain("model(legacy)");
  expect(await cards(rig, harness.threadId)).toEqual([]);
}, 180000);
