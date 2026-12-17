import { z } from "zod";
import { describeError } from "../describe-error";
import {
  DeviceAccessRevokedError,
  type DeviceAccessRecord,
  type DirectDeviceAuth,
} from "../device-auth";
import type { ConnectServerProfile, ServerProfile } from "../profiles/profile";
import { refetchQueriesRejectedBeforeSession } from "../query/session-invalidation";
import type { AppStateLike } from "../realtime/app-state";
import {
  SERVER_ROUTE_PROBE_TIMEOUT_MS,
  anchorRouteForProfile,
  createScopedAbortSignal,
  isConnectAnchorRoute,
  orderServerRoutes,
  probeServerRoute,
  selectServerRoute,
  serverRouteKey,
  type MobileServerRoute,
  type ProfileRoutesStore,
} from "../routes";
import type {
  ProfileClient,
  ProfileClientRegistry,
} from "../sdk/client-registry";
import { connectProfileClient } from "../sdk/connect-profile-client";
import { bindSessionToAppState } from "../session/app-state";
import {
  installDeviceBrowserCookie,
  type CookieStoreLike,
} from "../session/cookie-store";
import type {
  SessionScheduler,
  SessionState,
} from "../session/session-scheduler";

export interface ActiveProfileRouteSnapshot {
  serverId: string | null;
  activeRoute: MobileServerRoute;
  pinnedRouteUrl: string | null;
  routes: readonly MobileServerRoute[];
}

export interface ActiveProfileConnection {
  profile: ServerProfile;
  client: ProfileClient;
  session: SessionState;
  route: ActiveProfileRouteSnapshot;
}

export interface ActiveProfileConnector {
  activate(profile: ServerProfile | null): void;
  getSnapshot(): ActiveProfileConnection | null;
  renewBrowserSession(): Promise<boolean>;
  pinRoute(url: string | null): Promise<void>;
  reportLoadFailure(): void;
  recheckRoutes(): Promise<void>;
  subscribe(listener: () => void): () => void;
}

export interface AutoEnrollRouteDeviceRequest {
  profile: ServerProfile;
  ownerUrl: string;
  ownerFetch: typeof fetch;
  targetRouteUrl: string;
  expectedServerId: string;
  signal: AbortSignal;
}

export interface CreateActiveProfileConnectorDeps {
  registry: ProfileClientRegistry;
  appState: AppStateLike;
  cookieStore: CookieStoreLike;
  createSessionScheduler: () => SessionScheduler;
  deviceAuthFor: (profile: ServerProfile) => Promise<DirectDeviceAuth | null>;
  routesStore?: ProfileRoutesStore;
  routeFetch?: typeof fetch;
  deviceAuthForRoute?: (args: {
    profile: ServerProfile;
    serverUrl: string;
    credentialId: string;
  }) => Promise<DirectDeviceAuth | null>;
  autoEnrollRouteDevice?: (
    request: AutoEnrollRouteDeviceRequest,
  ) => Promise<DeviceAccessRecord | null>;
  now?: () => number;
}

const IDLE_SESSION: SessionState = { status: "idle" };

export const CONNECT_FAILURE_VERIFY_INTERVAL_MS = 30_000;
export const AUTH_FAILURE_VERIFY_DEBOUNCE_MS = 2000;
export const AUTH_FAILURE_REFETCH_DELAY_MS = 250;
export const AUTH_FAILURE_MAX_REMINTS = 3;
export const AUTH_FAILURE_STREAK_WINDOW_MS = 60_000;
export const AUTH_FAILURE_BREAKER_COOLDOWN_MS = 60_000;
export const DIRECT_ACCESS_REVOKED_DETAIL =
  "This bb no longer accepts this phone’s sign-in. Sign in again with a new code.";
export const DEVICE_BROWSER_SESSION_REFRESH_MS = 45 * 60_000;
export const DEVICE_BROWSER_SESSION_MIN_REMAINING_MS = 15 * 60_000;
export const DEVICE_BROWSER_SESSION_RETRY_MS = 30_000;
export const ROUTE_FOREGROUND_CHECK_DEBOUNCE_MS = 5_000;
export const ROUTE_FAILOVER_COOLDOWN_MS = 2_000;

const accessSessionSchema = z.object({ authenticated: z.boolean() });
const CONNECT_MACHINE_HEADER = "x-bb-connect-machine";
const AUTH_FAILURE_BREAKER_DETAIL =
  "The session was minted but the server keeps rejecting it; check the device clock or pair again";

function connectionIdentity(profile: ServerProfile): string {
  return profile.mode === "connect"
    ? `${profile.id}\0${profile.serverUrl}\0${profile.credential}`
    : `${profile.id}\0${profile.serverUrl}\0${profile.access?.credentialId ?? ""}`;
}

function sameRoute(left: string, right: string): boolean {
  try {
    return serverRouteKey(left) === serverRouteKey(right);
  } catch {
    return left === right;
  }
}

async function directAccessAccepted(client: ProfileClient): Promise<boolean> {
  try {
    const response = await client.fetch(
      `${client.serverUrl.replace(/\/+$/u, "")}/api/v1/access/session`,
    );
    if (response.status === 401) return false;
    if (!response.ok) return true;
    const parsed = accessSessionSchema.safeParse(await response.json());
    return !parsed.success || parsed.data.authenticated;
  } catch {
    return true;
  }
}

export function createActiveProfileConnector(
  deps: CreateActiveProfileConnectorDeps,
): ActiveProfileConnector {
  const now = deps.now ?? Date.now;
  const plainFetch: typeof fetch =
    deps.routeFetch ?? ((input, init) => fetch(input, init));
  const listeners = new Set<() => void>();
  let snapshot: ActiveProfileConnection | null = null;
  let identity: string | null = null;
  let activeProfile: ServerProfile | null = null;
  let activeRoute: MobileServerRoute | null = null;
  let profileGeneration = 0;
  let routeGeneration = 0;
  let profileLifetime: AbortController | null = null;
  let teardownProfile: (() => void) | null = null;
  let teardownRoute: (() => void) | null = null;
  let renewCurrent: (() => Promise<boolean>) | null = null;
  let learning = false;
  let selecting = false;
  let lastForegroundCheckAt = -Infinity;
  let lastFailoverAt = -Infinity;

  function setSnapshot(next: ActiveProfileConnection | null): void {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function routeSnapshotFor(
    profile: ServerProfile,
    current: MobileServerRoute,
  ): ActiveProfileRouteSnapshot {
    const anchor = anchorRouteForProfile(profile);
    const stored =
      deps.routesStore?.read(profile.id, profile.serverUrl) ?? null;
    const routes = orderServerRoutes(stored?.routes ?? [], [anchor]);
    const matched =
      routes.find((candidate) => sameRoute(candidate.url, current.url)) ??
      current;
    return {
      serverId: stored?.serverId ?? null,
      activeRoute: matched,
      pinnedRouteUrl: stored?.pinnedRouteUrl ?? null,
      routes,
    };
  }

  function candidatesFor(profile: ServerProfile): MobileServerRoute[] {
    const anchor = anchorRouteForProfile(profile);
    const stored =
      deps.routesStore?.read(profile.id, profile.serverUrl) ?? null;
    const all = orderServerRoutes(stored?.routes ?? [], [anchor]);
    const pinnedUrl = stored?.pinnedRouteUrl ?? null;
    if (pinnedUrl !== null) {
      const pinned = all.filter((route) => sameRoute(route.url, pinnedUrl));
      if (pinned.length > 0) return pinned;
    }
    return all;
  }

  function teardownCurrentRoute(): void {
    routeGeneration += 1;
    const current = teardownRoute;
    teardownRoute = null;
    renewCurrent = null;
    current?.();
  }

  function teardownCurrentProfile(): void {
    profileGeneration += 1;
    teardownCurrentRoute();
    profileLifetime?.abort();
    profileLifetime = null;
    const current = teardownProfile;
    teardownProfile = null;
    identity = null;
    activeProfile = null;
    activeRoute = null;
    learning = false;
    selecting = false;
    current?.();
  }

  function resolveRouteCredentialId(
    profile: ServerProfile,
    routeUrl: string,
  ): string | null {
    const stored =
      deps.routesStore?.read(profile.id, profile.serverUrl) ?? null;
    if (
      stored?.deviceCredentialId !== null &&
      stored?.deviceCredentialId !== undefined
    ) {
      if (profile.mode === "connect" || routeUrl.startsWith("http://")) {
        return stored.deviceCredentialId;
      }
    }
    if (profile.mode === "direct" && profile.access !== null) {
      return profile.access.credentialId;
    }
    return stored?.deviceCredentialId ?? null;
  }

  async function resolveDirectAuthForRoute(
    profile: ServerProfile,
    routeUrl: string,
  ): Promise<DirectDeviceAuth | null> {
    if (
      profile.mode === "direct" &&
      sameRoute(profile.serverUrl, routeUrl) &&
      !deps.routesStore
    ) {
      return deps.deviceAuthFor(profile);
    }
    const credentialId = resolveRouteCredentialId(profile, routeUrl);
    if (credentialId !== null && deps.deviceAuthForRoute !== undefined) {
      const auth = await deps.deviceAuthForRoute({
        profile,
        serverUrl: routeUrl,
        credentialId,
      });
      if (auth !== null) return auth;
    }
    if (profile.mode === "direct" && sameRoute(profile.serverUrl, routeUrl)) {
      return deps.deviceAuthFor(profile);
    }
    return null;
  }

  async function directSessionReady(
    routeUrl: string,
    auth: DirectDeviceAuth | null,
    signal: AbortSignal,
  ): Promise<boolean> {
    const scoped = createScopedAbortSignal(
      signal,
      SERVER_ROUTE_PROBE_TIMEOUT_MS,
    );
    try {
      const fetchImpl = auth === null ? plainFetch : auth.fetch;
      const response = await fetchImpl(
        `${routeUrl.replace(/\/+$/u, "")}/api/v1/access/session`,
        { method: "GET", signal: scoped.signal },
      );
      if (response.status === 401 || !response.ok) return false;
      const parsed = accessSessionSchema.safeParse(
        await response.json().catch(() => null),
      );
      return parsed.success && parsed.data.authenticated;
    } catch {
      return false;
    } finally {
      scoped.dispose();
    }
  }

  async function probeCandidate(
    profile: ServerProfile,
    route: MobileServerRoute,
    signal: AbortSignal,
  ): Promise<boolean> {
    const stored =
      deps.routesStore?.read(profile.id, profile.serverUrl) ?? null;
    const expectedServerId = stored?.serverId ?? null;
    if (isConnectAnchorRoute(profile, route.url)) {
      const connectProfile = profile as ConnectServerProfile;
      const health = await probeServerRoute({
        url: route.url,
        headers: { [CONNECT_MACHINE_HEADER]: connectProfile.credential },
        expectedServerId,
        fetchFn: plainFetch,
        signal,
      });
      return health.kind === "answered";
    }
    const health = await probeServerRoute({
      url: route.url,
      headers: {},
      expectedServerId,
      fetchFn: plainFetch,
      signal,
    });
    if (health.kind !== "answered") return false;
    const auth = await resolveDirectAuthForRoute(profile, route.url);
    return directSessionReady(route.url, auth, signal);
  }

  function refreshSnapshotRoute(profile: ServerProfile): void {
    if (
      snapshot === null ||
      snapshot.profile.id !== profile.id ||
      activeRoute === null
    ) {
      return;
    }
    setSnapshot({
      ...snapshot,
      route: routeSnapshotFor(profile, activeRoute),
    });
  }

  async function learnRoutesAndMaybeUpgrade(
    profile: ServerProfile,
    client: ProfileClient,
    currentRoute: MobileServerRoute,
    generation: number,
  ): Promise<void> {
    const routesStore = deps.routesStore;
    const signal = profileLifetime?.signal;
    if (
      routesStore === undefined ||
      signal === undefined ||
      signal.aborted ||
      learning ||
      profileGeneration !== generation
    ) {
      return;
    }
    learning = true;
    try {
      const config = await client.sdk.system.config({ signal });
      if (signal.aborted || profileGeneration !== generation) return;
      const serverId =
        typeof config.serverId === "string" && config.serverId.length > 0
          ? config.serverId
          : null;
      if (serverId === null) return;
      const learnedRoutes: MobileServerRoute[] = Array.isArray(config.routes)
        ? config.routes.map((route) => ({
            url: route.url,
            kind: route.kind,
            providerId: route.providerId,
            displayName: route.displayName,
          }))
        : [];
      const record = routesStore.learn(profile.id, profile.serverUrl, {
        serverId,
        routes: learnedRoutes,
      });
      refreshSnapshotRoute(profile);
      if (record.pinnedRouteUrl !== null || selecting) return;
      const candidates = candidatesFor(profile);
      const currentIndex = candidates.findIndex((candidate) =>
        sameRoute(candidate.url, currentRoute.url),
      );
      const better =
        currentIndex === -1 ? candidates : candidates.slice(0, currentIndex);
      if (better.length === 0) return;

      for (const candidate of better) {
        if (signal.aborted || profileGeneration !== generation) return;
        if (await probeCandidate(profile, candidate, signal)) {
          activateRoute(profile, candidate, generation);
          return;
        }
        if (
          !isConnectAnchorRoute(profile, candidate.url) &&
          config.requireSignIn &&
          deps.autoEnrollRouteDevice !== undefined
        ) {
          const enrolled = await deps.autoEnrollRouteDevice({
            profile,
            ownerUrl: currentRoute.url,
            ownerFetch: client.fetch,
            targetRouteUrl: candidate.url,
            expectedServerId: serverId,
            signal,
          });
          if (signal.aborted || profileGeneration !== generation) return;
          if (enrolled !== null) {
            routesStore.setDeviceCredentialId(
              profile.id,
              profile.serverUrl,
              enrolled.credentialId,
            );
            if (deps.deviceAuthForRoute !== undefined) {
              await deps.deviceAuthForRoute({
                profile,
                serverUrl: candidate.url,
                credentialId: enrolled.credentialId,
              });
            }
            if (signal.aborted || profileGeneration !== generation) return;
            activateRoute(profile, candidate, generation);
            return;
          }
        }
      }
    } catch {
      return;
    } finally {
      learning = false;
    }
  }

  async function selectAndActivate(
    profile: ServerProfile,
    generation: number,
    options: { showSelecting: boolean },
  ): Promise<void> {
    const signal = profileLifetime?.signal;
    if (
      signal === undefined ||
      signal.aborted ||
      profileGeneration !== generation ||
      selecting
    ) {
      return;
    }
    const candidates = candidatesFor(profile);
    const fallback = candidates[0] ?? anchorRouteForProfile(profile);
    if (options.showSelecting) {
      const placeholderRoute = activeRoute ?? fallback;
      const placeholderClient = deps.registry.getClientForProfile({
        id: profile.id,
        serverUrl: placeholderRoute.url,
      });
      setSnapshot({
        profile,
        client: placeholderClient,
        session: { status: "authenticating" },
        route: routeSnapshotFor(profile, placeholderRoute),
      });
    }
    selecting = true;
    try {
      const winner = await selectServerRoute(
        candidates,
        (candidate, probeSignal) => {
          const combined = new AbortController();
          const abort = () => combined.abort();
          if (signal.aborted || probeSignal.aborted) {
            combined.abort();
          } else {
            signal.addEventListener("abort", abort, { once: true });
            probeSignal.addEventListener("abort", abort, { once: true });
          }
          return probeCandidate(profile, candidate, combined.signal).finally(
            () => {
              signal.removeEventListener("abort", abort);
              probeSignal.removeEventListener("abort", abort);
            },
          );
        },
      );
      if (signal.aborted || profileGeneration !== generation) return;
      const chosen = winner ?? fallback;
      if (
        !options.showSelecting &&
        activeRoute !== null &&
        sameRoute(activeRoute.url, chosen.url)
      ) {
        return;
      }
      activateRoute(profile, chosen, generation);
    } finally {
      selecting = false;
    }
  }

  async function checkRoutesOnFailure(
    profile: ServerProfile,
    failedRoute: MobileServerRoute,
    generation: number,
    attempts: number,
  ): Promise<void> {
    const signal = profileLifetime?.signal;
    if (
      deps.routesStore === undefined ||
      signal === undefined ||
      signal.aborted ||
      profileGeneration !== generation ||
      selecting
    ) {
      return;
    }
    const candidates = candidatesFor(profile);
    if (candidates.length <= 1) return;
    if (now() - lastFailoverAt < ROUTE_FAILOVER_COOLDOWN_MS) return;
    lastFailoverAt = now();
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (await probeCandidate(profile, failedRoute, signal)) return;
      if (signal.aborted || profileGeneration !== generation) return;
    }
    await selectAndActivate(profile, generation, { showSelecting: false });
  }

  async function checkRoutesOnForeground(
    profile: ServerProfile,
    generation: number,
    force: boolean,
  ): Promise<void> {
    const signal = profileLifetime?.signal;
    if (
      deps.routesStore === undefined ||
      signal === undefined ||
      signal.aborted ||
      profileGeneration !== generation ||
      selecting ||
      activeRoute === null
    ) {
      return;
    }
    if (
      !force &&
      now() - lastForegroundCheckAt < ROUTE_FOREGROUND_CHECK_DEBOUNCE_MS
    ) {
      return;
    }
    lastForegroundCheckAt = now();
    const candidates = candidatesFor(profile);
    if (candidates.length <= 1) {
      if (snapshot !== null && snapshot.profile.id === profile.id) {
        void learnRoutesAndMaybeUpgrade(
          profile,
          snapshot.client,
          activeRoute,
          generation,
        );
      }
      return;
    }
    const current = activeRoute;
    const currentAnswering = await probeCandidate(profile, current, signal);
    if (signal.aborted || profileGeneration !== generation) return;
    if (!currentAnswering) {
      await selectAndActivate(profile, generation, { showSelecting: false });
      return;
    }
    const stored = deps.routesStore.read(profile.id, profile.serverUrl);
    if (
      stored?.pinnedRouteUrl !== null &&
      stored?.pinnedRouteUrl !== undefined
    ) {
      return;
    }
    const currentIndex = candidates.findIndex((candidate) =>
      sameRoute(candidate.url, current.url),
    );
    const better =
      currentIndex === -1 ? candidates : candidates.slice(0, currentIndex);
    if (better.length === 0) return;
    selecting = true;
    try {
      const winner = await selectServerRoute(better, (candidate, probeSignal) =>
        probeCandidate(profile, candidate, probeSignal),
      );
      if (signal.aborted || profileGeneration !== generation) return;
      if (winner !== null && !sameRoute(winner.url, current.url)) {
        activateRoute(profile, winner, generation);
        return;
      }
    } finally {
      selecting = false;
    }
    if (snapshot !== null && snapshot.profile.id === profile.id) {
      void learnRoutesAndMaybeUpgrade(
        profile,
        snapshot.client,
        current,
        generation,
      );
    }
  }

  function subscribeConfigChanges(
    profile: ServerProfile,
    client: ProfileClient,
    route: MobileServerRoute,
    generation: number,
  ): () => void {
    if (deps.routesStore === undefined) return () => {};
    const target = { kind: "system" } as const;
    client.realtime.subscribe(target);
    const unsubscribe = client.realtime.onChanged((message) => {
      if (message.entity === "system") {
        void learnRoutesAndMaybeUpgrade(profile, client, route, generation);
      }
    });
    return () => {
      unsubscribe();
      client.realtime.unsubscribe(target);
    };
  }

  function activateDirectRoute(
    profile: ServerProfile,
    client: ProfileClient,
    route: MobileServerRoute,
    generation: number,
  ): void {
    const credentialId = resolveRouteCredentialId(profile, route.url);
    const needsDeviceAuth =
      (profile.mode === "direct" &&
        sameRoute(profile.serverUrl, route.url) &&
        profile.access !== null) ||
      credentialId !== null;
    if (!needsDeviceAuth) {
      const disconnectRealtime = connectProfileClient(client, deps.appState);
      const unsubscribeConfig = subscribeConfigChanges(
        profile,
        client,
        route,
        generation,
      );
      const unsubscribeConnectFailed = client.realtime.onConnectFailed(
        (event) => {
          if (event.authRejected || client.realtime.isSuspended()) return;
          void checkRoutesOnFailure(profile, route, generation, 2);
        },
      );
      teardownRoute = () => {
        unsubscribeConfig();
        unsubscribeConnectFailed();
        disconnectRealtime();
      };
      setSnapshot({
        profile,
        client,
        session: IDLE_SESSION,
        route: routeSnapshotFor(profile, route),
      });
      void learnRoutesAndMaybeUpgrade(profile, client, route, generation);
      return;
    }
    activateSignedInDirectRoute(profile, client, route, generation);
  }

  function activateSignedInDirectRoute(
    profile: ServerProfile,
    client: ProfileClient,
    route: MobileServerRoute,
    generation: number,
  ): void {
    const currentRouteGeneration = routeGeneration;
    let disposed = false;
    let checking = false;
    let disconnectRealtime: (() => void) | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let sessionExpiresAt = 0;
    let unsubscribeRevoked: (() => void) | null = null;
    let unsubscribeConfig: (() => void) | null = null;
    let unsubscribeConnectFailed: (() => void) | null = null;
    const isCurrentRoute = (): boolean =>
      !disposed &&
      profileGeneration === generation &&
      routeGeneration === currentRouteGeneration;
    const publishSession = (session: SessionState): void => {
      if (!isCurrentRoute() || snapshot?.client !== client) return;
      setSnapshot({
        ...snapshot,
        session,
        route: routeSnapshotFor(profile, route),
      });
    };
    const clearRefresh = (): void => {
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      refreshTimer = null;
    };
    const signedOut = (): void => {
      clearRefresh();
      disconnectRealtime?.();
      disconnectRealtime = null;
      if (
        profile.mode === "connect" &&
        deps.routesStore !== undefined &&
        !isConnectAnchorRoute(profile, route.url)
      ) {
        deps.routesStore.setDeviceCredentialId(
          profile.id,
          profile.serverUrl,
          null,
        );
        void selectAndActivate(profile, generation, { showSelecting: true });
        return;
      }
      publishSession({
        status: "auth-required",
        detail: DIRECT_ACCESS_REVOKED_DETAIL,
      });
    };
    const scheduleRefresh = (delayMs: number): void => {
      clearRefresh();
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void refreshBrowserSession(auth);
      }, delayMs);
    };
    let auth: DirectDeviceAuth | null = null;
    const refreshBrowserSession = async (
      current: DirectDeviceAuth | null,
    ): Promise<void> => {
      if (!isCurrentRoute() || current === null) return;
      try {
        const session = await current.mintBrowserSession();
        await installDeviceBrowserCookie(deps.cookieStore, route.url, session);
        if (!isCurrentRoute()) return;
        sessionExpiresAt = session.expiresAt;
        scheduleRefresh(
          Math.min(
            DEVICE_BROWSER_SESSION_REFRESH_MS,
            Math.max(
              DEVICE_BROWSER_SESSION_RETRY_MS,
              session.expiresAt -
                now() -
                DEVICE_BROWSER_SESSION_MIN_REMAINING_MS,
            ),
          ),
        );
        if (disconnectRealtime === null) {
          disconnectRealtime = connectProfileClient(client, deps.appState);
          unsubscribeConfig = subscribeConfigChanges(
            profile,
            client,
            route,
            generation,
          );
          unsubscribeConnectFailed = client.realtime.onConnectFailed(
            (event) => {
              if (event.authRejected || client.realtime.isSuspended()) return;
              void checkRoutesOnFailure(profile, route, generation, 2);
            },
          );
          publishSession(IDLE_SESSION);
          void learnRoutesAndMaybeUpgrade(profile, client, route, generation);
        }
      } catch (error) {
        if (!isCurrentRoute()) return;
        if (error instanceof DeviceAccessRevokedError) {
          signedOut();
          return;
        }
        if (
          deps.routesStore !== undefined &&
          candidatesFor(profile).length > 1
        ) {
          void checkRoutesOnFailure(profile, route, generation, 1);
        }
        scheduleRefresh(DEVICE_BROWSER_SESSION_RETRY_MS);
        if (disconnectRealtime === null) {
          publishSession({
            status: "error",
            detail: `Could not start this phone’s session: ${describeError(error)}`,
            retryAt: now() + DEVICE_BROWSER_SESSION_RETRY_MS,
          });
        }
      }
    };
    const appStateSubscription = deps.appState.addEventListener(
      "change",
      (state) => {
        if (
          state === "active" &&
          sessionExpiresAt - now() < DEVICE_BROWSER_SESSION_MIN_REMAINING_MS
        ) {
          void refreshBrowserSession(auth);
        }
      },
    );
    const unsubscribeAuthFailure = client.onAuthFailure((failure) => {
      if (checking || !isCurrentRoute()) return;
      if (failure.source === "fetch" && failure.status !== 401) return;
      checking = true;
      void directAccessAccepted(client)
        .then((accepted) => {
          if (accepted || !isCurrentRoute()) return;
          signedOut();
        })
        .finally(() => {
          checking = false;
        });
    });
    renewCurrent = async () => {
      const before = sessionExpiresAt;
      await refreshBrowserSession(auth);
      return (
        isCurrentRoute() &&
        sessionExpiresAt > before &&
        sessionExpiresAt > now()
      );
    };
    teardownRoute = () => {
      disposed = true;
      renewCurrent = null;
      clearRefresh();
      appStateSubscription.remove();
      unsubscribeAuthFailure();
      unsubscribeRevoked?.();
      unsubscribeConfig?.();
      unsubscribeConnectFailed?.();
      disconnectRealtime?.();
      disconnectRealtime = null;
    };
    setSnapshot({
      profile,
      client,
      session: { status: "authenticating" },
      route: routeSnapshotFor(profile, route),
    });
    resolveDirectAuthForRoute(profile, route.url).then(
      (resolved) => {
        if (!isCurrentRoute()) return;
        if (resolved === null) {
          signedOut();
          return;
        }
        auth = resolved;
        unsubscribeRevoked = resolved.onRevoked(signedOut);
        void refreshBrowserSession(resolved);
      },
      (error: unknown) => {
        if (!isCurrentRoute()) return;
        publishSession({
          status: "error",
          detail: `Could not read this phone’s sign-in: ${describeError(error)}`,
          retryAt: now(),
        });
      },
    );
  }

  function activateConnectRoute(
    profile: ConnectServerProfile,
    client: ProfileClient,
    route: MobileServerRoute,
    generation: number,
  ): void {
    const scheduler = deps.createSessionScheduler();
    let disconnectRealtime: (() => void) | null = null;
    let unsubscribeConfig: (() => void) | null = null;
    let lastVerifyAt = -Infinity;
    let refetchTimer: ReturnType<typeof setTimeout> | null = null;
    let remints = 0;
    let breaker: {
      retryAt: number;
      timer: ReturnType<typeof setTimeout>;
    } | null = null;
    const publishSession = (session: SessionState): void => {
      if (snapshot?.client !== client) return;
      setSnapshot({
        ...snapshot,
        session:
          breaker !== null && session.status === "authenticated"
            ? {
                status: "error",
                detail: AUTH_FAILURE_BREAKER_DETAIL,
                retryAt: breaker.retryAt,
              }
            : session,
        route: routeSnapshotFor(profile, route),
      });
    };
    const resetBreaker = (): void => {
      if (breaker === null) return;
      clearTimeout(breaker.timer);
      breaker = null;
    };
    const unsubscribe = scheduler.onStateChange((session) => {
      if (session.status === "authenticated") {
        if (!session.restored) lastVerifyAt = Date.now();
        refetchQueriesRejectedBeforeSession(client.queryClient);
        if (disconnectRealtime === null) {
          disconnectRealtime = connectProfileClient(client, deps.appState);
          unsubscribeConfig = subscribeConfigChanges(
            profile,
            client,
            route,
            generation,
          );
        }
        void learnRoutesAndMaybeUpgrade(profile, client, route, generation);
      } else if (
        session.status === "auth-required" &&
        disconnectRealtime !== null
      ) {
        unsubscribeConfig?.();
        unsubscribeConfig = null;
        disconnectRealtime();
        disconnectRealtime = null;
      }
      publishSession(session);
    });
    const unbindAppState = bindSessionToAppState(scheduler, deps.appState);

    let verifying = false;
    const verifySession = (): void => {
      if (verifying) return;
      verifying = true;
      lastVerifyAt = Date.now();
      void scheduler
        .verifySession()
        .then((session) => {
          if (session.status === "authenticated") {
            client.realtime.probeOrReconnect();
          }
        })
        .finally(() => {
          verifying = false;
        });
    };
    const refetchRejectedSoon = (): void => {
      if (refetchTimer !== null) return;
      refetchTimer = setTimeout(() => {
        refetchTimer = null;
        refetchQueriesRejectedBeforeSession(client.queryClient);
      }, AUTH_FAILURE_REFETCH_DELAY_MS);
    };
    const tripBreaker = (): void => {
      const retryAt = Date.now() + AUTH_FAILURE_BREAKER_COOLDOWN_MS;
      breaker = {
        retryAt,
        timer: setTimeout(() => {
          breaker = null;
          publishSession(scheduler.getState());
          verifySession();
        }, AUTH_FAILURE_BREAKER_COOLDOWN_MS),
      };
      publishSession(scheduler.getState());
    };
    const unsubscribeAuthFailure = client.onAuthFailure(() => {
      if (breaker !== null) return;
      if (scheduler.getState().status !== "authenticated") return;
      const sinceVerify = Date.now() - lastVerifyAt;
      if (sinceVerify < AUTH_FAILURE_VERIFY_DEBOUNCE_MS) {
        refetchRejectedSoon();
        return;
      }
      if (verifying) return;
      if (sinceVerify >= AUTH_FAILURE_STREAK_WINDOW_MS) remints = 0;
      if (remints >= AUTH_FAILURE_MAX_REMINTS) {
        tripBreaker();
        return;
      }
      remints += 1;
      verifySession();
    });
    const unsubscribeConnected = client.realtime.onConnected(() => {
      remints = 0;
      if (breaker === null) return;
      resetBreaker();
      publishSession(scheduler.getState());
      refetchQueriesRejectedBeforeSession(client.queryClient);
    });
    const unsubscribeConnectFailed = client.realtime.onConnectFailed(
      (event) => {
        if (event.authRejected) return;
        if (client.realtime.isSuspended()) return;
        if (
          deps.routesStore !== undefined &&
          candidatesFor(profile).length > 1
        ) {
          void checkRoutesOnFailure(profile, route, generation, 2);
        }
        if (Date.now() - lastVerifyAt < CONNECT_FAILURE_VERIFY_INTERVAL_MS) {
          return;
        }
        verifySession();
      },
    );

    teardownRoute = () => {
      unsubscribe();
      unbindAppState();
      unsubscribeAuthFailure();
      unsubscribeConnectFailed();
      unsubscribeConnected();
      unsubscribeConfig?.();
      unsubscribeConfig = null;
      if (refetchTimer !== null) {
        clearTimeout(refetchTimer);
        refetchTimer = null;
      }
      resetBreaker();
      disconnectRealtime?.();
      disconnectRealtime = null;
      scheduler.stop();
    };
    setSnapshot({
      profile,
      client,
      session: scheduler.getState(),
      route: routeSnapshotFor(profile, route),
    });
    void scheduler.start(profile);
  }

  function activateRoute(
    profile: ServerProfile,
    route: MobileServerRoute,
    generation: number,
  ): void {
    if (profileGeneration !== generation) return;
    teardownCurrentRoute();
    activeRoute = route;
    const client = deps.registry.getClientForProfile({
      id: profile.id,
      serverUrl: route.url,
    });
    if (isConnectAnchorRoute(profile, route.url)) {
      activateConnectRoute(
        profile as ConnectServerProfile,
        client,
        route,
        generation,
      );
    } else {
      activateDirectRoute(profile, client, route, generation);
    }
  }

  function activateProfile(profile: ServerProfile): void {
    const generation = profileGeneration;
    const lifetime = new AbortController();
    profileLifetime = lifetime;
    activeProfile = profile;
    const appStateSubscription = deps.appState.addEventListener(
      "change",
      (state) => {
        if (state === "active") {
          void checkRoutesOnForeground(profile, generation, false);
        }
      },
    );
    const unsubscribeRoutesStore = deps.routesStore?.subscribe(() => {
      if (profileGeneration === generation) refreshSnapshotRoute(profile);
    });
    teardownProfile = () => {
      appStateSubscription.remove();
      unsubscribeRoutesStore?.();
    };
    const candidates = candidatesFor(profile);
    const anchor = anchorRouteForProfile(profile);
    const singleAnchor =
      deps.routesStore === undefined ||
      (candidates.length <= 1 &&
        sameRoute((candidates[0] ?? anchor).url, profile.serverUrl));
    if (singleAnchor) {
      activateRoute(profile, candidates[0] ?? anchor, generation);
      return;
    }
    void selectAndActivate(profile, generation, { showSelecting: true });
  }

  return {
    activate(profile) {
      if (profile === null) {
        teardownCurrentProfile();
        setSnapshot(null);
        return;
      }
      const nextIdentity = connectionIdentity(profile);
      if (identity === nextIdentity && snapshot) {
        activeProfile = profile;
        if (snapshot.profile !== profile) {
          setSnapshot({ ...snapshot, profile });
        }
        return;
      }
      teardownCurrentProfile();
      identity = nextIdentity;
      activateProfile(profile);
    },
    getSnapshot: () => snapshot,
    renewBrowserSession: () => renewCurrent?.() ?? Promise.resolve(false),
    async pinRoute(url) {
      const profile = activeProfile;
      if (profile === null || deps.routesStore === undefined) return;
      const generation = profileGeneration;
      deps.routesStore.setPinnedRouteUrl(profile.id, profile.serverUrl, url);
      refreshSnapshotRoute(profile);
      await selectAndActivate(profile, generation, { showSelecting: false });
    },
    reportLoadFailure() {
      const profile = activeProfile;
      const route = activeRoute;
      if (profile === null || route === null) return;
      void checkRoutesOnFailure(profile, route, profileGeneration, 1);
    },
    async recheckRoutes() {
      const profile = activeProfile;
      if (profile === null) return;
      await checkRoutesOnForeground(profile, profileGeneration, true);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
