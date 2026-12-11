import { expect, it } from "vitest";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

it("a native Claude thread gets the same MCP server entry and token after bb restarts on the same data directory; its MCP session is opened again and a new one opens with the same headers", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Notes");
  const agent = await rig.startNativeAgent();

  const before = await agent.mcpServers();
  const bb = before.bb;
  if (bb === undefined)
    throw new Error("no bb MCP server in the start command");
  expect(Object.keys(bb.headers).length).toBeGreaterThan(0);
  expect((await agent.server()).session).not.toBeNull();
  expect(
    JSON.stringify(
      await agent.result("tools/call", {
        name: "notes__echo",
        arguments: { text: "before" },
      }),
    ),
  ).toContain("echo(modern): before");
  const baseUrl = rig.server.baseUrl;

  await rig.restart();
  expect(rig.server.baseUrl).toBe(baseUrl);

  expect(await agent.mcpServers()).toEqual(before);

  const resumed = await agent.request("tools/call", {
    name: "notes__echo",
    arguments: { text: "after" },
  });
  expect(JSON.stringify(resumed)).toContain("echo(modern): after");

  const opened = await fetch(bb.url, {
    method: "POST",
    headers: {
      ...bb.headers,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "after-restart", version: "1" },
      },
    }),
  });
  expect(opened.status).toBe(200);
  const session = opened.headers.get("mcp-session-id");
  expect(session).not.toBeNull();
  await opened.body?.cancel();
  const listed = await fetch(bb.url, {
    method: "POST",
    headers: {
      ...bb.headers,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-session-id": session ?? "",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  });
  expect(listed.status).toBe(200);
  expect(await listed.text()).toContain("notes__echo");
}, 180000);
