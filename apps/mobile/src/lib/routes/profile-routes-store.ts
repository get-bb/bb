import { z } from "zod";
import {
  mobileServerRouteSchema,
  serverRouteKey,
  type MobileServerRoute,
} from "./route-selection";

export interface ProfileRoutesStorage {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export const profileRouteRecordSchema = z
  .object({
    anchorUrl: z.string().url(),
    serverId: z.string().min(1).nullable(),
    routes: z.array(mobileServerRouteSchema),
    deviceCredentialId: z.string().min(1).nullable(),
    pinnedRouteUrl: z.string().url().nullable(),
  })
  .strict();

export type ProfileRouteRecord = z.infer<typeof profileRouteRecordSchema>;

export interface ProfileRoutesStore {
  read(profileId: string, anchorUrl: string): ProfileRouteRecord | null;
  readAny(profileId: string): ProfileRouteRecord | null;
  routeUrlsFor(profileId: string, anchorUrl: string): string[];
  subscribe(listener: () => void): () => void;
  learn(
    profileId: string,
    anchorUrl: string,
    learned: { serverId: string; routes: readonly MobileServerRoute[] },
  ): ProfileRouteRecord;
  setDeviceCredentialId(
    profileId: string,
    anchorUrl: string,
    credentialId: string | null,
  ): ProfileRouteRecord;
  setPinnedRouteUrl(
    profileId: string,
    anchorUrl: string,
    pinnedRouteUrl: string | null,
  ): ProfileRouteRecord;
  remove(profileId: string): ProfileRouteRecord | null;
}

const ROUTE_RECORD_KEY_PREFIX = "bb.profile.routes.";

function storageKey(profileId: string): string {
  return `${ROUTE_RECORD_KEY_PREFIX}${profileId}`;
}

function parseRecord(raw: string | undefined): ProfileRouteRecord | null {
  if (!raw) return null;
  try {
    const parsed = profileRouteRecordSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function sameRouteUrl(left: string, right: string): boolean {
  try {
    return serverRouteKey(left) === serverRouteKey(right);
  } catch {
    return left === right;
  }
}

function dedupeRoutes(
  routes: readonly MobileServerRoute[],
): MobileServerRoute[] {
  const seen = new Set<string>();
  const result: MobileServerRoute[] = [];
  for (const route of routes) {
    let key: string;
    try {
      key = serverRouteKey(route.url);
    } catch {
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(route);
  }
  return result;
}

export function createMemoryProfileRoutesStorage(): ProfileRoutesStorage {
  const entries = new Map<string, string>();
  return {
    getString: (key) => entries.get(key),
    set(key, value) {
      entries.set(key, value);
    },
    remove(key) {
      entries.delete(key);
    },
  };
}

export function createProfileRoutesStore(
  storage: ProfileRoutesStorage,
): ProfileRoutesStore {
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of listeners) listener();
  };

  function readAny(profileId: string): ProfileRouteRecord | null {
    return parseRecord(storage.getString(storageKey(profileId)));
  }

  function read(
    profileId: string,
    anchorUrl: string,
  ): ProfileRouteRecord | null {
    const record = readAny(profileId);
    if (record === null) return null;
    return sameRouteUrl(record.anchorUrl, anchorUrl) ? record : null;
  }

  function write(
    profileId: string,
    record: ProfileRouteRecord,
  ): ProfileRouteRecord {
    const validated = profileRouteRecordSchema.parse(record);
    storage.set(storageKey(profileId), JSON.stringify(validated));
    emit();
    return validated;
  }

  function baseRecord(
    profileId: string,
    anchorUrl: string,
  ): ProfileRouteRecord {
    return (
      read(profileId, anchorUrl) ?? {
        anchorUrl,
        serverId: null,
        routes: [],
        deviceCredentialId: null,
        pinnedRouteUrl: null,
      }
    );
  }

  return {
    read,
    readAny,
    routeUrlsFor(profileId, anchorUrl) {
      const record = read(profileId, anchorUrl);
      if (record === null) return [anchorUrl];
      const urls: string[] = [anchorUrl];
      for (const route of record.routes) {
        if (!urls.some((existing) => sameRouteUrl(existing, route.url))) {
          urls.push(route.url);
        }
      }
      return urls;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    learn(profileId, anchorUrl, learned) {
      const existing = baseRecord(profileId, anchorUrl);
      const serverChanged =
        existing.serverId !== null && existing.serverId !== learned.serverId;
      const nextRoutes = dedupeRoutes(learned.routes);
      const pinnedStillPresent =
        !serverChanged &&
        existing.pinnedRouteUrl !== null &&
        (sameRouteUrl(existing.pinnedRouteUrl, anchorUrl) ||
          nextRoutes.some((route) =>
            sameRouteUrl(route.url, existing.pinnedRouteUrl!),
          ));
      const next: ProfileRouteRecord = {
        anchorUrl,
        serverId: learned.serverId,
        routes: nextRoutes,
        deviceCredentialId: serverChanged ? null : existing.deviceCredentialId,
        pinnedRouteUrl: pinnedStillPresent ? existing.pinnedRouteUrl : null,
      };
      if (JSON.stringify(existing) === JSON.stringify(next)) {
        if (read(profileId, anchorUrl) !== null) return existing;
      }
      return write(profileId, next);
    },
    setDeviceCredentialId(profileId, anchorUrl, credentialId) {
      const existing = baseRecord(profileId, anchorUrl);
      if (
        existing.deviceCredentialId === credentialId &&
        read(profileId, anchorUrl) !== null
      ) {
        return existing;
      }
      return write(profileId, {
        ...existing,
        deviceCredentialId: credentialId,
      });
    },
    setPinnedRouteUrl(profileId, anchorUrl, pinnedRouteUrl) {
      const existing = baseRecord(profileId, anchorUrl);
      if (
        existing.pinnedRouteUrl === pinnedRouteUrl &&
        read(profileId, anchorUrl) !== null
      ) {
        return existing;
      }
      return write(profileId, {
        ...existing,
        pinnedRouteUrl,
      });
    },
    remove(profileId) {
      const existing = readAny(profileId);
      storage.remove(storageKey(profileId));
      if (existing !== null) emit();
      return existing;
    },
  };
}
