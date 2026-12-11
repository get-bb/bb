import { encodeClientTurnRequestIdNumber } from "@bb/domain";
import { expect, it } from "vitest";
import { z } from "zod";
import { runThreadPluginToolCall } from "../../src/services/plugins/thread-tool-call.js";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
} from "../../src/services/threads/thread-commands.js";
import { lastAnswer } from "../helpers/bb-harness.js";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { connectGatewayMachine } from "../helpers/mcp-gateway-machine.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { waitFor, waitForStatus } from "../helpers/server-placed.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

const Card = z.object({
  id: z.string(),
  status: z.string(),
  payload: z.object({
    title: z.string(),
    data: z
      .object({ proposalId: z.string(), digest: z.string().optional() })
      .loose(),
  }),
});
type Card = z.infer<typeof Card>;

const MANAGE_TOOLS = [
  "bb_mcp_add_connection",
  "bb_mcp_import_connections",
  "bb_mcp_update_connection",
  "bb_mcp_sign_in",
  "bb_mcp_remove_connection",
];

async function cards(rig: Rig, threadId: string): Promise<Card[]> {
  const response = await fetch(
    new URL(`/api/v1/threads/${threadId}/interactions`, rig.server.baseUrl),
    { headers: { authorization: rig.server.localAuthorization } },
  );
  return z
    .array(z.unknown())
    .parse(await response.json())
    .flatMap((row) => {
      const parsed = Card.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    });
}

async function pendingCard(rig: Rig, threadId: string): Promise<Card> {
  return waitFor(
    "a pending card",
    async () =>
      (await cards(rig, threadId)).find((card) => card.status === "pending") ??
      null,
    20000,
  );
}

async function answer(
  rig: Rig,
  threadId: string,
  card: Card,
  value: Record<string, unknown>,
): Promise<void> {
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

function decide(card: Card, decision: "once" | "thread" | "decline") {
  return {
    decision,
    proposalId: card.payload.data.proposalId,
    digest: card.payload.data.digest,
  };
}

function textOf(result: unknown): string {
  return JSON.stringify(result);
}

it("a native agent's call to an ask-first tool waits for the person: allow once asks again, always in this thread stops asking, deny is a tool error", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Colors");
  await rig.rpc("tools.setAskFirst", {
    connection: "colors",
    tool: "echo",
    on: true,
  });
  const agent = await rig.startNativeAgent();
  const call = (text: string) =>
    agent.request("tools/call", { name: "colors__echo", arguments: { text } });

  const first = call("one");
  const card = await pendingCard(rig, agent.threadId);
  expect(card.payload.title).toBe("Let the agent call echo?");
  await answer(rig, agent.threadId, card, decide(card, "once"));
  expect(textOf(await first)).toContain("one");

  const second = call("two");
  const again = await pendingCard(rig, agent.threadId);
  expect(again.id).not.toBe(card.id);
  await answer(rig, agent.threadId, again, decide(again, "thread"));
  expect(textOf(await second)).toContain("two");

  const before = (await cards(rig, agent.threadId)).length;
  expect(textOf(await call("three"))).toContain("three");
  expect((await cards(rig, agent.threadId)).length).toBe(before);

  await rig.rpc("tools.setAskFirst", {
    connection: "colors",
    tool: "link_note",
    on: true,
  });
  const other = agent.request("tools/call", {
    name: "colors__link_note",
    arguments: {},
  });
  const third = await pendingCard(rig, agent.threadId);
  await answer(rig, agent.threadId, third, decide(third, "decline"));
  const denied = textOf(await other);
  expect(denied).toContain("declined the call to link_note");
  expect(denied).toContain('"isError":true');
}, 180000);

it("a bb harness call to an ask-first tool shows the card, and the result arrives after allow once", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Colors");
  await rig.rpc("tools.setAskFirst", {
    connection: "colors",
    tool: "echo",
    on: true,
  });
  const asked = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "colors__echo", arguments: { text: "approved hi" } });',
  );
  const card = await pendingCard(rig, asked.threadId);
  expect(card.payload.title).toBe("Let the agent call echo?");
  await answer(rig, asked.threadId, card, decide(card, "once"));
  await expect
    .poll(() => lastAnswer(rig.server, asked.threadId), { timeout: 60000 })
    .toContain("approved hi");
  await waitForStatus(rig.server, asked.threadId, "idle", 60000);
}, 180000);

it("'off' leaves out the five tools that change connections and refuses an add; 'allow' adds a project connection without a card but still asks for every project and for a local command", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { url } = await rig.startFakeUpstream("Extra");
  const machine = await connectGatewayMachine(
    rig.server,
    "bee",
    onTestFinished,
  );
  const { server } = rig;

  const { project, environment, thread } = seedThreadFixture(server, {
    thread: { providerId: "claude-code" },
  });
  const offered = async () =>
    (
      await buildThreadStartCommand(server.deps, {
        environment,
        thread,
        projectId: project.id,
        providerId: "claude-code",
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        execution: await buildExecutionOptions(
          server.deps,
          { model: "default" },
          { threadId: thread.id },
        ),
        fork: null,
        input: textInput("hello"),
        permissionEscalation: "ask",
        syncGeneratedTitle: false,
      })
    ).dynamicTools.map((tool) => tool.name);
  expect(await offered()).toEqual(expect.arrayContaining(MANAGE_TOOLS));
  await rig.rpc("access.setManagement", {
    threadId: thread.id,
    management: "off",
  });
  const hidden = await offered();
  for (const name of MANAGE_TOOLS) expect(hidden).not.toContain(name);
  expect(hidden).toContain("bb_mcp_call_tool");
  const refused = await runThreadPluginToolCall(server.deps, {
    arguments: { name: "Extra", url, reason: "test" },
    callId: "call_off_1",
    roundTrip: new AbortController().signal,
    thread,
    tool: "bb_mcp_add_connection",
  });
  expect(textOf(refused)).toContain(
    "Changing MCP connections is off for this thread",
  );
  expect(await cards(rig, thread.id)).toEqual([]);

  const { threadId } = await rig.runHarnessScript("return 1;");
  await rig.rpc("access.setManagement", { threadId, management: "off" });
  const off = await rig.runHarnessScript(
    "return typeof tools.bb_mcp_add_connection;",
    threadId,
  );
  expect(off.answer).toContain("tools.bb_mcp_add_connection does not exist");

  await rig.rpc("access.setManagement", { threadId, management: "allow" });
  const added = await rig.runHarnessScript(
    `return await tools.bb_mcp_add_connection({ name: "Extra", url: "${url}", home: "project", reason: "test" });`,
    threadId,
  );
  expect(added.answer).toContain("Done without a card");
  expect(await cards(rig, threadId)).toEqual([]);

  const global = await rig.runHarnessScript(
    `return await tools.bb_mcp_add_connection({ name: "Extra Two", url: "${url}", home: "global", reason: "test" });`,
    threadId,
  );
  expect(global.answer).not.toContain("Done without a card");
  const globalCard = await pendingCard(rig, threadId);
  await answer(rig, threadId, globalCard, {
    decision: "decline",
    proposalId: globalCard.payload.data.proposalId,
  });
  await waitForStatus(rig.server, threadId, "idle", 60000);

  const command = await rig.runHarnessScript(
    `return await tools.bb_mcp_add_connection({ name: "Files", command: { machine: "${machine.hostId}", program: ${JSON.stringify(process.execPath)}, args: ["--version"] }, home: "project", reason: "test" });`,
    threadId,
  );
  expect(command.answer).not.toContain("Done without a card");
  const commandCard = await pendingCard(rig, threadId);
  expect(commandCard.id).not.toBe(globalCard.id);
  await answer(rig, threadId, commandCard, {
    decision: "decline",
    proposalId: commandCard.payload.data.proposalId,
  });
  expect(machine.started()).toEqual([]);
}, 240000);
