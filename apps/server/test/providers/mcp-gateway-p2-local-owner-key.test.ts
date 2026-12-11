import { setRequireSignIn } from "@bb/db";
import { expect, it } from "vitest";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const ROUTE = "/api/v1/plugins/bb--mcp-gateway/http/mcp";

function initialize(base: string, headers: Record<string, string>) {
  return fetch(base + ROUTE, {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "probe", version: "1" },
      },
    }),
  });
}

it("with Require sign-in on, a native agent of a daemon that shares the server's data dir reaches the gateway with the local access key from its environment, and a request without the key is refused", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { server } = rig;
  await rig.addFakeServer("Notes");
  const experiments = await fetch(
    new URL("/api/v1/settings/experiments", server.baseUrl),
    {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: server.localAuthorization,
      },
      body: JSON.stringify({ serverRoutes: true }),
    },
  );
  expect(experiments.ok).toBe(true);
  setRequireSignIn(server.deps.db, true);

  const agent = await rig.startNativeAgent({ localDaemon: true });
  expect(JSON.stringify(await agent.result("tools/list"))).toContain(
    "notes__echo",
  );
  expect(
    await agent.result("tools/call", {
      name: "notes__echo",
      arguments: { text: "from the local agent" },
    }),
  ).toMatchObject({
    content: [{ type: "text", text: "echo(modern): from the local agent" }],
  });

  const { bb } = await agent.mcpServers();
  expect(bb).toBeDefined();
  const threadHeaders = bb?.headers ?? {};
  expect(JSON.stringify(threadHeaders)).not.toContain("bbl_");

  for (const headers of [
    threadHeaders,
    { ...threadHeaders, authorization: "Bearer ${BB_LOCAL_ACCESS_TOKEN}" },
  ]) {
    const refused = await initialize(server.baseUrl, headers);
    expect(refused.status).toBe(401);
    expect(await refused.text()).toContain("Sign in");
  }
  const keyed = await initialize(server.baseUrl, {
    ...threadHeaders,
    authorization: server.localAuthorization,
  });
  expect(keyed.status).toBe(200);
  await keyed.body?.cancel();
}, 120000);
