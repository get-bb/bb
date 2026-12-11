import { expect, it } from "vitest";
import { z } from "zod";
import { lastAnswer } from "../helpers/bb-harness.js";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { waitForStatus } from "../helpers/server-placed.js";

const Interactions = z.array(
  z.object({ id: z.string(), status: z.string() }).loose(),
);

it("a bb harness script calls a connection's tool that asks a question: the call is shown to the person, the card is answered, and the result reaches the model as a message", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Colors");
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

  const run = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "colors__ask_color", arguments: {} });',
  );
  expect(run.answer).toContain(
    "The request is shown to the user. A successful result will arrive separately.",
  );
  expect(run.answer).not.toContain("colour(");

  await expect
    .poll(
      async () =>
        Interactions.parse(
          await api("/threads/" + run.threadId + "/interactions"),
        ).length,
      { timeout: 10000 },
    )
    .toBe(1);
  const [card] = Interactions.parse(
    await api("/threads/" + run.threadId + "/interactions"),
  );
  await api(
    "/threads/" + run.threadId + "/interactions/" + card!.id + "/respond",
    {
      method: "POST",
      body: JSON.stringify({
        value: { action: "accept", content: { color: "cobalt" } },
      }),
    },
  );

  await expect
    .poll(() => lastAnswer(server, run.threadId), { timeout: 60000 })
    .toContain("colour(modern): cobalt");
  const message = lastAnswer(server, run.threadId);
  expect(message).toContain("Your earlier");
  expect(message).toContain("tool call has finished. Its result:");
  await waitForStatus(server, run.threadId, "idle", 60000);
  expect(
    Interactions.parse(await api("/threads/" + run.threadId + "/interactions")),
  ).toEqual([]);
}, 120000);
