import type { DesktopSession } from "@bb/connect-client";
import { QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectServerProfile,
  DirectServerProfile,
} from "../profiles/profile";
import type { AppStateLike, AppStateStatusLike } from "../realtime/app-state";
import {
  createFakeSocketFactory,
  type FakeSocket,
} from "../realtime/fake-socket";
import type { RealtimeSocketFactory } from "../realtime/socket";
import { createProfileClientRegistry } from "../sdk/client-registry";
import type { CookieStoreLike } from "../session/cookie-store";
import {
  DeviceAccessRevokedError,
  type DeviceBrowserSession,
  type DirectDeviceAuth,
} from "../device-auth";
import type { StoredSession } from "../session/session-cache";
import { createSessionScheduler } from "../session/session-scheduler";
import {
  AUTH_FAILURE_BREAKER_COOLDOWN_MS,
  AUTH_FAILURE_MAX_REMINTS,
  AUTH_FAILURE_REFETCH_DELAY_MS,
  AUTH_FAILURE_STREAK_WINDOW_MS,
  AUTH_FAILURE_VERIFY_DEBOUNCE_MS,
  CONNECT_FAILURE_VERIFY_INTERVAL_MS,
  DIRECT_ACCESS_REVOKED_DETAIL,
  createActiveProfileConnector,
} from "./active-profile-connector";

const direct: DirectServerProfile = {
  id: "d1",
  mode: "direct",
  serverUrl: "http://127.0.0.1:41999",
  label: "Simulator",
  createdAt: 0,
  access: null,
};

const connect: ConnectServerProfile = {
  id: "c1",
  mode: "connect",
  serverUrl: "https://bee.getbb.app",
  label: "bee",
  handle: "bee",
  credential: "bbcm_one",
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

const signedIn = { ...direct, access: { credentialId: "acc_phone" } };

function deviceSession(token: string): DeviceBrowserSession {
  return {
    token,
    cookieName: "bb_session_41999",
    expiresAt: Date.now() + 60 * 60_000,
  };
}

function delayedCookieStore(token: string, webKit: boolean) {
  const gate = Promise.withResolvers<void>();
  const cookies = new Map<string, string>();
  const set = vi.fn<CookieStoreLike["set"]>(async (_url, cookie, useWebKit) => {
    if (cookie.value === token && webKit === useWebKit) await gate.promise;
    const key = `${cookie.domain}${cookie.path}${cookie.name}:${useWebKit}`;
    if (Date.parse(cookie.expires) <= Date.now()) cookies.delete(key);
    else cookies.set(key, cookie.value);
    return true;
  });
  return { set, cookies, release: gate.resolve };
}

interface FakeDeviceAuth extends DirectDeviceAuth {
  mints: number;
  revoke(): void;
}

function fakeDeviceAuth(
  sessions: DeviceBrowserSession[] = [deviceSession("bbs_child")],
): FakeDeviceAuth {
  const listeners = new Set<() => void>();
  let revoked = false;
  const auth: FakeDeviceAuth = {
    profileId: "d1",
    serverOrigin: "http://127.0.0.1:41999",
    credentialId: "acc_phone",
    mints: 0,
    fetch: (input, init) => fetch(input, init),
    async mintBrowserSession() {
      if (revoked) throw new DeviceAccessRevokedError();
      auth.mints += 1;
      const next = sessions[Math.min(auth.mints - 1, sessions.length - 1)];
      if (next === undefined) throw new Error("no session");
      return next;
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
  return auth;
}

interface SetupOptions {
  cookieStore?: CookieStoreLike;
  deviceAuth?: DirectDeviceAuth | null;
  now?: () => number;
  fallbackResponse?: () => Response;
  onSocket?: (socket: FakeSocket) => void;
  stored?: StoredSession;
}

function setup(options: SetupOptions = {}) {
  const sockets = createFakeSocketFactory();
  const socketFactory: RealtimeSocketFactory = (url) => {
    const socket = sockets(url);
    options.onSocket?.(sockets.latest());
    return socket;
  };
  const fetchResponses: Response[] = [];
  const fetchCalls = { count: 0 };
  const registry = createProfileClientRegistry({
    sdk: {
      fetch: async () => {
        fetchCalls.count += 1;
        const next = fetchResponses.shift() ?? options.fallbackResponse?.();
        if (!next) throw new TypeError("Network request failed");
        return next;
      },
      realtime: { socketFactory, onInvalidMessage: () => {} },
    },
  });
  const appState = fakeAppState();
  const fetchSession = vi.fn<() => Promise<DesktopSession>>();
  const schedulers: ReturnType<typeof createSessionScheduler>[] = [];
  const connector = createActiveProfileConnector({
    registry,
    appState,
    cookieStore: options.cookieStore ?? { set: async () => true },
    deviceAuthFor: async () =>
      options.deviceAuth === undefined ? fakeDeviceAuth() : options.deviceAuth,
    ...(options.now === undefined ? {} : { now: options.now }),
    createSessionScheduler: () => {
      const scheduler = createSessionScheduler({
        cookieStore: { set: async () => true },
        sessionCache: {
          read: async () => options.stored ?? null,
          write: async () => {},
          clear: async () => {},
        },
        fetchSession,
      });
      schedulers.push(scheduler);
      return scheduler;
    },
  });
  const changes: string[] = [];
  connector.subscribe(() => {
    const snap = connector.getSnapshot();
    changes.push(snap ? `${snap.profile.id}:${snap.session.status}` : "none");
  });
  return {
    sockets,
    registry,
    appState,
    fetchSession,
    fetchResponses,
    fetchCalls,
    schedulers,
    connector,
  };
}

function signInPage(): Response {
  return new Response("<html>sign in</html>", {
    status: 401,
    headers: { "content-type": "text/html" },
  });
}

function sessionCookie(value: string): DesktopSession {
  return {
    cookie: {
      name: "bb_desktop_session",
      value,
      domain: ".getbb.app",
      expiresAt: Date.now() + 3_600_000,
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe("createActiveProfileConnector", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens the socket immediately for a direct profile and reuses the client on re-activation", () => {
    const { sockets, registry, connector } = setup();
    connector.activate(direct);
    expect(sockets.sockets).toHaveLength(1);
    const snap = connector.getSnapshot();
    expect(snap?.client).toBe(registry.getClientForProfile(direct));
    expect(snap?.session).toEqual({ status: "idle" });

    connector.activate({ ...direct, label: "Renamed" });
    expect(sockets.sockets).toHaveLength(1);
    expect(connector.getSnapshot()?.profile.label).toBe("Renamed");
    expect(connector.getSnapshot()?.client).toBe(snap?.client);
  });

  it("installs the device's short WebView session before opening the socket", async () => {
    let installCookie: () => void = () => {};
    const installed: { name: string; value: string; webKit: boolean }[] = [];
    const { sockets, connector } = setup({
      cookieStore: {
        set: (_url, cookie, webKit) => {
          installed.push({ name: cookie.name, value: cookie.value, webKit });
          return new Promise<void>((resolve) => {
            installCookie = resolve;
          });
        },
      },
    });
    connector.activate({ ...direct, access: { credentialId: "acc_phone" } });
    expect(connector.getSnapshot()?.session.status).toBe("authenticating");
    await flush();
    expect(sockets.sockets).toHaveLength(0);
    installCookie();
    await flush();
    installCookie();
    await flush();
    expect(installed).toEqual([
      { name: "bb_session_41999", value: "bbs_child", webKit: false },
      { name: "bb_session_41999", value: "bbs_child", webKit: true },
    ]);
    expect(sockets.sockets).toHaveLength(1);
    expect(connector.getSnapshot()?.session).toEqual({ status: "idle" });
  });

  it("re-mints the WebView session when the app returns with less than 15 minutes left", async () => {
    let now = 1_000_000;
    const deviceAuth = fakeDeviceAuth([
      {
        token: "bbs_a",
        cookieName: "bb_session_41999",
        expiresAt: now + 60 * 60_000,
      },
      {
        token: "bbs_b",
        cookieName: "bb_session_41999",
        expiresAt: now + 2 * 60 * 60_000,
      },
    ]);
    const { connector, appState } = setup({ deviceAuth, now: () => now });
    connector.activate({ ...direct, access: { credentialId: "acc_phone" } });
    await settle();
    expect(deviceAuth.mints).toBe(1);
    appState.emit("active");
    await settle();
    expect(deviceAuth.mints).toBe(1);
    now += 50 * 60_000;
    appState.emit("active");
    await settle();
    expect(deviceAuth.mints).toBe(2);
  });

  it("asks a signed-in direct profile to sign in again once the device is revoked", async () => {
    const deviceAuth = fakeDeviceAuth();
    const { sockets, connector } = setup({ deviceAuth });
    connector.activate({ ...direct, access: { credentialId: "acc_phone" } });
    await settle();
    const socket = sockets.latest();
    socket.open();
    deviceAuth.revoke();
    await settle();
    expect(connector.getSnapshot()?.session).toEqual({
      status: "auth-required",
      detail: DIRECT_ACCESS_REVOKED_DETAIL,
    });
    expect(socket.closes).toHaveLength(1);
  });

  it("does not install a pending browser session after leaving its profile", async () => {
    const deviceAuth = fakeDeviceAuth();
    const set = vi.fn<CookieStoreLike["set"]>(async () => true);
    const { connector, sockets } = setup({ deviceAuth, cookieStore: { set } });
    connector.activate(signedIn);
    await settle();
    set.mockClear();

    const refresh = connector.renewBrowserSession();
    expect(deviceAuth.mints).toBe(2);
    connector.activate(null);
    expect(await refresh).toBe(false);
    await settle();
    expect(set.mock.calls.map(([, cookie]) => cookie.value)).toEqual(["", ""]);
    expect(sockets.sockets).toHaveLength(1);
  });

  it("keeps a revoked phone signed out when an outstanding refresh finishes", async () => {
    const deviceAuth = fakeDeviceAuth();
    const { connector, sockets } = setup({ deviceAuth });
    connector.activate(signedIn);
    await settle();
    sockets.latest().open();

    const refresh = connector.renewBrowserSession();
    expect(deviceAuth.mints).toBe(2);
    deviceAuth.revoke();
    expect(await refresh).toBe(false);
    expect(connector.getSnapshot()?.session.status).toBe("auth-required");
    expect(sockets.sockets).toHaveLength(1);
  });

  it.each([false, true])(
    "retires both cookies after a native refresh write in flight (WebKit: %s)",
    async (webKit) => {
      const deviceAuth = fakeDeviceAuth([
        deviceSession("first"),
        deviceSession("late"),
      ]);
      const cookieStore = delayedCookieStore("late", webKit);
      const { connector, sockets, appState } = setup({
        deviceAuth,
        cookieStore,
      });
      connector.activate(signedIn);
      await settle();
      sockets.latest().open();
      expect([...cookieStore.cookies.values()]).toEqual(["first", "first"]);
      cookieStore.set.mockClear();

      const refresh = connector.renewBrowserSession();
      await settle();
      expect(cookieStore.set).toHaveBeenLastCalledWith(
        direct.serverUrl,
        expect.objectContaining({ value: "late" }),
        webKit,
      );
      deviceAuth.revoke();
      expect(connector.getSnapshot()?.session.status).toBe("auth-required");
      expect(sockets.latest().closes).toHaveLength(1);
      await settle();
      expect(cookieStore.set).toHaveBeenCalledTimes(webKit ? 2 : 1);
      cookieStore.release();
      expect(await refresh).toBe(false);
      await settle();
      expect(cookieStore.cookies.size).toBe(0);
      expect(
        cookieStore.set.mock.calls.map(([, cookie]) => cookie.value),
      ).toEqual(webKit ? ["late", "late", "", ""] : ["late", "", ""]);
      appState.emit("active");
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(deviceAuth.mints).toBe(2);
      expect(connector.getSnapshot()?.session.status).toBe("auth-required");
      expect(sockets.sockets).toHaveLength(1);
    },
  );

  it("joins overlapping renewals and retries after a refused native write", async () => {
    const deviceAuth = fakeDeviceAuth();
    const cookieStore = delayedCookieStore("bbs_child", true);
    cookieStore.set.mockResolvedValueOnce(false);
    const { connector, sockets, appState } = setup({ deviceAuth, cookieStore });
    connector.activate(signedIn);
    await settle();
    expect(connector.getSnapshot()?.session.status).toBe("error");
    expect(sockets.sockets).toHaveLength(0);

    appState.emit("active");
    await settle();
    const renewed = connector.renewBrowserSession();
    expect(deviceAuth.mints).toBe(2);
    cookieStore.release();
    expect(await renewed).toBe(true);
    expect(sockets.sockets).toHaveLength(1);
  });

  it("waits for WebKit retirement even if the other store rejects expiry", async () => {
    const deviceAuth = fakeDeviceAuth([
      deviceSession("old"),
      deviceSession("new"),
    ]);
    const cookieStore = delayedCookieStore("", true);
    const { connector, sockets } = setup({ deviceAuth, cookieStore });
    connector.activate(signedIn);
    await settle();
    cookieStore.set.mockRejectedValueOnce(new Error("expiry failed"));
    connector.activate(null);
    connector.activate(signedIn);
    await settle();
    expect(sockets.sockets).toHaveLength(1);
    cookieStore.release();
    await settle();
    expect([...cookieStore.cookies.values()]).toEqual(["new", "new"]);
    expect(sockets.sockets).toHaveLength(2);
  });

  it("orders a replacement credential after a pending WebKit write and retirement", async () => {
    const deviceAuth = fakeDeviceAuth([
      deviceSession("old"),
      deviceSession("new"),
    ]);
    const cookieStore = delayedCookieStore("old", true);
    const { connector, sockets } = setup({ deviceAuth, cookieStore });
    connector.activate(signedIn);
    await settle();
    expect([...cookieStore.cookies.values()]).toEqual(["old"]);
    connector.activate({ ...signedIn, access: { credentialId: "acc_new" } });
    await settle();
    expect(deviceAuth.mints).toBe(2);
    expect(sockets.sockets).toHaveLength(0);
    cookieStore.release();
    await settle();
    expect([...cookieStore.cookies.values()]).toEqual(["new", "new"]);
    expect(sockets.sockets).toHaveLength(1);
    expect(connector.getSnapshot()?.session.status).toBe("idle");
  });

  it.each([
    ["http://10.0.0.5:41999", "bb_session_41999"],
    ["http://127.0.0.1:42000", "bb_session_42000"],
  ])(
    "does not block or clear a different profile at %s",
    async (serverUrl, cookieName) => {
      const deviceAuth = fakeDeviceAuth([
        deviceSession("old"),
        { ...deviceSession("other"), cookieName },
      ]);
      const cookieStore = delayedCookieStore("old", false);
      const { connector, sockets } = setup({ deviceAuth, cookieStore });
      connector.activate(signedIn);
      await settle();
      expect(cookieStore.set).toHaveBeenCalledTimes(1);
      connector.activate({ ...signedIn, id: "d2", serverUrl });
      await settle();
      expect([...cookieStore.cookies.values()]).toEqual(["other", "other"]);
      cookieStore.release();
      await settle();
      expect([...cookieStore.cookies.values()]).toEqual(["other", "other"]);
      expect(sockets.sockets).toHaveLength(1);
      expect(connector.getSnapshot()?.profile.id).toBe("d2");
    },
  );

  it("asks to sign in again when this phone's stored key is missing", async () => {
    const { sockets, connector } = setup({ deviceAuth: null });
    connector.activate({ ...direct, access: { credentialId: "acc_phone" } });
    await settle();
    expect(sockets.sockets).toHaveLength(0);
    expect(connector.getSnapshot()?.session.status).toBe("auth-required");
  });

  it("tears the previous socket down when switching profiles and when deactivating", () => {
    const { sockets, connector } = setup();
    connector.activate(direct);
    const first = sockets.latest();
    first.open();

    connector.activate({ ...direct, id: "d2", serverUrl: "http://10.0.0.5:1" });
    expect(first.closes).toHaveLength(1);
    expect(sockets.sockets).toHaveLength(2);
    expect(sockets.latest().url).toBe("ws://10.0.0.5:1/ws");

    connector.activate(null);
    expect(sockets.latest().closes).toHaveLength(1);
    expect(connector.getSnapshot()).toBeNull();
  });

  it("suspends and resumes the live socket with AppState", () => {
    const { sockets, appState, connector } = setup();
    connector.activate(direct);
    sockets.latest().open();
    appState.emit("background");
    expect(sockets.latest().closes).toHaveLength(1);
    appState.emit("active");
    expect(sockets.sockets).toHaveLength(2);

    connector.activate(null);
    appState.emit("active");
    expect(sockets.sockets).toHaveLength(2);
  });

  it("opens the socket for a connect profile only once the session is installed", async () => {
    const { sockets, fetchSession, connector } = setup();
    let resolveSession: (session: DesktopSession) => void = () => {};
    fetchSession.mockImplementation(
      () =>
        new Promise<DesktopSession>((resolve) => {
          resolveSession = resolve;
        }),
    );
    connector.activate(connect);
    await flush();
    expect(connector.getSnapshot()?.session.status).toBe("authenticating");
    expect(sockets.sockets).toHaveLength(0);

    resolveSession({
      cookie: {
        name: "bb_desktop_session",
        value: "s",
        domain: ".getbb.app",
        expiresAt: Date.now() + 3_600_000,
      },
    });
    await flush();
    expect(connector.getSnapshot()?.session.status).toBe("authenticated");
    expect(sockets.sockets).toHaveLength(1);
    expect(sockets.latest().url).toBe("wss://bee.getbb.app/ws");
  });

  it("closes the socket and stops when the credential is rejected, and rebuilds on a new credential", async () => {
    const { sockets, fetchSession, schedulers, connector } = setup();
    fetchSession.mockResolvedValueOnce({
      cookie: {
        name: "bb_desktop_session",
        value: "s",
        domain: ".getbb.app",
        expiresAt: Date.now() + 3_600_000,
      },
    });
    connector.activate(connect);
    await flush();
    sockets.latest().open();

    fetchSession.mockRejectedValueOnce(
      Object.assign(new Error("unauthorized"), { status: 401 }),
    );
    await schedulers[0]?.renewNow();
    await flush();
    expect(connector.getSnapshot()?.session.status).toBe("auth-required");
    expect(sockets.latest().closes).toHaveLength(1);
    expect(sockets.sockets).toHaveLength(1);

    fetchSession.mockResolvedValueOnce({
      cookie: {
        name: "bb_desktop_session",
        value: "s2",
        domain: ".getbb.app",
        expiresAt: Date.now() + 3_600_000,
      },
    });
    connector.activate({ ...connect, credential: "bbcm_two" });
    await flush();
    expect(schedulers).toHaveLength(2);
    expect(schedulers[0]?.getState()).toEqual({ status: "idle" });
    expect(connector.getSnapshot()?.session.status).toBe("authenticated");
    expect(sockets.sockets).toHaveLength(2);
  });

  it("re-mints the session when the gate refuses the /ws upgrade and reconnects at once; a refused re-mint ends in auth-required", async () => {
    const { sockets, fetchSession, connector } = setup();
    fetchSession.mockResolvedValueOnce(sessionCookie("s1"));
    connector.activate(connect);
    await flush();
    sockets.latest().open();
    expect(fetchSession).toHaveBeenCalledTimes(1);

    fetchSession.mockResolvedValueOnce(sessionCookie("s2"));
    vi.advanceTimersByTime(AUTH_FAILURE_VERIFY_DEBOUNCE_MS);
    sockets.latest().drop();
    vi.advanceTimersByTime(1000);
    expect(sockets.sockets).toHaveLength(2);
    sockets.latest().reject("Received bad response code from server 401");
    await settle();
    expect(fetchSession).toHaveBeenCalledTimes(2);
    expect(connector.getSnapshot()?.session.status).toBe("authenticated");
    expect(sockets.sockets).toHaveLength(3);
    sockets.latest().open();

    fetchSession.mockRejectedValueOnce(
      Object.assign(new Error("unauthorized"), { status: 401 }),
    );
    sockets.latest().drop();
    vi.advanceTimersByTime(1000);
    vi.advanceTimersByTime(2000);
    sockets.latest().reject("Received bad response code from server 401");
    await settle();
    expect(connector.getSnapshot()?.session.status).toBe("auth-required");
    expect(fetchSession).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(60_000);
    expect(sockets.sockets).toHaveLength(4);
  });

  it("verifies the session on a 401 from an API call and throttles plain connection failures", async () => {
    const { sockets, fetchSession, fetchResponses, connector, registry } =
      setup();
    fetchSession.mockResolvedValueOnce(sessionCookie("s1"));
    connector.activate(connect);
    await flush();
    sockets.latest().open();

    vi.advanceTimersByTime(AUTH_FAILURE_VERIFY_DEBOUNCE_MS);
    fetchSession.mockResolvedValueOnce(sessionCookie("s2"));
    fetchResponses.push(
      new Response("<html>sign in</html>", {
        status: 401,
        headers: { "content-type": "text/html" },
      }),
    );
    const client = registry.getClientForProfile(connect);
    await expect(client.sdk.system.config()).rejects.toMatchObject({
      status: 401,
    });
    await settle();
    expect(fetchSession).toHaveBeenCalledTimes(2);
    expect(sockets.sockets).toHaveLength(1);

    fetchSession.mockResolvedValue(sessionCookie("s3"));
    vi.advanceTimersByTime(CONNECT_FAILURE_VERIFY_INTERVAL_MS);
    sockets.latest().drop();
    vi.advanceTimersByTime(1000);
    sockets.latest().drop();
    await settle();
    expect(fetchSession).toHaveBeenCalledTimes(3);
    sockets.latest().drop();
    vi.advanceTimersByTime(1500);
    sockets.latest().drop();
    await settle();
    expect(fetchSession).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(CONNECT_FAILURE_VERIFY_INTERVAL_MS);
    sockets.latest().drop();
    await settle();
    expect(fetchSession).toHaveBeenCalledTimes(4);

    connector.activate(direct);
    expect(fetchSession).toHaveBeenCalledTimes(4);
  });

  it("refetches queries that raced the first mint once the cookie is installed, without minting again", async () => {
    const { sockets, fetchSession, fetchResponses, connector, registry } =
      setup();
    let resolveSession: (session: DesktopSession) => void = () => {};
    fetchSession.mockImplementation(
      () =>
        new Promise<DesktopSession>((resolve) => {
          resolveSession = resolve;
        }),
    );
    connector.activate(connect);
    await flush();
    const client = registry.getClientForProfile(connect);

    fetchResponses.push(
      new Response("<html>sign in</html>", {
        status: 401,
        headers: { "content-type": "text/html" },
      }),
    );
    const observer = new QueryObserver(client.queryClient, {
      queryKey: ["system-config"],
      queryFn: () => client.sdk.system.config(),
    });
    const results: string[] = [];
    const unsubscribe = observer.subscribe((result) => {
      results.push(result.status);
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(observer.getCurrentResult().status).toBe("error");
    expect(fetchSession).toHaveBeenCalledTimes(1);

    fetchResponses.push(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    resolveSession(sessionCookie("s1"));
    await flush();
    expect(connector.getSnapshot()?.session.status).toBe("authenticated");
    await vi.advanceTimersByTimeAsync(0);
    expect(observer.getCurrentResult().status).toBe("success");
    expect(fetchSession).toHaveBeenCalledTimes(1);
    expect(sockets.sockets).toHaveLength(1);
    unsubscribe();
  });

  it("blames a 401 right after a mint on the stale cookie: refetches instead of minting again", async () => {
    const { fetchSession, fetchResponses, connector, registry } = setup();
    fetchSession.mockResolvedValueOnce(sessionCookie("s1"));
    connector.activate(connect);
    await flush();
    const client = registry.getClientForProfile(connect);
    expect(fetchSession).toHaveBeenCalledTimes(1);

    fetchResponses.push(
      new Response("<html>sign in</html>", {
        status: 401,
        headers: { "content-type": "text/html" },
      }),
    );
    const observer = new QueryObserver(client.queryClient, {
      queryKey: ["system-config"],
      queryFn: () => client.sdk.system.config(),
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(observer.getCurrentResult().status).toBe("error");
    expect(fetchSession).toHaveBeenCalledTimes(1);

    fetchResponses.push(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await vi.advanceTimersByTimeAsync(AUTH_FAILURE_REFETCH_DELAY_MS);
    expect(observer.getCurrentResult().status).toBe("success");
    expect(fetchSession).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("re-mints on the first 401 after restoring a stored session the gate no longer accepts", async () => {
    const { fetchSession, fetchResponses, connector, registry } = setup({
      stored: {
        serverUrl: connect.serverUrl,
        credential: connect.credential,
        session: sessionCookie("restored"),
      },
    });
    connector.activate(connect);
    await flush();
    const client = registry.getClientForProfile(connect);
    expect(fetchSession).not.toHaveBeenCalled();
    expect(connector.getSnapshot()?.session).toMatchObject({
      status: "authenticated",
      restored: true,
    });

    fetchSession.mockResolvedValueOnce(sessionCookie("fresh"));
    fetchResponses.push(signInPage());
    await expect(client.sdk.system.config()).rejects.toMatchObject({
      status: 401,
    });
    await settle();
    expect(fetchSession).toHaveBeenCalledTimes(1);
    expect(connector.getSnapshot()?.session).toMatchObject({
      status: "authenticated",
      restored: false,
    });
  });

  it("stops re-minting after a few cycles when the gate keeps refusing freshly minted sessions, reports an error, and recovers after the cooldown", async () => {
    let gateRefuses = true;
    const { sockets, fetchSession, fetchCalls, connector, registry } = setup({
      fallbackResponse: () =>
        gateRefuses
          ? signInPage()
          : new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
      onSocket: (socket) => {
        setTimeout(() => {
          if (gateRefuses) {
            socket.reject("Received bad response code from server 401");
          } else {
            socket.open();
          }
        }, 0);
      },
    });
    fetchSession.mockImplementation(
      () =>
        new Promise<DesktopSession>((resolve) => {
          setTimeout(() => resolve(sessionCookie("s")), 300);
        }),
    );
    connector.activate(connect);
    const client = registry.getClientForProfile(connect);
    const observer = new QueryObserver(client.queryClient, {
      queryKey: ["system-config"],
      queryFn: () => client.sdk.system.config(),
    });
    const unsubscribe = observer.subscribe(() => {});

    await vi.advanceTimersByTimeAsync(AUTH_FAILURE_BREAKER_COOLDOWN_MS);
    expect(fetchSession.mock.calls.length).toBeGreaterThan(1);
    expect(fetchSession.mock.calls.length).toBeLessThanOrEqual(
      1 + AUTH_FAILURE_MAX_REMINTS,
    );
    expect(fetchCalls.count).toBeLessThan(60);
    const tripped = connector.getSnapshot()?.session;
    expect(tripped?.status).toBe("error");
    if (tripped?.status !== "error") throw new Error("unreachable");
    expect(tripped.retryAt).toBeGreaterThan(Date.now());
    expect(observer.getCurrentResult().status).toBe("error");
    const mintsWhileTripped = fetchSession.mock.calls.length;
    const fetchesWhileTripped = fetchCalls.count;

    gateRefuses = false;
    await vi.advanceTimersByTimeAsync(tripped.retryAt - Date.now());
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchSession.mock.calls.length).toBeLessThanOrEqual(
      mintsWhileTripped + 1,
    );
    expect(fetchCalls.count).toBeGreaterThan(fetchesWhileTripped);
    expect(connector.getSnapshot()?.session.status).toBe("authenticated");
    expect(observer.getCurrentResult().status).toBe("success");
    expect(sockets.latest().readyState).toBe(1);
    unsubscribe();
  });

  it("keeps re-minting for auth failures spaced out in time: the streak only counts failures that follow a mint closely", async () => {
    const { fetchSession, fetchResponses, connector, registry } = setup();
    fetchSession.mockResolvedValue(sessionCookie("s"));
    connector.activate(connect);
    await flush();
    const client = registry.getClientForProfile(connect);
    expect(fetchSession).toHaveBeenCalledTimes(1);

    for (let i = 0; i < AUTH_FAILURE_MAX_REMINTS + 2; i += 1) {
      vi.advanceTimersByTime(AUTH_FAILURE_STREAK_WINDOW_MS);
      fetchResponses.push(signInPage());
      await expect(client.sdk.system.config()).rejects.toMatchObject({
        status: 401,
      });
      await settle();
      expect(fetchSession).toHaveBeenCalledTimes(i + 2);
      expect(connector.getSnapshot()?.session.status).toBe("authenticated");
    }
  });

  it("ignores late session events from a profile the user already left", async () => {
    const { sockets, fetchSession, connector } = setup();
    let resolveSession: (session: DesktopSession) => void = () => {};
    fetchSession.mockImplementation(
      () =>
        new Promise<DesktopSession>((resolve) => {
          resolveSession = resolve;
        }),
    );
    connector.activate(connect);
    await flush();
    connector.activate(direct);
    expect(sockets.sockets).toHaveLength(1);

    resolveSession({
      cookie: {
        name: "bb_desktop_session",
        value: "s",
        domain: ".getbb.app",
        expiresAt: Date.now() + 3_600_000,
      },
    });
    await flush();
    expect(sockets.sockets).toHaveLength(1);
    expect(connector.getSnapshot()?.profile.id).toBe(direct.id);
    expect(connector.getSnapshot()?.session).toEqual({ status: "idle" });
  });
});
