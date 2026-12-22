import { createMigratedConnection } from "@bb/db/testing";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { resolveRequestAccess } from "../src/request-access.js";
import { createAccessService } from "../src/services/access/access-service.js";
import {
  captureTrustedRemoteAddress,
  getTrustedRemoteAddress,
  captureRequestSource,
  getRequestAuth,
  resolveRequestAccessRoute,
  TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY,
} from "../src/request-context.js";
import { createPluginRpcCallerRegistry } from "../src/services/plugins/plugin-rpc-caller.js";

describe("request context", () => {
  it.each([
    ["/api/v1/threads", "10.0.0.5", {}, "direct"],
    ["/api/v1/threads", "127.0.0.1", {}, "direct"],
    [
      "/api/v1/threads",
      "127.0.0.1",
      { authorization: "Bearer bbl_local" },
      "loopback",
    ],
    [
      "/api/v1/threads",
      "127.0.0.1",
      { "x-forwarded-for": "10.0.0.5" },
      "direct",
    ],
    [
      "/api/v1/threads",
      "127.0.0.1",
      { "x-bb-tunnel-marker": "marker", "x-bb-gate-auth": "session" },
      "connect",
    ],
    ["/internal/session/events", "10.0.0.5", {}, null],
  ])(
    "labels %s from %s with %j as %s",
    async (path, remoteAddress, headers, expected) => {
      const access = createAccessService({
        db: createMigratedConnection(),
        localToken: "bbl_local",
        signingKey: "test-signing-key",
      });
      const app = new Hono();
      app.use("*", async (context, next) => {
        captureTrustedRemoteAddress(context);
        await resolveRequestAccess(
          context,
          {
            access: {
              ...access,
              isTunnelMarker: (value) => value === "marker",
            },
            config: { serverPort: 3334 },
            machineAuth: { verifyDaemonHostKey: async () => null },
            isPluginCallerToken: () => false,
            requireSignIn: () => true,
          },
          getTrustedRemoteAddress(context),
        );
        await next();
      });
      app.all("*", (context) =>
        context.json({ route: resolveRequestAccessRoute(context) }),
      );

      const response = await app.fetch(
        new Request(`http://127.0.0.1:3334${path}`, { headers }),
        { incoming: { socket: { remoteAddress } } },
      );

      await expect(response.json()).resolves.toEqual({ route: expected });
    },
  );

  it("captures the trusted remote address from node connection metadata", async () => {
    const app = new Hono();
    app.use("*", async (context, next) => {
      captureTrustedRemoteAddress(context);
      await next();
    });
    app.get("/", (context) =>
      context.json({
        address: getTrustedRemoteAddress(context),
      }),
    );

    const response = await app.fetch(new Request("http://example.test/"), {
      incoming: {
        socket: {
          remoteAddress: "127.0.0.1",
        },
      },
    });

    await expect(response.json()).resolves.toEqual({
      address: "127.0.0.1",
    });
  });

  it("stores undefined when connection metadata is unavailable", async () => {
    const app = new Hono();
    app.get("/", (context) => {
      captureTrustedRemoteAddress(context);
      return context.json({
        hasAddress:
          context.get(TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY) !== undefined,
      });
    });

    const response = await app.request("/");

    await expect(response.json()).resolves.toEqual({
      hasAddress: false,
    });
  });

  describe("getRequestAuth", () => {
    const callers = createPluginRpcCallerRegistry();
    const pluginX = callers.issue("plugin-x");
    const revoked = callers.issue("plugin-y");
    revoked.revoke();

    async function authFor(
      headers: Record<string, string>,
      remoteAddress = "127.0.0.1",
    ) {
      const access = createAccessService({
        db: createMigratedConnection(),
        localToken: "bbl_local",
        signingKey: "test-signing-key",
      });
      const app = new Hono();
      app.use("*", async (context, next) => {
        captureTrustedRemoteAddress(context);
        await resolveRequestAccess(
          context,
          {
            access: {
              ...access,
              isTunnelMarker: (value) => value === "marker",
            },
            config: { serverPort: 3334 },
            machineAuth: { verifyDaemonHostKey: async () => null },
            isPluginCallerToken: (token) => {
              const resolution = callers.resolve(token);
              return resolution.ok && resolution.caller.kind === "plugin";
            },
            requireSignIn: () => true,
          },
          getTrustedRemoteAddress(context),
        );
        captureRequestSource(context, {
          resolvePluginCaller: callers.resolve,
          threadTokens: {
            verify: ({ threadId, token }) =>
              threadId === "thr_agent" && token === "agent-token",
          },
        });
        await next();
      });
      app.all("*", (context) => context.json(getRequestAuth(context)));
      const response = await app.fetch(
        new Request("http://127.0.0.1:3334/api/v1/threads/t/send", {
          headers,
        }),
        { incoming: { socket: { remoteAddress } } },
      );
      return response.json();
    }

    it.each([
      [{ authorization: "Bearer bbl_local" }, { kind: "local" }],
      [
        {
          authorization: "Bearer bbl_local",
          "x-bb-cli": "1",
          "x-bb-caller-thread": "thr_x",
          "x-bb-app-surface": "desktop",
        },
        { kind: "local" },
      ],
      [
        {
          authorization: "Bearer bbl_local",
          "x-bb-cli": "1",
          "x-bb-caller-thread": "thr_agent",
          "x-bb-caller-thread-token": "agent-token",
        },
        { kind: "local" },
      ],
      [
        { authorization: "Bearer bbl_local", "x-bb-gate-auth": "session" },
        { kind: "local" },
      ],
      [
        { "x-bb-tunnel-marker": "marker", "x-bb-gate-auth": "session" },
        { kind: "connect-session", accountId: null },
      ],
      [
        {
          "x-bb-tunnel-marker": "marker",
          "x-bb-gate-auth": "session",
          "x-bb-gate-account": "usr_owner",
        },
        { kind: "connect-session", accountId: "usr_owner" },
      ],
      [
        {
          "x-bb-tunnel-marker": "guess",
          "x-bb-gate-auth": "session",
          "x-bb-gate-account": "usr_forged",
        },
        { kind: "unauthenticated" },
      ],
      [
        {
          "x-bb-tunnel-marker": "marker",
          "x-bb-gate-auth": "machine",
          "x-bb-gate-machine-id": "m1",
        },
        { kind: "machine" },
      ],
      [
        {
          "x-bb-tunnel-marker": "marker",
          "x-bb-gate-auth": "oauth",
          "x-bb-gate-oauth-scope": "threads:write",
        },
        { kind: "oauth" },
      ],
      [
        { "x-bb-plugin-caller": pluginX.token },
        { kind: "plugin", pluginId: "plugin-x" },
      ],
      [{ "x-bb-plugin-caller": revoked.token }, { kind: "unauthenticated" }],
      [
        {
          authorization: "Bearer bbl_local",
          "x-bb-plugin-caller": "forged",
        },
        { kind: "local" },
      ],
    ])("records %j as %j", async (headers, expected) => {
      await expect(authFor(headers)).resolves.toEqual(expected);
    });

    it("names the plugin whose token signed the request, not one a header names", async () => {
      await expect(
        authFor({
          "x-bb-plugin-caller": pluginX.token,
          "x-bb-plugin-id": "plugin-y",
        }),
      ).resolves.toEqual({ kind: "plugin", pluginId: "plugin-x" });
    });
  });
});
