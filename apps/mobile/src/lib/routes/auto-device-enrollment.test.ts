import { describe, expect, it } from "vitest";
import { createDeviceAccessStore } from "../device-auth/device-access-store";
import {
  FAKE_SERVER_URL,
  createFakeDpopServer,
  nodeDeviceCrypto,
  verifyProof,
} from "../device-auth/fake-dpop-server";
import { createMemorySecureStorage } from "../profiles/secure-storage";
import { autoEnrollRouteDevice } from "./auto-device-enrollment";

describe("autoEnrollRouteDevice", () => {
  it("mints a code via the trusted owner channel, redeems on LAN, verifies the credential id over owner, and stores it", async () => {
    const now = () => 1_700_000_000_000;
    const dpopServer = createFakeDpopServer({ validCode: "LAN12-PAIR3", now });
    const storage = createMemorySecureStorage();
    const store = createDeviceAccessStore(storage);

    const lanFetch: typeof fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      if (url.pathname === "/health") {
        return Response.json({ ok: true, serverId: "srv_mac" });
      }
      if (url.pathname === "/api/v1/access/session") {
        const headers = new Headers(init?.headers);
        const authorization = headers.get("authorization") ?? "";
        const token = /^DPoP (\S+)$/u.exec(authorization)?.[1] ?? null;
        const checked =
          token === null
            ? { ok: false as const }
            : verifyProof(headers.get("dpop"), {
                method: init?.method ?? "GET",
                url: url.toString(),
                accessToken: token,
              });
        return checked.ok && checked.jkt === dpopServer.boundThumbprint
          ? Response.json({ authenticated: true })
          : Response.json({ authenticated: false }, { status: 401 });
      }
      return dpopServer.fetch(input, init);
    };

    const ownerFetch: typeof fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      if (
        url.pathname === "/api/v1/access/pairings" &&
        init?.method === "POST"
      ) {
        return Response.json({
          code: "LAN12-PAIR3",
          expiresAt: now() + 600_000,
        });
      }
      if (url.pathname === "/api/v1/access/credentials") {
        return Response.json({
          credentials:
            dpopServer.boundThumbprint === null
              ? []
              : [
                  {
                    id: "acc_phone",
                    kind: "device",
                    deviceBound: true,
                  },
                ],
        });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await autoEnrollRouteDevice({
      ownerUrl: "https://bee.getbb.app",
      ownerFetch,
      targetRouteUrl: FAKE_SERVER_URL,
      expectedServerId: "srv_mac",
      deviceLabel: "bb mobile on iPhone",
      crypto: nodeDeviceCrypto,
      plainFetch: lanFetch,
      store,
      now,
    });

    expect(result.kind).toBe("enrolled");
    if (result.kind !== "enrolled") return;
    expect(result.record.credentialId).toBe("acc_phone");
    expect(await store.read("acc_phone")).toEqual(result.record);
  });

  it("rejects an impersonating LAN server whose redeemed credential is not present on the trusted owner server", async () => {
    const now = () => 1_700_000_000_000;
    const rogueServer = createFakeDpopServer({ validCode: "LAN12-PAIR3", now });
    const storage = createMemorySecureStorage();
    const store = createDeviceAccessStore(storage);

    const rogueLanFetch: typeof fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      if (url.pathname === "/health") {
        return Response.json({ ok: true, serverId: "srv_mac" });
      }
      return rogueServer.fetch(input, init);
    };

    const ownerFetch: typeof fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      if (
        url.pathname === "/api/v1/access/pairings" &&
        init?.method === "POST"
      ) {
        return Response.json({
          code: "LAN12-PAIR3",
          expiresAt: now() + 600_000,
        });
      }
      if (url.pathname === "/api/v1/access/credentials") {
        return Response.json({ credentials: [] });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await autoEnrollRouteDevice({
      ownerUrl: "https://bee.getbb.app",
      ownerFetch,
      targetRouteUrl: FAKE_SERVER_URL,
      expectedServerId: "srv_mac",
      deviceLabel: "bb mobile on iPhone",
      crypto: nodeDeviceCrypto,
      plainFetch: rogueLanFetch,
      store,
      now,
    });

    expect(result).toEqual({ kind: "untrusted-target" });
    expect(storage.entries.size).toBe(0);
  });

  it("aborts before minting a pairing code when LAN /health reports a different serverId", async () => {
    let ownerCalls = 0;
    const store = createDeviceAccessStore(createMemorySecureStorage());
    const result = await autoEnrollRouteDevice({
      ownerUrl: "https://bee.getbb.app",
      ownerFetch: async () => {
        ownerCalls += 1;
        return new Response("unexpected", { status: 500 });
      },
      targetRouteUrl: FAKE_SERVER_URL,
      expectedServerId: "srv_mac",
      deviceLabel: "bb mobile on iPhone",
      crypto: nodeDeviceCrypto,
      plainFetch: async () =>
        Response.json({ ok: true, serverId: "srv_coffee_shop" }),
      store,
    });
    expect(result).toEqual({ kind: "untrusted-target" });
    expect(ownerCalls).toBe(0);
  });
});
