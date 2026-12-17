import {
  createActiveProfileConnector,
  type ActiveProfileConnector,
} from "@/lib/connection";
import { describeThisDevice } from "@/lib/device-label";
import {
  getDeviceAccessStore,
  getDeviceAuthRegistry,
  getProfileRoutesStore,
  nativeAppState,
  nativeCookieStore,
  nativeDeviceCrypto,
  nativeSessionCache,
} from "@/lib/native";
import { autoEnrollRouteDevice } from "@/lib/routes";
import { createSessionScheduler } from "@/lib/session";
import { getAppProfileClientRegistry } from "./client-registry";

let instance: ActiveProfileConnector | null = null;

export function getActiveProfileConnector(): ActiveProfileConnector {
  if (!instance) {
    const deviceAuth = getDeviceAuthRegistry();
    const deviceStore = getDeviceAccessStore();
    const routesStore = getProfileRoutesStore();
    instance = createActiveProfileConnector({
      registry: getAppProfileClientRegistry(),
      appState: nativeAppState,
      cookieStore: nativeCookieStore,
      routesStore,
      routeFetch: (input, init) => fetch(input, init),
      deviceAuthFor: (profile) => deviceAuth.forProfile(profile),
      deviceAuthForRoute: ({ profile, serverUrl, credentialId }) =>
        deviceAuth.forRoute({
          profileId: profile.id,
          serverUrl,
          credentialId,
        }),
      autoEnrollRouteDevice: async ({
        ownerUrl,
        ownerFetch,
        targetRouteUrl,
        expectedServerId,
        signal,
      }) => {
        const result = await autoEnrollRouteDevice({
          ownerUrl,
          ownerFetch,
          targetRouteUrl,
          expectedServerId,
          deviceLabel: `bb mobile on ${describeThisDevice()}`,
          crypto: nativeDeviceCrypto,
          plainFetch: (input, init) => fetch(input, init),
          store: deviceStore,
          signal,
        });
        return result.kind === "enrolled" ? result.record : null;
      },
      createSessionScheduler: () =>
        createSessionScheduler({
          cookieStore: nativeCookieStore,
          sessionCache: nativeSessionCache,
        }),
    });
  }
  return instance;
}

export function waitForActiveConnection(profileId: string): Promise<boolean> {
  const timeoutMs = 5_000;
  const connector = getActiveProfileConnector();
  if (connector.getSnapshot()?.profile.id === profileId) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(ok);
    };
    const unsubscribe = connector.subscribe(() => {
      if (connector.getSnapshot()?.profile.id === profileId) finish(true);
    });
    const timer = setTimeout(() => finish(false), timeoutMs);
  });
}
