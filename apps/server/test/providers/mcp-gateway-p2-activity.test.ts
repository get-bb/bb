import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const HEADER_SECRET = "hdr-9f3c2a7e5b1d4c8a6e0f";
const BEARER = "brr-1a2b3c4d5e6f7a8b9c0d";
const PASSWORD = "pw-7e6d5c4b3a2f1e0d";

const Calls = z.object({
  calls: z.array(
    z
      .object({
        tool: z.string(),
        threadId: z.string().nullable(),
        outcome: z.string(),
      })
      .loose(),
  ),
});
const Logs = z.object({
  messages: z.array(z.object({ level: z.string(), text: z.string() }).loose()),
});

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

it("calls from a native agent and from bb harness show in a connection's Activity with their threads, and a server's log message shows in Logs with its secrets hidden and stored nowhere", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { url } = await rig.startFakeUpstream("Logs", { logging: true });
  await rig.rpc("connections.add", {
    name: "Logs",
    url,
    headers: { "X-Api-Key": HEADER_SECRET },
  });

  const agent = await rig.startNativeAgent();
  await agent.result("logging/setLevel", { level: "info" });
  expect(
    await agent.result("tools/call", {
      name: "logs__log_steps",
      arguments: {
        extra:
          "upstream said key=" +
          HEADER_SECRET +
          " with Authorization: Bearer " +
          BEARER +
          ' and {"password":"' +
          PASSWORD +
          '"}',
      },
    }),
  ).toMatchObject({ content: [{ type: "text", text: "logged" }] });

  const harness = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "logs__echo", arguments: { text: "from harness" } });',
  );
  expect(harness.answer).toContain("from harness");

  const { calls } = Calls.parse(
    await rig.rpc("activity.calls", { connection: "logs" }),
  );
  expect(calls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        tool: "log_steps",
        threadId: agent.threadId,
        outcome: "ok",
      }),
      expect.objectContaining({
        tool: "echo",
        threadId: harness.threadId,
        outcome: "ok",
      }),
    ]),
  );
  expect(JSON.stringify(calls)).not.toContain("from harness");

  const { messages } = Logs.parse(
    await rig.rpc("activity.logs", { connection: "logs" }),
  );
  const extra = messages.find((message) =>
    message.text.includes("upstream said"),
  );
  expect(extra?.level, JSON.stringify(messages)).toBe("error");
  expect(extra?.text).toContain("[hidden]");
  expect(messages.map((message) => message.text).join("\n")).toContain(
    "step at info",
  );
  const shown = JSON.stringify(messages);
  for (const secret of [HEADER_SECRET, BEARER, PASSWORD])
    expect(shown).not.toContain(secret);

  const dataDir = rig.server.config.dataDir;
  const leaks: string[] = [];
  let seen = false;
  for (const file of await filesUnder(dataDir)) {
    const content = await readFile(file).catch(() => null);
    if (content === null) continue;
    if (content.includes("from harness")) seen = true;
    for (const secret of [HEADER_SECRET, BEARER, PASSWORD])
      if (content.includes(secret)) leaks.push(file + ": " + secret);
  }
  expect(seen).toBe(true);
  expect(leaks).toEqual([]);
}, 180000);
