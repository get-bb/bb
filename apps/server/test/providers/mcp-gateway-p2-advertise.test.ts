import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const Resources = z.object({
  resources: z.array(z.object({ uri: z.string() }).loose()),
});
const Prompts = z.object({
  prompts: z.array(z.object({ name: z.string() }).loose()),
});

it("a native agent whose connections offer only tools still gets resources and prompts once a connection that serves them is added", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Plain", { toolsOnly: true });
  const agent = await rig.startNativeAgent();

  expect((await agent.server()).capabilities).toMatchObject({
    tools: {},
    resources: {},
    prompts: {},
    completions: {},
  });
  expect(
    Resources.parse(await agent.result("resources/list")).resources,
  ).toEqual([]);
  expect(Prompts.parse(await agent.result("prompts/list")).prompts).toEqual([]);

  await rig.addFakeServer("Notes");
  await expect
    .poll(
      async () =>
        Resources.parse(await agent.result("resources/list")).resources.map(
          (resource) => resource.uri,
        ),
      { timeout: 10000 },
    )
    .toEqual(expect.arrayContaining([expect.stringMatching(/^notes\+/u)]));
  expect(
    Prompts.parse(await agent.result("prompts/list")).prompts.map(
      (prompt) => prompt.name,
    ),
  ).toEqual(expect.arrayContaining([expect.stringMatching(/^notes__/u)]));
}, 120000);
