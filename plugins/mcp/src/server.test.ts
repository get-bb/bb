import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import {
  Account,
  type AccountFetchInput,
  type AccountFetchResult,
} from "bb-plugin-bb-account/contract";
import { describe, expect, it } from "vitest";
import { Mcp } from "./contract.js";
import plugin from "./server.js";

interface AccountBehaviour {
  serverUrl: string | null;
  fetch: (input: AccountFetchInput) => AccountFetchResult;
}

async function load(account: AccountBehaviour | null) {
  const calls: AccountFetchInput[] = [];
  const host = createFakePluginHost({
    pluginId: "bb--mcp",
    loopbackBaseUrl: "http://127.0.0.1:4000",
  });
  const status = () =>
    account?.serverUrl == null
      ? { state: "signed-out" as const, revision: 1, account: null }
      : {
          state: "signed-in" as const,
          revision: 1,
          account: {
            userId: "user_1",
            githubLogin: null,
            name: "Sawyer",
            avatarUrl: null,
            handle: null,
            serverId: "srv_1",
            serverLabel: "sawyer",
            serverUrl: account.serverUrl,
            baseUrl: "https://getbb.app",
          },
        };
  const started = await startPlugin(plugin, {
    bb: host.bb,
    services: account
      ? [
          fakeService(Account, {
            status,
            waitForStatusChange: status,
            fetch(input) {
              calls.push(input);
              return account.fetch(input);
            },
          }),
        ]
      : [],
  });
  return { host, calls, service: started.service(Mcp) };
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
    expect(calls).toEqual([
      expect.objectContaining({
        target: "api",
        method: "GET",
        path: "/api/mcp/grants",
        body: null,
      }),
    ]);
  });

  it("checks active grants by client ID and scope, not display name", async () => {
    const remoteUrl = "https://sawyer.getbb.app/mcp";
    const id = "https://chatgpt.com/oauth/client.json";
    const grant = {
      id: "one",
      clientId: id,
      clientName: "ChatGPT",
      scope: "bb",
      createdAt: 0,
      lastUsedAt: null,
    };
    const grants = [
      { ...grant, clientId: "https://other.example/app" },
      { ...grant, scope: "not-bb" },
    ];
    const { service } = await load({
      serverUrl: "https://sawyer.getbb.app",
      fetch: () => ({ status: 200, body: { grants } }),
    });
    expect(await service.connection(id)).toEqual({
      remoteUrl,
      authorized: false,
    });
    grants.push(grant);
    expect(await service.connection(id)).toEqual({
      remoteUrl,
      authorized: true,
    });
    grants.pop();
    expect(await service.connection(id)).toEqual({
      remoteUrl,
      authorized: false,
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

  it("says that the account plugin is not running", async () => {
    const { host } = await load(null);
    const status = await host.harness.runCli(["status", "--json"]);
    expect(JSON.parse(status.stdout)).toMatchObject({
      remoteUrl: null,
      accountError: "The bb account plugin is not running.",
    });
    const clients = await host.harness.runCli(["clients", "--json"]);
    expect(JSON.parse(clients.stdout)).toMatchObject({
      ok: false,
      error: { code: "account_unavailable" },
    });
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
