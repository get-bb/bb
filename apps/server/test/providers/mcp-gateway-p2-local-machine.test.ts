import { setRequireSignIn } from "@bb/db";
import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const ROUTE = "/api/v1/plugins/bb--mcp-gateway/http/mcp";
const TOKEN_HEADER = "x-bb-mcp-token";
const cliReply = z.object({ stdout: z.string() });
const minted = z.object({ token: z.string() });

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

it("with Require sign-in on, a local native agent reaches the gateway as its machine through the daemon's plugin route proxy, and the proxy refuses every other path", async ({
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

  const unsigned = await initialize(server.baseUrl, {});
  expect(unsigned.status).toBe(401);
  expect(await unsigned.text()).toContain("Sign in");

  const agent = await rig.startNativeAgent();
  const proxyUrl = agent.pluginRouteUrl;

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

  const ownerToken = minted.parse(
    JSON.parse(
      cliReply.parse(await rig.cli(["token", "--ttl", "5m", "--json"])).stdout,
    ),
  ).token;
  const asOwner = await initialize(server.baseUrl, {
    authorization: server.localAuthorization,
    [TOKEN_HEADER]: ownerToken,
  });
  expect(asOwner.status).toBe(200);
  const asMachine = await initialize(proxyUrl, { [TOKEN_HEADER]: ownerToken });
  expect(asMachine.status).toBe(401);
  expect(await asMachine.text()).toContain("not valid for the calling machine");

  for (const path of [
    "/rpc",
    "/api/v1/threads",
    "/api/v1/plugins/bb--mcp-gateway/rpc/connections.list",
    "/api/v1/plugins/bb--mcp-gateway/http/oauth/client.json",
  ]) {
    const refused = await fetch(proxyUrl + path, {
      method: "POST",
      body: "{}",
    });
    await refused.text();
    expect({ path, status: refused.status }).toEqual({ path, status: 403 });
  }
}, 120000);
