import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { waitFor } from "../helpers/server-placed.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

const Interaction = z.object({ id: z.string(), status: z.string() }).loose();

async function api(
  rig: Rig,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<unknown> {
  const response = await fetch(new URL("/api/v1" + path, rig.server.baseUrl), {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      authorization: rig.server.localAuthorization,
      "x-bb-app-surface": "web",
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  if (!response.ok) throw new Error(path + ": " + (await response.text()));
  return response.json();
}

async function pending(rig: Rig, threadId: string) {
  return z
    .array(Interaction)
    .parse(await api(rig, "/threads/" + threadId + "/interactions"))
    .filter((entry) => entry.status === "pending");
}

async function onePending(rig: Rig, threadId: string) {
  return waitFor(
    "a pending card in " + threadId,
    async () => (await pending(rig, threadId))[0] ?? null,
    20000,
  );
}

function cancelledUpstream(upstream: {
  received: { rpcMethod: string | null }[];
}): number {
  return upstream.received.filter(
    (entry) => entry.rpcMethod === "notifications/cancelled",
  ).length;
}

it("archiving a native agent's thread and a bb harness thread withdraws the parked question's card and cancels the legacy server's call", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { upstream } = await rig.addFakeServer("Asks", { mode: "legacy" });

  const agent = await rig.startNativeAgent();
  const calling = agent.request("tools/call", {
    name: "asks__ask_color",
    arguments: {},
  });
  await onePending(rig, agent.threadId);
  const before = cancelledUpstream(upstream);
  await api(rig, "/threads/" + agent.threadId + "/archive-all", {
    method: "POST",
  });
  await waitFor(
    "the native thread's card to close",
    async () => (await pending(rig, agent.threadId)).length === 0,
    20000,
  );
  await waitFor(
    "the server to be told the call was cancelled",
    () => cancelledUpstream(upstream) > before,
    20000,
  );
  const settled = await calling;
  expect(JSON.stringify(settled)).not.toContain("colour(legacy)");

  const asked = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "asks__ask_color", arguments: {} });',
  );
  await onePending(rig, asked.threadId);
  const harnessBefore = cancelledUpstream(upstream);
  await api(rig, "/threads/" + asked.threadId + "/archive-all", {
    method: "POST",
  });
  await waitFor(
    "the harness thread's card to close",
    async () => (await pending(rig, asked.threadId)).length === 0,
    20000,
  );
  await waitFor(
    "the server to be told the harness call was cancelled",
    () => cancelledUpstream(upstream) > harnessBefore,
    20000,
  );
}, 180000);

it("two native agents' questions from one legacy server each come up in their own thread and each answer goes back to its own call", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Asks", { mode: "legacy" });
  const first = await rig.startNativeAgent();
  const second = await rig.startNativeAgent();

  const firstCall = first.result("tools/call", {
    name: "asks__ask_color",
    arguments: {},
  });
  const secondCall = second.result("tools/call", {
    name: "asks__ask_color",
    arguments: {},
  });
  const firstCard = await onePending(rig, first.threadId);
  const secondCard = await onePending(rig, second.threadId);

  await api(
    rig,
    "/threads/" +
      second.threadId +
      "/interactions/" +
      secondCard.id +
      "/respond",
    {
      method: "POST",
      body: { value: { action: "accept", content: { color: "olive" } } },
    },
  );
  expect(await secondCall).toMatchObject({
    content: [{ type: "text", text: "colour(legacy): olive" }],
  });
  expect(await pending(rig, first.threadId)).toHaveLength(1);

  await api(
    rig,
    "/threads/" + first.threadId + "/interactions/" + firstCard.id + "/respond",
    {
      method: "POST",
      body: { value: { action: "accept", content: { color: "cobalt" } } },
    },
  );
  expect(await firstCall).toMatchObject({
    content: [{ type: "text", text: "colour(legacy): cobalt" }],
  });
}, 180000);
