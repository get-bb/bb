import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getOwnerUserId, setExperiments, setRequireSignIn } from "@bb/db";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { signedInAppCookie } from "../helpers/app-session.js";

const servers: RunningTestServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close();
});

async function start(): Promise<RunningTestServer> {
  const server = await startTestServer();
  servers.push(server);
  setExperiments(server.db, { workspaceConnections: true });
  server.workspaceConnections.start();
  return server;
}

async function api(
  server: RunningTestServer,
  method: string,
  path: string,
  body?: unknown,
  auth: { cookie: string } | null = null,
): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${server.baseUrl}${path}`, {
    method,
    headers: {
      ...(auth === null
        ? { authorization: server.localAuthorization }
        : { cookie: auth.cookie, origin: server.baseUrl }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

async function storedTokens(
  server: RunningTestServer,
  id: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  return JSON.parse(
    await readFile(
      join(server.deps.config.dataDir, "connections", `${id}.json`),
      "utf8",
    ),
  );
}

async function until<T>(
  read: () => Promise<T | null>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("timed out");
}

async function connectWithDevice(
  caller: RunningTestServer,
  target: RunningTestServer,
  scopes: string[],
): Promise<string> {
  const started = await api(caller, "POST", "/api/v1/connections/sign-ins", {
    url: target.baseUrl,
    name: "home",
    scopes,
    method: "device",
  });
  expect(started.status).toBe(200);
  const { flowId, userCode } = started.json as {
    flowId: string;
    userCode: string;
  };
  const approved = await api(
    target,
    "POST",
    "/api/v1/connections/incoming/device-approvals",
    { userCode, approve: true },
    { cookie: await signedInAppCookie(target) },
  );
  expect(approved.json).toMatchObject({ approved: true, scopes });
  const id = await until(async () => {
    const state = await api(
      caller,
      "GET",
      `/api/v1/connections/sign-ins/${flowId}`,
    );
    const body = state.json as { status: string; connection?: { id: string } };
    if (body.status === "failed") throw new Error(JSON.stringify(body));
    return body.connection?.id ?? null;
  });
  await until(async () => {
    const connection = await api(caller, "GET", `/api/v1/connections/${id}`);
    return (connection.json as { status: string }).status === "connected"
      ? true
      : null;
  });
  return id;
}

describe("workspace connections", () => {
  it("reaches the target's threads through the connection and only the scoped routes", async () => {
    const target = await start();
    const caller = await start();
    const { thread } = seedThreadFixture(target);
    const id = await connectWithDevice(caller, target, [
      "threads:read",
      "threads:tell",
    ]);
    const proxy = `/api/v1/connections/${id}/proxy`;

    const remote = await api(
      caller,
      "GET",
      `${proxy}/api/v1/threads/${thread.id}`,
    );
    expect(remote.status).toBe(200);
    expect(remote.json).toMatchObject({ id: thread.id });

    const located = await api(
      caller,
      "GET",
      `/api/v1/connections/locate-thread?threadId=${thread.id}`,
    );
    expect(located.json).toMatchObject({ connection: { id, name: "home" } });

    for (const [method, path] of [
      ["GET", "/api/v1/plugins"],
      ["GET", "/api/v1/access/credentials"],
      ["GET", "/api/v1/connections/incoming"],
      ["POST", `/api/v1/threads/${thread.id}/archive`],
      ["GET", `/api/v1/threads/${thread.id}/host-files/etc/hosts`],
    ] as const) {
      const refused = await api(caller, method, `${proxy}${path}`);
      expect(refused.status, `${method} ${path}`).toBe(403);
      expect(refused.json).toMatchObject({
        code: "connection_route_forbidden",
      });
    }

    const incoming = await api(target, "GET", "/api/v1/connections/incoming");
    expect(incoming.json).toMatchObject({
      connections: [
        { connected: true, scopes: ["threads:read", "threads:tell"] },
      ],
    });
  });

  it("refuses a route outside the granted scopes", async () => {
    const target = await start();
    const caller = await start();
    const { thread } = seedThreadFixture(target);
    const id = await connectWithDevice(caller, target, ["threads:read"]);
    const refused = await api(
      caller,
      "POST",
      `/api/v1/connections/${id}/proxy/api/v1/threads/${thread.id}/send`,
      { input: [{ type: "text", text: "hi" }] },
    );
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({ code: "insufficient_scope" });
  });

  it("lets a connection call only plugin RPC methods that declare a granted scope", async () => {
    const target = await start();
    const caller = await start();
    const rootDir = await mkdtemp(join(tmpdir(), "bb-connection-rpc-"));
    try {
      await writeFile(
        join(rootDir, "package.json"),
        JSON.stringify({
          name: "bb-plugin-connection-rpc",
          version: "0.1.0",
          bb: {
            name: "Connection RPC fixture",
            description: "Connection scope fixture",
            branding: { icon: "Zap" },
            server: "./server.ts",
          },
        }),
      );
      await writeFile(
        join(rootDir, "server.ts"),
        "export default function plugin() {}",
      );
      expect((await target.pluginService.installPath(rootDir)).status).toBe(
        "running",
      );
      const plugin = target.pluginService.getApi("connection-rpc");
      if (!plugin) throw new Error("fixture plugin did not start");
      plugin.rpc.register(
        defineRpcContract({
          read: {
            experimental_connectionScope: "threads:read",
            input: z.null(),
            output: z.string(),
          },
          tell: {
            experimental_connectionScope: "threads:tell",
            input: z.null(),
            output: z.string(),
          },
          secret: { input: z.null(), output: z.string() },
        }),
        { read: () => "read", tell: () => "tell", secret: () => "secret" },
      );
      const id = await connectWithDevice(caller, target, ["threads:read"]);
      const call = (method: string) =>
        api(
          caller,
          "POST",
          `/api/v1/connections/${id}/proxy/api/v1/plugins/connection-rpc/rpc/${method}`,
          null,
        );
      expect(await call("read")).toMatchObject({
        status: 200,
        json: { ok: true, result: "read" },
      });
      expect(await call("tell")).toMatchObject({
        status: 403,
        json: { ok: false, error: { code: "insufficient_scope" } },
      });
      expect(await call("secret")).toMatchObject({
        status: 403,
        json: { ok: false, error: { code: "connection_route_forbidden" } },
      });
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("ends the caller's connection when the target revokes it", async () => {
    const target = await start();
    const caller = await start();
    const { thread } = seedThreadFixture(target);
    const id = await connectWithDevice(caller, target, ["threads:read"]);
    const grants = await api(target, "GET", "/api/v1/connections/incoming");
    const grantId = (grants.json as { connections: { id: string }[] })
      .connections[0]!.id;

    expect(
      (await api(target, "DELETE", `/api/v1/connections/incoming/${grantId}`))
        .status,
    ).toBe(200);
    const revoked = await until(async () => {
      const connection = await api(caller, "GET", `/api/v1/connections/${id}`);
      const body = connection.json as { status: string };
      return body.status === "revoked" ? body : null;
    });
    expect(revoked).toMatchObject({ status: "revoked" });
    const refused = await api(
      caller,
      "GET",
      `/api/v1/connections/${id}/proxy/api/v1/threads/${thread.id}`,
    );
    expect(refused.status).toBe(409);
  });

  it("revokes the grant on the target when the caller removes the connection", async () => {
    const target = await start();
    const caller = await start();
    const id = await connectWithDevice(caller, target, ["threads:read"]);
    const removed = await api(caller, "DELETE", `/api/v1/connections/${id}`);
    expect(removed.json).toEqual({ removed: true, remoteRevoked: true });
    const incoming = await api(target, "GET", "/api/v1/connections/incoming");
    expect(incoming.json).toEqual({ connections: [] });
  });

  it("accepts the connection token only on the socket, not as an API credential", async () => {
    const target = await start();
    const caller = await start();
    setExperiments(target.db, { serverRoutes: true });
    setRequireSignIn(target.db, true);
    const id = await connectWithDevice(caller, target, ["threads:read"]);
    const { accessToken } = await storedTokens(caller, id);
    const response = await fetch(`${target.baseUrl}/api/v1/threads`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(response.status).toBe(401);
  });

  it("refuses a cross-site consent decision and keeps the issuer on the server's own origin", async () => {
    const target = await start();
    const decision = await fetch(
      `${target.baseUrl}/api/v1/connections/incoming/consents`,
      {
        method: "POST",
        headers: {
          cookie: await signedInAppCookie(target),
          origin: "https://evil.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          oauthQuery: "client_id=anything",
          approve: true,
        }),
      },
    );
    expect(decision.status).toBe(403);
    const metadata = await fetch(
      `${target.baseUrl}/.well-known/oauth-authorization-server`,
      { headers: { origin: "https://evil.example" } },
    );
    expect(await metadata.json()).toMatchObject({ issuer: target.baseUrl });
  });

  it("finishes a browser sign-in through the consent API and sends the browser to the app's result page", async () => {
    const target = await start();
    const caller = await start();
    const started = await api(caller, "POST", "/api/v1/connections/sign-ins", {
      url: target.baseUrl,
      name: "home",
      scopes: ["threads:read"],
      method: "browser",
    });
    expect(started.status).toBe(200);
    const { flowId, authorizationUrl } = started.json as {
      flowId: string;
      authorizationUrl: string;
    };
    const cookie = await signedInAppCookie(target);
    const authorized = await fetch(authorizationUrl, {
      redirect: "manual",
      headers: { cookie },
    });
    const { url: consentLocation } = (await authorized.json()) as {
      url: string;
    };
    const consentUrl = new URL(consentLocation, target.baseUrl);
    expect(consentUrl.pathname).toBe("/oauth/consent");
    const oauthQuery = consentUrl.search.slice(1);

    const view = await api(
      target,
      "GET",
      `/api/v1/connections/incoming/consents?${new URLSearchParams({ oauthQuery })}`,
      undefined,
      { cookie },
    );
    expect(view).toMatchObject({
      status: 200,
      json: {
        clientName: expect.stringContaining("bb on"),
        scopes: ["threads:read"],
        redirectHost: new URL(caller.baseUrl).host,
      },
    });

    const decided = await api(
      target,
      "POST",
      "/api/v1/connections/incoming/consents",
      { oauthQuery, approve: true },
      { cookie },
    );
    expect(decided.status).toBe(200);
    const callback = new URL(
      (decided.json as { redirectUrl: string }).redirectUrl,
    );
    expect(callback.origin).toBe(caller.baseUrl);
    expect(callback.searchParams.get("state")).toBe(flowId);

    const landed = await fetch(callback, { redirect: "manual" });
    expect(landed.status).toBe(302);
    expect(landed.headers.get("location")).toBe(
      `/oauth/result?flow=${encodeURIComponent(flowId)}`,
    );
    expect(
      await api(caller, "GET", `/api/v1/connections/sign-ins/${flowId}`),
    ).toMatchObject({
      status: 200,
      json: { status: "connected", connection: { name: "home" } },
    });
  });

  it("keeps tokens in 0600 files instead of the database", async () => {
    const target = await start();
    const caller = await start();
    const id = await connectWithDevice(caller, target, ["threads:read"]);
    const dir = join(caller.deps.config.dataDir, "connections");
    const file = join(dir, `${id}.json`);
    if (process.platform !== "win32") {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
    }
    const tokens = await storedTokens(caller, id);
    expect(tokens.refreshToken).toMatch(/^bbwr_/u);
    const columns = caller.db.$client
      .prepare<[], { name: string }>(
        "SELECT name FROM pragma_table_info('workspace_connections')",
      )
      .all()
      .map((column) => column.name);
    expect(columns).not.toContain("access_token");
    expect(columns).not.toContain("refresh_token");
    expect(
      JSON.stringify(
        caller.db.$client.prepare("SELECT * FROM workspace_connections").all(),
      ),
    ).not.toContain(tokens.refreshToken);

    await api(caller, "DELETE", `/api/v1/connections/${id}`);
    expect(await readdir(dir)).not.toContain(`${id}.json`);
  });

  it("holds every connection when the data directory was copied, until the owner resumes", async () => {
    const target = await start();
    const caller = await start();
    const id = await connectWithDevice(caller, target, ["threads:read"]);
    caller.workspaceConnections.stop();
    await writeFile(
      join(caller.deps.config.dataDir, "connections", "placement.json"),
      JSON.stringify({ device: 1, inode: 1 }),
    );
    caller.workspaceConnections.start();
    const held = await until(async () => {
      const connection = (await api(caller, "GET", `/api/v1/connections/${id}`))
        .json as { status: string; lastError: string | null };
      return connection.status === "held" ? connection : null;
    });
    expect(held.lastError).toContain("bb connection resume");
    const incoming = await api(target, "GET", "/api/v1/connections/incoming");
    expect(incoming.json).toMatchObject({
      connections: [{ connected: false }],
    });

    const byLocalToken = await api(
      caller,
      "POST",
      "/api/v1/connections/resume",
    );
    expect(byLocalToken).toMatchObject({
      status: 403,
      json: { code: "signed_in_session_required" },
    });
    const resumed = await api(
      caller,
      "POST",
      "/api/v1/connections/resume",
      undefined,
      { cookie: await signedInAppCookie(caller) },
    );
    expect(resumed.status).toBe(200);
    await until(async () => {
      const connection = await api(caller, "GET", `/api/v1/connections/${id}`);
      return (connection.json as { status: string }).status === "connected"
        ? true
        : null;
    });
  });

  it("identifies a workspace by its server ID and fails over to its other routes", async () => {
    const target = await start();
    const caller = await start();
    const id = await connectWithDevice(caller, target, ["threads:read"]);
    const again = await api(caller, "POST", "/api/v1/connections/sign-ins", {
      url: target.baseUrl.replace("127.0.0.1", "localhost"),
      name: "home-again",
      scopes: ["threads:read"],
      method: "device",
    });
    expect(again).toMatchObject({
      status: 409,
      json: { code: "workspace_already_connected" },
    });

    caller.workspaceConnections.stop();
    caller.db.$client
      .prepare("UPDATE workspace_connections SET url = ?, routes = ?")
      .run("http://127.0.0.1:9", JSON.stringify([target.baseUrl]));
    caller.workspaceConnections.start();
    const connected = await until(async () => {
      const connection = (await api(caller, "GET", `/api/v1/connections/${id}`))
        .json as { status: string; url: string };
      return connection.status === "connected" ? connection : null;
    });
    expect(connected.url).toBe(target.baseUrl);

    const other = await start();
    caller.workspaceConnections.stop();
    caller.db.$client
      .prepare("UPDATE workspace_connections SET url = ?, routes = ?")
      .run(other.baseUrl, "[]");
    caller.workspaceConnections.start();
    const refused = await until(async () => {
      const connection = (await api(caller, "GET", `/api/v1/connections/${id}`))
        .json as { status: string; lastError: string | null };
      return connection.lastError === null ? null : connection;
    });
    expect(refused.status).toBe("offline");
    expect(refused.lastError).toContain("different bb");
  });

  it("refuses connection sign-ins and approvals from a verified agent", async () => {
    const target = await start();
    const caller = await start();
    const { thread } = seedThreadFixture(caller);
    const agentHeaders = {
      authorization: caller.localAuthorization,
      "content-type": "application/json",
      "x-bb-cli": "1",
      "x-bb-caller-thread": thread.id,
      "x-bb-caller-thread-token": caller.deps.threadTokens.issue(thread.id),
    };
    const started = await fetch(
      `${caller.baseUrl}/api/v1/connections/sign-ins`,
      {
        method: "POST",
        headers: agentHeaders,
        body: JSON.stringify({
          url: target.baseUrl,
          name: "home",
          scopes: ["threads:read"],
          method: "device",
        }),
      },
    );
    expect(started.status).toBe(403);
    expect(await started.json()).toMatchObject({
      code: "connection_needs_person",
    });
    const { thread: targetThread } = seedThreadFixture(target);
    const approved = await fetch(
      `${target.baseUrl}/api/v1/connections/incoming/device-approvals`,
      {
        method: "POST",
        headers: {
          ...agentHeaders,
          authorization: target.localAuthorization,
          "x-bb-caller-thread": targetThread.id,
          "x-bb-caller-thread-token": target.deps.threadTokens.issue(
            targetThread.id,
          ),
        },
        body: JSON.stringify({ userCode: "ABCD-EFGH", approve: true }),
      },
    );
    expect(approved.status).toBe(403);
  });

  it("announces each approved connection on the target", async () => {
    const target = await start();
    const caller = await start();
    const notices: unknown[] = [];
    target.workspaceConnections.oauth.onConnectionApproved((notice) =>
      notices.push(notice),
    );
    await connectWithDevice(caller, target, ["threads:read"]);
    expect(notices).toEqual([
      expect.objectContaining({ scopes: ["threads:read"] }),
    ]);
  });

  it("serves OAuth only on an HTTPS issuer unless the issuer is loopback", async () => {
    const target = await start();
    const behindProxy = (proto: string) =>
      fetch(`${target.baseUrl}/.well-known/oauth-authorization-server`, {
        headers: {
          "x-forwarded-host": "bb.example.test",
          "x-forwarded-proto": proto,
        },
      });
    const plain = await behindProxy("http");
    expect(plain.status).toBe(400);
    expect(await plain.json()).toMatchObject({ error: "invalid_request" });
    const secure = await behindProxy("https");
    expect(await secure.json()).toMatchObject({
      issuer: "https://bb.example.test",
      bb_connection_endpoint: "wss://bb.example.test/api/v1/connections/socket",
    });

    const caller = await start();
    const insecure = await api(caller, "POST", "/api/v1/connections/sign-ins", {
      url: "http://bb.example.test",
      name: "lan",
      scopes: ["threads:read"],
      method: "device",
    });
    expect(insecure).toMatchObject({
      status: 400,
      json: { code: "insecure_workspace_url" },
    });
  });

  it("rate-limits client registration per forwarded client, not per proxy", async () => {
    const target = await start();
    const registerFrom = (client: string) =>
      fetch(`${target.baseUrl}/oauth2/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": client,
        },
        body: JSON.stringify({
          client_name: "rate limit probe",
          redirect_uris: ["http://127.0.0.1/unused"],
          token_endpoint_auth_method: "none",
        }),
      }).then((response) => response.status);
    const first = [];
    for (let index = 0; index < 6; index += 1) {
      first.push(await registerFrom("203.0.113.7"));
    }
    expect(first).toEqual([201, 201, 201, 201, 201, 429]);
    expect(await registerFrom("198.51.100.4")).toBe(201);
  });

  it("prunes registered clients that never received tokens", async () => {
    const target = await start();
    const caller = await start();
    const id = await connectWithDevice(caller, target, ["threads:read"]);
    const orphan = await fetch(`${target.baseUrl}/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "abandoned",
        redirect_uris: ["http://127.0.0.1/unused"],
        token_endpoint_auth_method: "none",
      }),
    });
    const { client_id: orphanId } = (await orphan.json()) as {
      client_id: string;
    };
    target.db.$client
      .prepare("UPDATE oauthClient SET createdAt = ?")
      .run(Date.now() - 2 * 60 * 60_000);
    target.workspaceConnections.oauth.sweep();
    const clients = target.db.$client
      .prepare<[], { clientId: string }>("SELECT clientId FROM oauthClient")
      .all()
      .map((row) => row.clientId);
    expect(clients).not.toContain(orphanId);
    expect(clients).toHaveLength(1);
    const connection = await api(caller, "GET", `/api/v1/connections/${id}`);
    expect(connection.json).toMatchObject({ status: "connected" });
  });

  it("strips bidi controls from a client name shown for approval", async () => {
    const target = await start();
    const registered = await fetch(`${target.baseUrl}/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "bb on \u202Eevil\u202C laptop",
        redirect_uris: ["http://127.0.0.1/unused"],
        grant_types: ["urn:ietf:params:oauth:grant-type:device_code"],
        token_endpoint_auth_method: "none",
      }),
    });
    const { client_id: clientId } = (await registered.json()) as {
      client_id: string;
    };
    const device = await fetch(`${target.baseUrl}/device/code`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, scope: "threads:read" }),
    });
    const { user_code: userCode } = (await device.json()) as {
      user_code: string;
    };
    const view = await api(
      target,
      "GET",
      `/api/v1/connections/incoming/device-approvals?${new URLSearchParams({ userCode })}`,
      undefined,
      { cookie: await signedInAppCookie(target) },
    );
    const { clientName } = view.json as { clientName: string };
    expect(clientName).toBe("bb on evil laptop");
    expect(clientName).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/u);
  });

  it("accepts approvals and resumes only from a signed-in browser or desktop session", async () => {
    const target = await start();
    const caller = await start();
    const started = await api(caller, "POST", "/api/v1/connections/sign-ins", {
      url: target.baseUrl,
      name: "home",
      scopes: ["threads:read"],
      method: "device",
    });
    const { userCode } = started.json as { userCode: string };

    const byLocalToken = await api(
      target,
      "POST",
      "/api/v1/connections/incoming/device-approvals",
      { userCode, approve: true },
    );
    expect(byLocalToken).toMatchObject({
      status: 403,
      json: { code: "signed_in_session_required" },
    });
    const anonymous = await fetch(
      `${target.baseUrl}/api/v1/connections/incoming/device-approvals`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userCode, approve: true }),
      },
    );
    expect(anonymous.status).toBe(403);
    for (const [method, path, body] of [
      [
        "GET",
        `/api/v1/connections/incoming/device-approvals?${new URLSearchParams({ userCode })}`,
        undefined,
      ],
      [
        "GET",
        "/api/v1/connections/incoming/consents?oauthQuery=client_id%3Danything",
        undefined,
      ],
      [
        "POST",
        "/api/v1/connections/incoming/consents",
        { oauthQuery: "client_id=anything", approve: true },
      ],
      ["POST", "/api/v1/connections/resume", undefined],
    ] as const) {
      expect(await api(target, method, path, body), path).toMatchObject({
        status: 403,
        json: { code: "signed_in_session_required" },
      });
    }
    expect(target.workspaceConnections.oauth.listGrants()).toEqual([]);

    const cookie = { cookie: await signedInAppCookie(target) };
    const view = await api(
      target,
      "GET",
      `/api/v1/connections/incoming/device-approvals?${new URLSearchParams({ userCode })}`,
      undefined,
      cookie,
    );
    expect(view).toMatchObject({
      status: 200,
      json: { scopes: ["threads:read"], redirectHost: null },
    });
    const approved = await api(
      target,
      "POST",
      "/api/v1/connections/incoming/device-approvals",
      { userCode, approve: true },
      cookie,
    );
    expect(approved.json).toMatchObject({ approved: true });
    expect(
      await api(
        target,
        "GET",
        `/api/v1/connections/incoming/device-approvals?${new URLSearchParams({ userCode })}`,
        undefined,
        cookie,
      ),
    ).toMatchObject({ status: 404, json: { code: "device_code_not_found" } });
  });

  it("sends a tell as the bb user who approved the connection", async () => {
    const target = await start();
    const caller = await start();
    const { thread } = seedThreadFixture(target);
    const id = await connectWithDevice(caller, target, [
      "threads:read",
      "threads:tell",
    ]);
    const incoming = await api(target, "GET", "/api/v1/connections/incoming");
    expect(incoming.json).toMatchObject({
      connections: [{ userId: getOwnerUserId(target.db) }],
    });
    const sent = await api(
      caller,
      "POST",
      `/api/v1/connections/${id}/proxy/api/v1/threads/${thread.id}/send`,
      {
        input: [{ type: "text", text: "from the laptop" }],
        mode: "queue-if-active",
        model: "gpt-5-mini",
        sendAt: Date.now() + 3_600_000,
      },
    );
    expect(sent.json).toMatchObject({ ok: true, delivery: "queued" });
    expect(
      target.db.$client
        .prepare(
          "SELECT sender_user_id AS senderUserId FROM queued_thread_messages WHERE thread_id = ?",
        )
        .all(thread.id),
    ).toEqual([{ senderUserId: getOwnerUserId(target.db) }]);
  });

  it("refuses a connection revoked while the caller was offline on its next dial", async () => {
    const target = await start();
    const caller = await start();
    const id = await connectWithDevice(caller, target, ["threads:read"]);
    caller.workspaceConnections.stop();
    const grantId = target.workspaceConnections.oauth.listGrants()[0]!.id;
    expect(target.workspaceConnections.oauth.revokeGrant(grantId)).toBe(true);
    caller.workspaceConnections.start();
    const revoked = await until(async () => {
      const connection = (await api(caller, "GET", `/api/v1/connections/${id}`))
        .json as { status: string };
      return connection.status === "revoked" ? connection : null;
    });
    expect(revoked).toMatchObject({ status: "revoked" });
  });

  it("stops serving and dialing while workspaceConnections is off, keeps the connection, and resumes when it is on", async () => {
    const target = await start();
    const caller = await start();
    const id = await connectWithDevice(caller, target, ["threads:read"]);
    const setExperiment = (server: RunningTestServer, on: boolean) =>
      api(server, "PUT", "/api/v1/settings/experiments", {
        workspaceConnections: on,
      });
    const status = async () =>
      (await api(caller, "GET", `/api/v1/connections/${id}`)).json as {
        status: string;
        lastError: string | null;
      };

    expect((await setExperiment(target, false)).status).toBe(200);
    const refused = await until(async () => {
      const connection = await status();
      return connection.lastError?.includes("workspaceConnections")
        ? connection
        : null;
    });
    expect(refused.status).toBe("offline");
    const metadata = await fetch(
      `${target.baseUrl}/.well-known/oauth-authorization-server`,
    );
    expect(metadata.status).toBe(403);
    expect(await metadata.json()).toMatchObject({
      error: "workspace_connections_disabled",
      error_description: expect.stringContaining(
        "bb settings experiment workspaceConnections true",
      ),
    });
    for (const path of ["/oauth2/register", "/device/code"]) {
      expect(
        (await fetch(`${target.baseUrl}${path}`, { method: "POST" })).status,
        path,
      ).toBe(403);
    }
    for (const path of [
      "/api/v1/connections",
      "/api/v1/connections/incoming",
      "/api/v1/connections/incoming/device-approvals?userCode=ABCD-EFGH",
      "/api/v1/connections/socket",
    ]) {
      expect(await api(target, "GET", path), path).toMatchObject({
        status: 403,
        json: { code: "workspace_connections_disabled" },
      });
    }
    expect(target.workspaceConnections.oauth.listGrants()).toHaveLength(1);

    expect((await setExperiment(target, true)).status).toBe(200);
    await until(
      async () => ((await status()).status === "connected" ? true : null),
      40_000,
    );

    expect((await setExperiment(caller, false)).status).toBe(200);
    expect(await api(caller, "GET", "/api/v1/connections")).toMatchObject({
      status: 403,
      json: { code: "workspace_connections_disabled" },
    });
    await until(async () => {
      const incoming = target.workspaceConnections.incoming.list();
      return incoming[0]?.connected === false ? true : null;
    });
    expect(
      caller.db.$client
        .prepare("SELECT count(*) AS count FROM workspace_connections")
        .get(),
    ).toEqual({ count: 1 });

    expect((await setExperiment(caller, true)).status).toBe(200);
    await until(async () =>
      (await status()).status === "connected" ? true : null,
    );
  }, 60_000);
});
