import type { ServerProfile } from "../profiles/profile";
import type { DeviceAccessStore } from "./device-access-store";
import type { DeviceCryptoDeps } from "./device-key";
import {
  createDirectDeviceAuth,
  type DirectDeviceAuth,
} from "./direct-device-auth";

export interface RouteDeviceAuthTarget {
  profileId: string;
  serverUrl: string;
  credentialId: string;
}

export interface DeviceAuthRegistry {
  forProfile(profile: ServerProfile): Promise<DirectDeviceAuth | null>;
  forRoute(target: RouteDeviceAuthTarget): Promise<DirectDeviceAuth | null>;
  clearRoute(profileId: string): void;
  forUrl(url: string): DirectDeviceAuth | null;
  sync(profiles: readonly ServerProfile[]): Promise<void>;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  socketUrlResolver(url: string): Promise<string> | null;
}

export interface CreateDeviceAuthRegistryArgs {
  store: DeviceAccessStore;
  crypto: DeviceCryptoDeps;
  baseFetch: typeof fetch;
  now?: () => number;
}

function requestOrigin(input: RequestInfo | URL): string | null {
  const raw =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function httpOrigin(socketUrl: string): string | null {
  try {
    const url = new URL(socketUrl);
    if (url.protocol === "ws:") url.protocol = "http:";
    if (url.protocol === "wss:") url.protocol = "https:";
    return url.origin;
  } catch {
    return null;
  }
}

export function createDeviceAuthRegistry(
  args: CreateDeviceAuthRegistryArgs,
): DeviceAuthRegistry {
  const byProfile = new Map<string, DirectDeviceAuth>();
  const byRoute = new Map<string, DirectDeviceAuth>();

  const forOrigin = (origin: string | null): DirectDeviceAuth | null => {
    if (origin === null) return null;
    for (const auth of byRoute.values()) {
      if (auth.serverOrigin === origin) return auth;
    }
    for (const auth of byProfile.values()) {
      if (auth.serverOrigin === origin) return auth;
    }
    return null;
  };

  const loadForOrigin = async (
    target: RouteDeviceAuthTarget,
    map: Map<string, DirectDeviceAuth>,
  ): Promise<DirectDeviceAuth | null> => {
    let origin: string;
    try {
      origin = new URL(target.serverUrl).origin;
    } catch {
      map.delete(target.profileId);
      return null;
    }
    const existing = map.get(target.profileId);
    if (
      existing !== undefined &&
      existing.credentialId === target.credentialId &&
      existing.serverOrigin === origin
    ) {
      return existing;
    }
    const record = await args.store.read(target.credentialId);
    if (record === null || record.credentialId !== target.credentialId) {
      map.delete(target.profileId);
      return null;
    }
    const auth = createDirectDeviceAuth({
      profileId: target.profileId,
      serverUrl: target.serverUrl,
      record,
      store: args.store,
      crypto: args.crypto,
      baseFetch: args.baseFetch,
      ...(args.now === undefined ? {} : { now: args.now }),
    });
    map.set(target.profileId, auth);
    return auth;
  };

  const load = async (
    profile: ServerProfile,
  ): Promise<DirectDeviceAuth | null> => {
    if (profile.mode !== "direct" || profile.access === null) {
      byProfile.delete(profile.id);
      return null;
    }
    return loadForOrigin(
      {
        profileId: profile.id,
        serverUrl: profile.serverUrl,
        credentialId: profile.access.credentialId,
      },
      byProfile,
    );
  };

  return {
    forProfile: load,
    forRoute: (target) => loadForOrigin(target, byRoute),
    clearRoute(profileId) {
      byRoute.delete(profileId);
    },
    forUrl(url) {
      return forOrigin(requestOrigin(url));
    },
    async sync(profiles) {
      const ids = new Set(profiles.map((profile) => profile.id));
      const removedCredentials = new Set<string>();
      for (const [id, auth] of [...byProfile.entries()]) {
        if (!ids.has(id)) {
          byProfile.delete(id);
          removedCredentials.add(auth.credentialId);
        }
      }
      for (const [id, auth] of [...byRoute.entries()]) {
        if (!ids.has(id)) {
          byRoute.delete(id);
          removedCredentials.add(auth.credentialId);
        }
      }
      await Promise.all(
        [...removedCredentials].map((credentialId) =>
          args.store.remove(credentialId),
        ),
      );
      await Promise.all(profiles.map((profile) => load(profile)));
    },
    fetch(input, init) {
      const auth = forOrigin(requestOrigin(input));
      return auth === null
        ? args.baseFetch(input, init)
        : auth.fetch(input, init);
    },
    socketUrlResolver(url) {
      const auth = forOrigin(httpOrigin(url));
      return auth === null ? null : auth.websocketUrl(url);
    },
  };
}
