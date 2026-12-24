import { useCallback, useSyncExternalStore } from "react";
import { experimental_usePluginId } from "@get-bb/plugin-sdk/app";

const EMPTY_IDS: readonly string[] = [];

const listenersByKey = new Map<string, Set<() => void>>();
const cacheByKey = new Map<
  string,
  { raw: string | null; parsed: readonly string[] }
>();

function storageKeyForPlugin(pluginId: string): string {
  return `bb.${pluginId}.railSidebarPanels.v1`;
}

function readStoredIds(key: string): readonly string[] {
  if (typeof window === "undefined") return EMPTY_IDS;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    return EMPTY_IDS;
  }
  const cached = cacheByKey.get(key);
  if (cached !== undefined && cached.raw === raw) {
    return cached.parsed;
  }
  let parsed: readonly string[] = EMPTY_IDS;
  if (raw !== null) {
    try {
      const value: unknown = JSON.parse(raw);
      if (Array.isArray(value)) {
        parsed = value.filter(
          (entry): entry is string =>
            typeof entry === "string" && entry.length > 0,
        );
      }
    } catch {
      parsed = EMPTY_IDS;
    }
  }
  cacheByKey.set(key, { raw, parsed });
  return parsed;
}

function notifyKey(key: string): void {
  const listeners = listenersByKey.get(key);
  if (listeners === undefined) return;
  for (const listener of listeners) {
    listener();
  }
}

function writeStoredIds(key: string, ids: readonly string[]): void {
  if (typeof window === "undefined") return;
  const serialized = JSON.stringify(ids);
  try {
    window.localStorage.setItem(key, serialized);
  } catch {
    return;
  }
  cacheByKey.set(key, { raw: serialized, parsed: ids });
  notifyKey(key);
}

function subscribeKey(key: string, listener: () => void): () => void {
  let listeners = listenersByKey.get(key);
  if (listeners === undefined) {
    listeners = new Set();
    listenersByKey.set(key, listeners);
  }
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === key) {
      cacheByKey.delete(key);
      listener();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      listenersByKey.delete(key);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function useRailSidebarPanels() {
  const pluginId = experimental_usePluginId();
  const key = storageKeyForPlugin(pluginId);
  const ids = useSyncExternalStore(
    useCallback((listener) => subscribeKey(key, listener), [key]),
    useCallback(() => readStoredIds(key), [key]),
    () => EMPTY_IDS,
  );

  const isSidebarPanel = useCallback(
    (itemId: string) => ids.includes(itemId),
    [ids],
  );

  const setSidebarPanel = useCallback(
    (itemId: string, enabled: boolean) => {
      const current = readStoredIds(key);
      const exists = current.includes(itemId);
      if (enabled && !exists) {
        writeStoredIds(key, [...current, itemId]);
      } else if (!enabled && exists) {
        writeStoredIds(
          key,
          current.filter((candidate) => candidate !== itemId),
        );
      }
    },
    [key],
  );

  const toggleSidebarPanel = useCallback(
    (itemId: string) => {
      const next = !readStoredIds(key).includes(itemId);
      setSidebarPanel(itemId, next);
      return next;
    },
    [key, setSidebarPanel],
  );

  return {
    sidebarPanelIds: ids,
    isSidebarPanel,
    setSidebarPanel,
    toggleSidebarPanel,
  };
}
