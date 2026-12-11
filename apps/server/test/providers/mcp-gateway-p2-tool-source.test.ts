import { encodeClientTurnRequestIdNumber } from "@bb/domain";
import { expect, it } from "vitest";
import { z } from "zod";
import { runThreadPluginToolCall } from "../../src/services/plugins/thread-tool-call.js";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
} from "../../src/services/threads/thread-commands.js";
import {
  BB_HARNESS_PLUGIN_ID,
  BB_HARNESS_PROVIDER_ID,
  installBbHarness,
  lastAnswer,
  scriptLine,
} from "../helpers/bb-harness.js";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { startModelStandIn } from "../helpers/model-stand-in.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedThreadFixture } from "../helpers/seed.js";
import {
  createServerPlacedThread,
  send,
  waitFor,
  waitForStatus,
} from "../helpers/server-placed.js";

const GATEWAY = "bb--mcp-gateway";
const Interactions = z.array(
  z.object({ id: z.string(), status: z.string() }).loose(),
);

it("a bb harness script finds a connection's tools in its namespace and calls them by name, including one that asks the person", async ({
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

  const { threadId } = await rig.runHarnessScript("return 1;");
  await expect
    .poll(
      async () =>
        (
          await rig.runHarnessScript(
            'return await tools.colors__echo({ text: "hi" });',
            threadId,
          )
        ).answer,
      { timeout: 60000, interval: 200 },
    )
    .toContain("echo(modern): hi");

  const listed = await rig.runHarnessScript(
    'return await api("colors");',
    threadId,
  );
  expect(listed.answer).toContain("colors__echo");
  expect(listed.answer).toContain("colors__ask_color");

  const asked = await rig.runHarnessScript(
    "return await tools.colors__ask_color({});",
    threadId,
  );
  expect(asked.answer).toContain(
    "The request is shown to the user. A successful result will arrive separately.",
  );
  await expect
    .poll(
      async () =>
        Interactions.parse(await api("/threads/" + threadId + "/interactions"))
          .length,
      { timeout: 10000 },
    )
    .toBe(1);
  const [card] = Interactions.parse(
    await api("/threads/" + threadId + "/interactions"),
  );
  await api("/threads/" + threadId + "/interactions/" + card!.id + "/respond", {
    method: "POST",
    body: JSON.stringify({
      value: { action: "accept", content: { color: "cobalt" } },
    }),
  });
  await expect
    .poll(() => lastAnswer(server, threadId), { timeout: 60000 })
    .toContain("colour(modern): cobalt");
  await waitForStatus(server, threadId, "idle", 60000);
}, 180000);

it("a Pi thread gets a connection's tools listed without a namespace and marked to give way to the gateway's MCP server, and a call reaches the connection", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Colors");
  const { server } = rig;
  const { project, environment, thread } = seedThreadFixture(server, {
    thread: { providerId: "pi" },
  });
  const startCommand = async () =>
    buildThreadStartCommand(server.deps, {
      environment,
      thread,
      projectId: project.id,
      providerId: "pi",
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
    });

  await expect
    .poll(
      async () => (await startCommand()).dynamicTools.map((tool) => tool.name),
      { timeout: 20000, interval: 200 },
    )
    .toContain("colors__echo");
  const command = await startCommand();
  const echo = command.dynamicTools.find(
    (tool) => tool.name === "colors__echo",
  );
  expect(echo).toMatchObject({
    description: "Colors: Echo text back.",
    mcpFallback: { plugin: GATEWAY },
  });
  expect(echo).not.toHaveProperty("namespace");
  expect(command.mcpServers.map((entry) => entry.source.plugin)).toContain(
    GATEWAY,
  );

  const response = await runThreadPluginToolCall(server.deps, {
    arguments: { text: "from pi" },
    callId: "call_pi_1",
    roundTrip: new AbortController().signal,
    thread,
    tool: "colors__echo",
  });
  expect(response).toEqual({
    success: true,
    contentItems: [{ type: "inputText", text: "echo(modern): from pi" }],
  });
}, 120000);

it("a bb harness thread's prompt stays byte-identical while a connection's tools are switched off and on, and names no MCP servers in its instructions", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Colors");
  const { server } = rig;
  const standIn = await startModelStandIn();
  onTestFinished(async () => {
    delete process.env.BB_HARNESS_STAND_IN;
    process.env.BB_HARNESS_ECHO = "1";
    await standIn.close();
  });
  delete process.env.BB_HARNESS_ECHO;
  process.env.BB_HARNESS_STAND_IN = standIn.url;
  await installBbHarness(server, "code-only");
  await server.pluginService.reload();
  const key = "standin-key-for-tool-source";
  standIn.validKeys.add(key);
  const signedIn = await server.app.request(
    "/api/v1/plugins/" + BB_HARNESS_PLUGIN_ID + "/rpc/signIns.setKey",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "stand-in", key }),
    },
  );
  expect(signedIn.ok).toBe(true);

  const thread = await createServerPlacedThread(
    server,
    BB_HARNESS_PROVIDER_ID,
    scriptLine("return 1;"),
  );
  await waitForStatus(server, thread.id, "idle", 60000);
  async function turn(code: string): Promise<string> {
    const before = lastAnswer(server, thread.id);
    await send(server, thread.id, scriptLine(code));
    await waitFor(
      "the next answer",
      () => lastAnswer(server, thread.id) !== before,
      60000,
    );
    await waitForStatus(server, thread.id, "idle", 60000);
    return lastAnswer(server, thread.id);
  }
  async function untilAnswer(code: string, expected: string): Promise<void> {
    await expect
      .poll(() => turn(code), { timeout: 60000, interval: 100 })
      .toContain(expected);
  }
  const Tools = z.object({
    tools: z.array(z.object({ name: z.string() }).loose()),
  });
  async function switchTools(enabled: boolean, only?: string): Promise<void> {
    const { tools } = Tools.parse(
      await rig.rpc("tools.list", { connection: "colors" }),
    );
    for (const tool of tools) {
      const name = tool.name.replace(/^colors__/u, "");
      if (only !== undefined && name !== only) continue;
      await rig.rpc("tools.setEnabled", {
        connection: "colors",
        tool: name,
        enabled,
      });
    }
  }

  await untilAnswer(
    'return await tools.colors__echo({ text: "hi" });',
    "echo(modern): hi",
  );
  await switchTools(false, "echo");
  await untilAnswer(
    'return (await api("colors")).includes("colors__echo") ? "listed" : "gone";',
    "gone",
  );
  await switchTools(false);
  await untilAnswer(
    'return (await api("colors")).includes("colors__ask_color") ? "listed" : "none";',
    "none",
  );
  await switchTools(true);
  await untilAnswer(
    'return await tools.colors__echo({ text: "back" });',
    "echo(modern): back",
  );

  const prompts = standIn.requests.flatMap((request) =>
    Array.isArray(request.body.system)
      ? [
          (request.body.system as { text?: string }[])
            .map((block) => block.text ?? "")
            .join("\n"),
        ]
      : [],
  );
  expect(prompts.length).toBeGreaterThan(4);
  const [first] = prompts;
  expect(first).toContain("- colors: Tools of the MCP connection Colors.");
  expect(first).not.toContain("colors__echo");
  expect(first).not.toContain("bb is connected to these MCP servers");
  for (const prompt of prompts) expect(prompt).toBe(first);
  const sent = JSON.stringify(
    standIn.requests.map((request) => request.body.messages),
  );
  expect(sent).not.toContain("Updated system prompt section");
  expect(sent).not.toContain("<environment-update>");
}, 240000);
