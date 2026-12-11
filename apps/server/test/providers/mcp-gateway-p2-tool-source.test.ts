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
import { textInput } from "../helpers/prompt-input.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { waitForStatus } from "../helpers/server-placed.js";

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
