import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const Interactions = z.array(
  z.object({ id: z.string(), status: z.string() }).loose(),
);

it("a native agent and a bb harness thread get a task's result through bb, and the task's question comes up as bb's card", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { upstream } = await rig.addFakeServer("Jobs", { tasks: true });
  const { server } = rig;

  async function api(path: string, init?: RequestInit): Promise<unknown> {
    const response = await fetch(new URL("/api/v1" + path, server.baseUrl), {
      ...init,
      headers: {
        "content-type": "application/json",
        authorization: server.localAuthorization,
      },
    });
    if (!response.ok) throw new Error(path + ": " + (await response.text()));
    return response.json();
  }

  const agent = await rig.startNativeAgent();
  expect(
    await agent.result("tools/call", {
      name: "jobs__long_job",
      arguments: { delayMs: 300 },
    }),
  ).toMatchObject({
    content: [{ type: "text", text: "long job done after 300ms" }],
  });
  expect(upstream.tasks.gets.length).toBeGreaterThan(0);

  const asking = agent.result("tools/call", {
    name: "jobs__task_question",
    arguments: {},
  });
  await expect
    .poll(
      async () =>
        Interactions.parse(
          await api("/threads/" + agent.threadId + "/interactions"),
        ).length,
      { timeout: 10000 },
    )
    .toBe(1);
  const [card] = Interactions.parse(
    await api("/threads/" + agent.threadId + "/interactions"),
  );
  await api(
    "/threads/" + agent.threadId + "/interactions/" + card!.id + "/respond",
    {
      method: "POST",
      body: JSON.stringify({
        value: { action: "accept", content: { color: "cobalt" } },
      }),
    },
  );
  expect(await asking).toMatchObject({
    content: [{ type: "text", text: "colour(task): cobalt" }],
  });

  const run = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "jobs__long_job", arguments: { delayMs: 1500 } });',
  );
  expect(run.answer).toContain("long job done after 1500ms");
  expect(upstream.tasks.tasks.size).toBe(3);
}, 120000);
