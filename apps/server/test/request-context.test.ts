import { createMigratedConnection } from "@bb/db/testing";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { resolveRequestAccess } from "../src/request-access.js";
import { createAccessService } from "../src/services/access/access-service.js";
import {
  captureTrustedRemoteAddress,
  getTrustedRemoteAddress,
  resolveRequestAccessRoute,
  TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY,
} from "../src/request-context.js";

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
      const db = createMigratedConnection();
      const access = createAccessService({
        db,
        localToken: "bbl_local",
        signingKey: "test-signing-key",
      });
      const app = new Hono();
      app.use("*", async (context, next) => {
        captureTrustedRemoteAddress(context);
        await resolveRequestAccess(
          context,
          {
            db,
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
});
