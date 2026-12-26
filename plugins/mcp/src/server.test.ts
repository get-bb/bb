import { createFakePluginHost, startPlugin } from "@get-bb/plugin/testing";
import { describe, expect, it } from "vitest";
import plugin from "./server.js";

interface RpcCall {
  pluginId: string;
  method: string;
  input?: unknown;
}

interface AccountBehaviour {
  serverUrl: string | null;
  fetch: (input: { method: string; path: string; body: unknown }) => {
    status: number;
    body: unknown;
  };
}

async function load(account: AccountBehaviour) {
  const calls: RpcCall[] = [];
  const host = createFakePluginHost({
    pluginId: "bb--mcp",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    sdk: {
      plugins: {
        callRpc: async (args: RpcCall) => {
          calls.push(args);
          if (args.method === "bb-account.v1.status") {
            return account.serverUrl === null
              ? { state: "signed-out", account: null }
              : {
                  state: "signed-in",
                  account: { serverUrl: account.serverUrl },
                };
          }
          return account.fetch(
            args.input as { method: string; path: string; body: unknown },
          );
        },
      },
    },
  });
  await startPlugin(plugin, { bb: host.bb });
  return { host, calls };
}

const SIGNED_OUT: AccountBehaviour = {
  serverUrl: null,
  fetch: () => ({ status: 401, body: null }),
};

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
});

function mcpRequest(headers: Record<string, string>): RequestInit {
  return {
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: INITIALIZE,
  };
}

describe("MCP route", () => {
  it("serves MCP to signed-in callers and asks core to admit OAuth clients granted the bb scope", async () => {
    const { host } = await load(SIGNED_OUT);
    expect(
      host.harness.registrations.httpRoutes.map((route) => [
        route.method,
        route.path,
        route.auth,
        route.oauthScope,
      ]),
    ).toEqual(
      ["POST", "GET", "DELETE"].map((method) => [
        method,
        "/mcp",
        "local",
        "bb",
      ]),
    );
    const response = await host.harness.fetchHttp(
      "POST",
      "/mcp",
      mcpRequest({ authorization: "Bearer bbl_local-token" }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"name":"bb"');
  });
});

describe("bb mcp", () => {
  it("prints the local address, and the remote one only when signed in", async () => {
    const signedOut = await load(SIGNED_OUT);
    expect(
      JSON.parse(
        (await signedOut.host.harness.runCli(["status", "--json"])).stdout,
      ),
    ).toEqual({
      remoteUrl: null,
      localUrl: "http://127.0.0.1:4000/api/v1/plugins/bb--mcp/http/mcp",
      accountError: null,
    });

    const signedIn = await load({
      serverUrl: "https://sawyer.getbb.app/",
      fetch: () => ({ status: 200, body: { grants: [] } }),
    });
    expect(
      JSON.parse(
        (await signedIn.host.harness.runCli(["status", "--json"])).stdout,
      ).remoteUrl,
    ).toBe("https://sawyer.getbb.app/mcp");
  });

  it("lists connected apps through the account service", async () => {
    const { host, calls } = await load({
      serverUrl: "https://sawyer.getbb.app",
      fetch: () => ({
        status: 200,
        body: {
          grants: [
            {
              id: "grant_1",
              clientId: "https://claude.ai/oauth/client.json",
              clientName: "Claude",
              serverId: "srv_1",
              serverHandle: "sawyer",
              scope: "bb",
              createdAt: Date.UTC(2026, 9, 11),
              lastUsedAt: null,
            },
          ],
        },
      }),
    });
    const listed = await host.harness.runCli(["clients"]);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toBe(
      "grant_1  Claude  connected 2026-10-11T00:00:00.000Z  never used",
    );
    expect(calls.at(-1)).toMatchObject({
      pluginId: "bb-account",
      method: "bb-account.v1.fetch",
      input: {
        target: "api",
        method: "GET",
        path: "/api/mcp/grants",
        body: null,
      },
    });
  });

  it("revokes a grant and reports an unknown id as a failure", async () => {
    const revoked: unknown[] = [];
    const { host } = await load({
      serverUrl: "https://sawyer.getbb.app",
      fetch: (input) => {
        revoked.push(input.body);
        return {
          status: 200,
          body: {
            revoked: (input.body as { grantId: string }).grantId === "grant_1",
          },
        };
      },
    });
    expect((await host.harness.runCli(["revoke", "grant_1"])).exitCode).toBe(0);
    const unknown = await host.harness.runCli(["revoke", "grant_x", "--json"]);
    expect(unknown.exitCode).not.toBe(0);
    expect(JSON.parse(unknown.stdout)).toMatchObject({
      ok: false,
      error: { code: "unknown_grant" },
    });
    expect(revoked).toEqual([{ grantId: "grant_1" }, { grantId: "grant_x" }]);
  });

  it("tells a signed-out bb to sign in instead of failing obscurely", async () => {
    const { host } = await load(SIGNED_OUT);
    const result = await host.harness.runCli(["clients", "--json"]);
    expect(result.exitCode).not.toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "not_signed_in" },
    });
  });
});
