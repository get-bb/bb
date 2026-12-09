import { createHash, randomBytes } from "node:crypto";
import { getOwnerUserId, setExperiments } from "@bb/db";
import { afterEach, describe, expect, it } from "vitest";
import { peerInterfaceResource } from "../../src/services/connections/peer.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";
import { signedInAppCookie } from "../helpers/app-session.js";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REDIRECT_URI = "http://localhost:9/cb";
const servers: RunningTestServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close();
});

async function start(): Promise<RunningTestServer> {
  const server = await startTestServer();
  servers.push(server);
  setExperiments(server.db, { workspaceConnections: true });
  return server;
}

function peerResource(server: RunningTestServer): string {
  return peerInterfaceResource(server.workspaceConnections.serverId());
}

async function form(
  server: RunningTestServer,
  path: string,
  body: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`${server.baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : {} };
}

async function register(
  server: RunningTestServer,
  grantTypes: string[],
): Promise<string> {
  const response = await fetch(`${server.baseUrl}/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "bb on test",
      redirect_uris: [REDIRECT_URI],
      grant_types: grantTypes,
      token_endpoint_auth_method: "none",
    }),
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { client_id: string };
  return body.client_id;
}

async function deviceTokens(
  server: RunningTestServer,
  clientId: string,
  resource: string | null = peerResource(server),
) {
  const device = await form(server, "/device/code", {
    client_id: clientId,
    scope: "threads:read offline_access",
    ...(resource === null ? {} : { resource }),
  });
  expect(device.status).toBe(200);
  const approve = await fetch(
    `${server.baseUrl}/api/v1/connections/incoming/device-approvals`,
    {
      method: "POST",
      headers: {
        cookie: await signedInAppCookie(server),
        origin: server.baseUrl,
        "content-type": "application/json",
      },
      body: JSON.stringify({ userCode: device.json.user_code, approve: true }),
    },
  );
  expect(await approve.json()).toMatchObject({
    approved: true,
    scopes: ["threads:read"],
  });
  const tokens = await form(server, "/oauth2/token", {
    grant_type: DEVICE_GRANT,
    device_code: String(device.json.device_code),
    client_id: clientId,
    ...(resource === null ? {} : { resource }),
  });
  expect(tokens.status).toBe(200);
  return tokens.json as { access_token: string; refresh_token: string };
}

describe("workspace connection OAuth on Better Auth", () => {
  it("issues device tokens, replays a reused refresh inside the grace window, and revokes the whole grant", async () => {
    const target = await start();
    const clientId = await register(target, [DEVICE_GRANT, "refresh_token"]);
    const tokens = await deviceTokens(target, clientId);
    expect(tokens.access_token).toMatch(/^bbwa_/u);
    expect(tokens.refresh_token).toMatch(/^bbwr_/u);

    const refresh = {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      resource: peerResource(target),
    };
    const first = await form(target, "/oauth2/token", refresh);
    const retried = await form(target, "/oauth2/token", refresh);
    expect(retried.json).toEqual(first.json);
    expect(target.workspaceConnections.oauth.listGrants()).toHaveLength(1);

    const revoked = await form(target, "/oauth2/revoke", {
      token: String(first.json.refresh_token),
      client_id: clientId,
    });
    expect(revoked.status).toBe(200);
    expect(target.workspaceConnections.oauth.listGrants()).toEqual([]);
    expect(
      target.workspaceConnections.oauth.verifyAccessToken(
        String(first.json.access_token),
      ),
    ).toBeNull();
  });

  it("runs authorization code + PKCE through bb's consent API and refuses code replay", async () => {
    const target = await start();
    const clientId = await register(target, [
      "authorization_code",
      "refresh_token",
    ]);
    const verifier = randomBytes(32).toString("base64url");
    const authorize = new URL(`${target.baseUrl}/oauth2/authorize`);
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      scope: "threads:read offline_access",
      resource: peerResource(target),
      state: "st",
    })) {
      authorize.searchParams.set(key, value);
    }
    const cookie = await signedInAppCookie(target);
    const started = await fetch(authorize, {
      redirect: "manual",
      headers: { cookie },
    });
    const startedBody = (await started.json()) as { url: string };
    const consentUrl = new URL(startedBody.url, target.baseUrl);
    expect(consentUrl.pathname).toBe("/oauth/consent");

    const consentQuery = consentUrl.search.slice(1);
    const consentView = await fetch(
      `${target.baseUrl}/api/v1/connections/incoming/consents?${new URLSearchParams({ oauthQuery: consentQuery })}`,
      { headers: { cookie } },
    );
    expect(await consentView.json()).toMatchObject({
      clientName: "bb on test",
      scopes: ["threads:read"],
      redirectHost: "localhost:9",
    });

    const decided = await fetch(
      `${target.baseUrl}/api/v1/connections/incoming/consents`,
      {
        method: "POST",
        headers: {
          cookie,
          origin: target.baseUrl,
          "content-type": "application/json",
        },
        body: JSON.stringify({ oauthQuery: consentQuery, approve: true }),
      },
    );
    expect(decided.status).toBe(200);
    const { redirectUrl } = (await decided.json()) as { redirectUrl: string };
    const callback = new URL(redirectUrl);
    expect(callback.searchParams.get("state")).toBe("st");
    expect(callback.searchParams.get("iss")).toBe(target.baseUrl);
    const exchange = {
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      resource: peerResource(target),
    };
    const tokens = await form(target, "/oauth2/token", exchange);
    expect(tokens.status).toBe(200);
    expect(tokens.json.scope).toBe("threads:read offline_access");
    const replayed = await form(target, "/oauth2/token", exchange);
    expect(replayed.json.error).toBe("invalid_grant");
  });

  it("binds each token to this workspace's peer interface and the approving bb user", async () => {
    const target = await start();
    const other = await start();
    const oauth = target.workspaceConnections.oauth;

    const bound = await deviceTokens(
      target,
      await register(target, [DEVICE_GRANT, "refresh_token"]),
    );
    expect(oauth.verifyAccessToken(bound.access_token)).toMatchObject({
      userId: getOwnerUserId(target.db),
      scopes: ["threads:read"],
    });
    expect(oauth.listGrants()).toMatchObject([
      { userId: getOwnerUserId(target.db) },
    ]);

    const unbound = await deviceTokens(
      target,
      await register(target, [DEVICE_GRANT, "refresh_token"]),
      null,
    );
    expect(oauth.verifyAccessToken(unbound.access_token)).toBeNull();

    const elsewhere = await form(target, "/device/code", {
      client_id: await register(target, [DEVICE_GRANT, "refresh_token"]),
      scope: "threads:read offline_access",
      resource: peerResource(other),
    });
    expect(elsewhere.json.error).toBe("invalid_target");
  });

  it("drops stored scopes it no longer knows instead of rejecting the token", async () => {
    const target = await start();
    const clientId = await register(target, [DEVICE_GRANT, "refresh_token"]);
    const tokens = await deviceTokens(target, clientId);
    const stored = JSON.stringify([
      "threads:read",
      "threads:renamed",
      "offline_access",
    ]);
    for (const table of [
      "oauthClient",
      "oauthAccessToken",
      "oauthRefreshToken",
    ]) {
      target.db.$client.prepare(`UPDATE "${table}" SET scopes = ?`).run(stored);
    }

    expect(
      target.workspaceConnections.oauth.verifyAccessToken(tokens.access_token),
    ).toMatchObject({ scopes: ["threads:read"] });
    expect(target.workspaceConnections.oauth.listGrants()).toMatchObject([
      { scopes: ["threads:read"] },
    ]);
    const refreshed = await form(target, "/oauth2/token", {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      resource: peerResource(target),
    });
    expect(refreshed.status).toBe(200);
    expect(
      target.workspaceConnections.oauth.verifyAccessToken(
        String(refreshed.json.access_token),
      ),
    ).toMatchObject({ scopes: ["threads:read"] });
  });
});
