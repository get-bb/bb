import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { connectGatewayMachine } from "../helpers/mcp-gateway-machine.js";
import { waitFor } from "../helpers/server-placed.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

const FAKE_STDIO = fileURLToPath(
  new URL(
    "../../../../plugins/mcp-gateway/src/testing/fake-stdio-server.mjs",
    import.meta.url,
  ),
);

const Card = z.object({
  id: z.string(),
  status: z.string(),
  payload: z.object({
    title: z.string(),
    data: z.object({ proposalId: z.string(), digest: z.string().optional() }),
  }),
});
type Card = z.infer<typeof Card>;

function spec(hostId: string, flag: string) {
  return {
    hostId,
    command: process.execPath,
    args: [FAKE_STDIO, flag],
    cwd: null,
    env: [],
  };
}

async function addCommand(
  rig: Rig,
  name: string,
  hostId: string,
  flag: string,
) {
  return rig.rpc("connections.addCommand", {
    connection: { name, command: spec(hostId, flag) },
  });
}

async function pendingCard(rig: Rig, threadId: string): Promise<Card> {
  return waitFor(
    "a pending card",
    async () => {
      const response = await fetch(
        new URL(`/api/v1/threads/${threadId}/interactions`, rig.server.baseUrl),
        { headers: { authorization: rig.server.localAuthorization } },
      );
      const rows = z.array(z.unknown()).parse(await response.json());
      const pending = rows
        .map((row) => Card.safeParse(row))
        .find((row) => row.success && row.data.status === "pending");
      return pending?.success === true ? pending.data : null;
    },
    20000,
  );
}

async function answer(
  rig: Rig,
  threadId: string,
  card: Card,
  decision: "approve" | "decline",
): Promise<void> {
  const value =
    decision === "approve"
      ? {
          decision,
          proposalId: card.payload.data.proposalId,
          digest: card.payload.data.digest,
        }
      : { decision, proposalId: card.payload.data.proposalId };
  const response = await fetch(
    new URL(
      `/api/v1/threads/${threadId}/interactions/${card.id}/respond`,
      rig.server.baseUrl,
    ),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: rig.server.localAuthorization,
        "x-bb-app-surface": "web",
      },
      body: JSON.stringify({ value }),
    },
  );
  expect(response.status, await response.text()).toBe(200);
}

function startedWith(machine: { started(): unknown[] }, flag: string): boolean {
  return machine
    .started()
    .some((input) => JSON.stringify(input).includes(flag));
}

it("a native agent's first use of a local command asks the person, runs only after a yes, asks again after a change, and never runs when declined", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const machine = await connectGatewayMachine(
    rig.server,
    "bee",
    onTestFinished,
  );
  await rig.addFakeServer("Notes");
  await addCommand(rig, "Files", machine.hostId, "--one");
  await addCommand(rig, "Files Two", machine.hostId, "--two");
  const agent = await rig.startNativeAgent();
  expect(machine.started()).toEqual([]);

  const calling = agent.request("tools/call", {
    name: "files__echo",
    arguments: { text: "after approval" },
  });
  const first = await pendingCard(rig, agent.threadId);
  expect(first.payload.title).toBe("Run Files on bee?");
  expect(machine.started()).toEqual([]);
  await answer(rig, agent.threadId, first, "approve");
  expect(await calling).toMatchObject({
    result: { content: [{ type: "text", text: "echo: after approval" }] },
  });
  expect(startedWith(machine, "--one")).toBe(true);
  await expect
    .poll(async () => JSON.stringify(await agent.result("tools/list")), {
      timeout: 10000,
    })
    .toContain("files__echo");
  expect(
    JSON.stringify(
      await agent.result("resources/read", { uri: "files+fixture://greeting" }),
    ),
  ).toContain("hello from stdio");

  await rig.rpc("connections.update", {
    connection: "files",
    update: { command: spec(machine.hostId, "--changed") },
  });
  const getting = agent.request("prompts/get", { name: "files__greet" });
  const changed = await pendingCard(rig, agent.threadId);
  expect(changed.id).not.toBe(first.id);
  expect(startedWith(machine, "--changed")).toBe(false);
  await answer(rig, agent.threadId, changed, "approve");
  expect(JSON.stringify(await getting)).toContain("greetings from stdio");
  expect(startedWith(machine, "--changed")).toBe(true);

  const reading = agent.request("resources/read", {
    uri: "files-two+fixture://greeting",
  });
  const declined = await pendingCard(rig, agent.threadId);
  expect(declined.payload.title).toBe("Run Files Two on bee?");
  await answer(rig, agent.threadId, declined, "decline");
  expect(await reading).toMatchObject({
    error: { message: expect.stringContaining("was not approved") },
  });
  expect(startedWith(machine, "--two")).toBe(false);
}, 120000);

it("a bb harness thread's first use of a local command asks the person and runs only after a yes", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const machine = await connectGatewayMachine(
    rig.server,
    "bee",
    onTestFinished,
  );
  await addCommand(rig, "Files", machine.hostId, "--harness");
  const asked = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "files__echo", arguments: { text: "from bb harness" } });',
  );
  expect(asked.answer).toContain("shown to the user");
  const card = await pendingCard(rig, asked.threadId);
  expect(card.payload.title).toBe("Run Files on bee?");
  expect(machine.started()).toEqual([]);
  await answer(rig, asked.threadId, card, "approve");
  await waitFor(
    "the process to start",
    () => startedWith(machine, "--harness"),
    20000,
  );
  const used = await rig.runHarnessScript(
    'return await tools.bb_mcp_read_resource({ uri: "files+fixture://greeting" });',
  );
  expect(used.answer).toContain("hello from stdio");
}, 120000);
