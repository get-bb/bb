import type { DesktopSession } from "@bb/connect-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DeviceAccessRevokedError,
  type DeviceAccessRecord,
  type DirectDeviceAuth,
} from "../device-auth";
import type { ConnectServerProfile } from "../profiles/profile";
import type { AppStateLike, AppStateStatusLike } from "../realtime/app-state";
import { createFakeSocketFactory } from "../realtime/fake-socket";
import {
  createMemoryProfileRoutesStorage,
  createProfileRoutesStore,
} from "../routes";
import { createProfileClientRegistry } from "../sdk/client-registry";
import { createSessionScheduler } from "../session/session-scheduler";
import { createActiveProfileConnector } from "./active-profile-connector";

const LAN_URL = "http://192.168.0.14:38886";
const CONNECT_URL = "https://bee.getbb.app";

const connectProfile: ConnectServerProfile = {
  id: "c1",
  mode: "connect",
  serverUrl: CONNECT_URL,
  label: "MacBook",
  handle: "bee",
  credential: "bbcm_secret",
  createdAt: 0,
};

function fakeAppState(): AppStateLike & {
  emit(state: AppStateStatusLike): void;
} {
  const handlers = new Set<(state: AppStateStatusLike) => void>();
  return {
    currentState: "active",
    addEventListener(_type, handler) {
      handlers.add(handler);
      return {
        remove: () => {
          handlers.delete(handler);
        },
      };
    },
    emit(state) {
      for (const handler of handlers) handler(state);
    },
  };
}

function fakeDeviceAuth(args: {
  serverUrl: string;
  credentialId: string;
  authenticated: () => boolean;
}): DirectDeviceAuth & { revoke(): void } {
  const listeners = new Set<() => void>();
  let revoked = false;
  return {
    profileId: connectProfile.id,
    serverOrigin: new URL(args.serverUrl).origin,
    credentialId: args.credentialId,
    async fetch(input) {
      const url = typeof input === "string" ? input : String(input);
      if (url.endsWith("/api/v1/access/session")) {
        if (revoked || !args.authenticated()) {
          return Response.json({ authenticated: false }, { status: 401 });
        }
        return Response.json({ authenticated: true });
      }
      return Response.json({ ok: true });
    },
    async mintBrowserSession() {
      if (revoked) throw new DeviceAccessRevokedError();
      return {
        token: "bbs_lan_cookie",
        cookieName: "bb_session_38886",
        expiresAt: Date.now() + 3_600_000,
      };
    },
    websocketUrl: async (url) => url,
    onRevoked(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    revoke() {
      revoked = true;
      for (const listener of listeners) listener();
    },
  };
}

function connectSession(): DesktopSession {
  return {
    cookie: {
      name: "bb_desktop_session",
      value: "connect_cookie",
      domain: ".getbb.app",
      expiresAt: Date.now() + 3_600_000,
    },
  };
}

function systemConfigPayload(args: {
  serverId: string;
  routes: Array<{
    providerId: string;
    kind: "local-network" | "private-overlay" | "relay" | "custom";
    displayName: string;
    url: string;
  }>;
  requireSignIn: boolean;
}) {
  return Response.json({
    serverId: args.serverId,
    routes: args.routes,
    requireSignIn: args.requireSignIn,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createActiveProfileConnector LAN-first routing", () => {
  it("opens directly on learned LAN over Wi-Fi without calling bb connect when getbb.app is unreachable", async () => {
    const routesStore = createProfileRoutesStore(
      createMemoryProfileRoutesStorage(),
    );
    routesStore.learn(connectProfile.id, CONNECT_URL, {
      serverId: "srv_mac",
      routes: [
        {
          url: LAN_URL,
          kind: "local-network",
          providerId: "local-network",
          displayName: "Local network",
        },
        {
          url: CONNECT_URL,
          kind: "relay",
          providerId: "connect",
          displayName: "bb connect",
        },
      ],
    });
    routesStore.setDeviceCredentialId(
      connectProfile.id,
      CONNECT_URL,
      "acc_lan",
    );

    const sockets = createFakeSocketFactory();
    const fetchSession = vi.fn<() => Promise<DesktopSession>>(async () => {
      throw new Error("getbb.app blocked by VPN");
    });
    const deviceAuth = fakeDeviceAuth({
      serverUrl: LAN_URL,
      credentialId: "acc_lan",
      authenticated: () => true,
    });
    const registry = createProfileClientRegistry({
      sdk: {
        fetch: async (input) => {
          const url = new URL(String(input));
          if (url.pathname === "/api/v1/system/config") {
            return systemConfigPayload({
              serverId: "srv_mac",
              requireSignIn: true,
              routes: [
                {
                  providerId: "local-network",
                  kind: "local-network",
                  displayName: "Local network",
                  url: LAN_URL,
                },
                {
                  providerId: "connect",
                  kind: "relay",
                  displayName: "bb connect",
                  url: CONNECT_URL,
                },
              ],
            });
          }
          return Response.json({ ok: true });
        },
        realtime: { socketFactory: sockets, onInvalidMessage: () => {} },
      },
    });
    const connector = createActiveProfileConnector({
      registry,
      appState: fakeAppState(),
      cookieStore: { set: async () => true },
      routesStore,
      routeFetch: async (input) => {
        const url = new URL(String(input));
        if (
          url.origin === new URL(LAN_URL).origin &&
          url.pathname === "/health"
        ) {
          return Response.json({ ok: true, serverId: "srv_mac" });
        }
        throw new TypeError("VPN timeout to getbb.app");
      },
      deviceAuthFor: async () => null,
      deviceAuthForRoute: async ({ credentialId }) =>
        credentialId === "acc_lan" ? deviceAuth : null,
      createSessionScheduler: () =>
        createSessionScheduler({
          cookieStore: { set: async () => true },
          sessionCache: {
            read: async () => null,
            write: async () => {},
            clear: async () => {},
          },
          fetchSession,
        }),
    });

    connector.activate(connectProfile);
    await vi.waitFor(() => {
      expect(connector.getSnapshot()?.client.serverUrl).toBe(LAN_URL);
      expect(connector.getSnapshot()?.session.status).toBe("idle");
    });
    expect(connector.getSnapshot()?.route.activeRoute.kind).toBe(
      "local-network",
    );
    expect(fetchSession).not.toHaveBeenCalled();
  });

  it("learns LAN from bb connect, auto-enrolls a DPoP device key, and switches to LAN", async () => {
    const routesStore = createProfileRoutesStore(
      createMemoryProfileRoutesStorage(),
    );
    const sockets = createFakeSocketFactory();
    const fetchSession = vi.fn(async () => connectSession());
    let enrolled = false;
    const lanAuth = fakeDeviceAuth({
      serverUrl: LAN_URL,
      credentialId: "acc_enrolled",
      authenticated: () => enrolled,
    });
    const autoEnrollRouteDevice = vi.fn(
      async (): Promise<DeviceAccessRecord> => {
        enrolled = true;
        return {
          credentialId: "acc_enrolled",
          accessToken: "bbt_enrolled",
          accessTokenExpiresAt: Date.now() + 3_600_000,
          privateJwk: { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" },
        };
      },
    );

    const registry = createProfileClientRegistry({
      sdk: {
        fetch: async (input) => {
          const url = new URL(String(input));
          if (url.pathname === "/api/v1/system/config") {
            return systemConfigPayload({
              serverId: "srv_mac",
              requireSignIn: true,
              routes: [
                {
                  providerId: "local-network",
                  kind: "local-network",
                  displayName: "Local network",
                  url: LAN_URL,
                },
                {
                  providerId: "connect",
                  kind: "relay",
                  displayName: "bb connect",
                  url: CONNECT_URL,
                },
              ],
            });
          }
          return Response.json({ ok: true });
        },
        realtime: { socketFactory: sockets, onInvalidMessage: () => {} },
      },
    });
    const connector = createActiveProfileConnector({
      registry,
      appState: fakeAppState(),
      cookieStore: { set: async () => true },
      routesStore,
      routeFetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/health") {
          return Response.json({ ok: true, serverId: "srv_mac" });
        }
        return Response.json({ authenticated: false }, { status: 401 });
      },
      deviceAuthFor: async () => null,
      deviceAuthForRoute: async ({ credentialId }) =>
        credentialId === "acc_enrolled" ? lanAuth : null,
      autoEnrollRouteDevice,
      createSessionScheduler: () =>
        createSessionScheduler({
          cookieStore: { set: async () => true },
          sessionCache: {
            read: async () => null,
            write: async () => {},
            clear: async () => {},
          },
          fetchSession,
        }),
    });

    connector.activate(connectProfile);
    await vi.waitFor(() => {
      expect(connector.getSnapshot()?.client.serverUrl).toBe(LAN_URL);
      expect(connector.getSnapshot()?.session.status).toBe("idle");
    });
    expect(autoEnrollRouteDevice).toHaveBeenCalledTimes(1);
    expect(
      routesStore.read(connectProfile.id, CONNECT_URL)?.deviceCredentialId,
    ).toBe("acc_enrolled");
  });

  it("fails over from LAN to bb connect when Wi-Fi drops, returns to LAN on foreground, and honors route pinning", async () => {
    let clock = 1_700_000_000_000;
    const routesStore = createProfileRoutesStore(
      createMemoryProfileRoutesStorage(),
    );
    routesStore.learn(connectProfile.id, CONNECT_URL, {
      serverId: "srv_mac",
      routes: [
        {
          url: LAN_URL,
          kind: "local-network",
          providerId: "local-network",
          displayName: "Local network",
        },
        {
          url: CONNECT_URL,
          kind: "relay",
          providerId: "connect",
          displayName: "bb connect",
        },
      ],
    });
    routesStore.setDeviceCredentialId(
      connectProfile.id,
      CONNECT_URL,
      "acc_lan",
    );

    let lanReachable = true;
    const appState = fakeAppState();
    const sockets = createFakeSocketFactory();
    const fetchSession = vi.fn(async () => connectSession());
    const lanAuth = fakeDeviceAuth({
      serverUrl: LAN_URL,
      credentialId: "acc_lan",
      authenticated: () => lanReachable,
    });
    const registry = createProfileClientRegistry({
      sdk: {
        fetch: async (input) => {
          const url = new URL(String(input));
          if (url.pathname === "/api/v1/system/config") {
            return systemConfigPayload({
              serverId: "srv_mac",
              requireSignIn: true,
              routes: [
                {
                  providerId: "local-network",
                  kind: "local-network",
                  displayName: "Local network",
                  url: LAN_URL,
                },
                {
                  providerId: "connect",
                  kind: "relay",
                  displayName: "bb connect",
                  url: CONNECT_URL,
                },
              ],
            });
          }
          return Response.json({ ok: true });
        },
        realtime: { socketFactory: sockets, onInvalidMessage: () => {} },
      },
    });
    const connector = createActiveProfileConnector({
      registry,
      appState,
      cookieStore: { set: async () => true },
      routesStore,
      now: () => clock,
      routeFetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === new URL(LAN_URL).origin) {
          if (!lanReachable) throw new TypeError("Network request failed");
          return Response.json({ ok: true, serverId: "srv_mac" });
        }
        const headers = new Headers(init?.headers);
        if (headers.get("x-bb-connect-machine") === connectProfile.credential) {
          return Response.json({ ok: true, serverId: "srv_mac" });
        }
        return new Response("unauthorized", { status: 401 });
      },
      deviceAuthFor: async () => null,
      deviceAuthForRoute: async ({ credentialId }) =>
        credentialId === "acc_lan" ? lanAuth : null,
      createSessionScheduler: () =>
        createSessionScheduler({
          cookieStore: { set: async () => true },
          sessionCache: {
            read: async () => null,
            write: async () => {},
            clear: async () => {},
          },
          fetchSession,
        }),
    });

    connector.activate(connectProfile);
    await vi.waitFor(() => {
      expect(connector.getSnapshot()?.client.serverUrl).toBe(LAN_URL);
      expect(connector.getSnapshot()?.session.status).toBe("idle");
    });

    lanReachable = false;
    connector.reportLoadFailure();
    await vi.waitFor(() => {
      expect(connector.getSnapshot()?.client.serverUrl).toBe(CONNECT_URL);
      expect(connector.getSnapshot()?.session.status).toBe("authenticated");
    });

    lanReachable = true;
    clock += 10_000;
    appState.emit("active");
    await vi.waitFor(() => {
      expect(connector.getSnapshot()?.client.serverUrl).toBe(LAN_URL);
      expect(connector.getSnapshot()?.session.status).toBe("idle");
    });

    await connector.pinRoute(CONNECT_URL);
    await vi.waitFor(() => {
      expect(connector.getSnapshot()?.client.serverUrl).toBe(CONNECT_URL);
      expect(connector.getSnapshot()?.route.pinnedRouteUrl).toBe(CONNECT_URL);
    });

    clock += 10_000;
    appState.emit("active");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(connector.getSnapshot()?.client.serverUrl).toBe(CONNECT_URL);

    await connector.pinRoute(null);
    await vi.waitFor(() => {
      expect(connector.getSnapshot()?.client.serverUrl).toBe(LAN_URL);
      expect(connector.getSnapshot()?.route.pinnedRouteUrl).toBeNull();
    });
  });

  it("falls back to bb connect and forgets the LAN credential when the LAN device key is revoked", async () => {
    const routesStore = createProfileRoutesStore(
      createMemoryProfileRoutesStorage(),
    );
    routesStore.learn(connectProfile.id, CONNECT_URL, {
      serverId: "srv_mac",
      routes: [
        {
          url: LAN_URL,
          kind: "local-network",
          providerId: "local-network",
          displayName: "Local network",
        },
        {
          url: CONNECT_URL,
          kind: "relay",
          providerId: "connect",
          displayName: "bb connect",
        },
      ],
    });
    routesStore.setDeviceCredentialId(
      connectProfile.id,
      CONNECT_URL,
      "acc_lan",
    );

    const sockets = createFakeSocketFactory();
    const fetchSession = vi.fn(async () => connectSession());
    const lanAuth = fakeDeviceAuth({
      serverUrl: LAN_URL,
      credentialId: "acc_lan",
      authenticated: () => true,
    });
    const registry = createProfileClientRegistry({
      sdk: {
        fetch: async () => Response.json({ ok: true }),
        realtime: { socketFactory: sockets, onInvalidMessage: () => {} },
      },
    });
    const connector = createActiveProfileConnector({
      registry,
      appState: fakeAppState(),
      cookieStore: { set: async () => true },
      routesStore,
      routeFetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/health") {
          return Response.json({ ok: true, serverId: "srv_mac" });
        }
        return Response.json({ authenticated: false }, { status: 401 });
      },
      deviceAuthFor: async () => null,
      deviceAuthForRoute: async ({ credentialId }) =>
        credentialId === "acc_lan" ? lanAuth : null,
      createSessionScheduler: () =>
        createSessionScheduler({
          cookieStore: { set: async () => true },
          sessionCache: {
            read: async () => null,
            write: async () => {},
            clear: async () => {},
          },
          fetchSession,
        }),
    });

    connector.activate(connectProfile);
    await vi.waitFor(() => {
      expect(connector.getSnapshot()?.client.serverUrl).toBe(LAN_URL);
      expect(connector.getSnapshot()?.session.status).toBe("idle");
    });

    lanAuth.revoke();
    await vi.waitFor(() => {
      expect(connector.getSnapshot()?.client.serverUrl).toBe(CONNECT_URL);
      expect(connector.getSnapshot()?.session.status).toBe("authenticated");
    });
    expect(
      routesStore.read(connectProfile.id, CONNECT_URL)?.deviceCredentialId,
    ).toBeNull();
  });
});
