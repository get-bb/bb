import { useEffect } from "react";
import { useAtomValue, useStore } from "jotai";
import { experimental_usePluginId } from "@get-bb/plugin-sdk/app";
import { createContextHook } from "@get-bb/plugin-sdk/next/react";
import type entry from "../../app.js";
import {
  applyRemotePreferenceSignal,
  attachPreferencesStore,
  hydratePreferences,
  hydratePreferencesFromMirror,
  preferencesReadyAtom,
} from "./preferences-sync.js";

export function usePreferencesReady(): boolean {
  return useAtomValue(preferencesReadyAtom());
}

const useEntry = createContextHook<typeof entry>();

function subscribe(
  { layout, on }: ReturnType<typeof useEntry>,
  pluginId: string,
  store: ReturnType<typeof useStore>,
) {
  attachPreferencesStore(store, pluginId, layout.set);
  hydratePreferencesFromMirror();
  const source = layout.current();
  function update() {
    const snapshot = source.getSnapshot();
    if (snapshot.status === "ready")
      hydratePreferences(snapshot.data.preferences);
    if (snapshot.status === "error") {
      store.set(preferencesReadyAtom(), true);
      console.warn(
        `${pluginId}: loading preferences failed: ${snapshot.error.message}`,
      );
    }
  }
  const off = on("layout/changed", applyRemotePreferenceSignal);
  const stop = source.subscribe(update);
  update();
  return () => {
    stop();
    off();
  };
}

let owners = 0;
let unsubscribe: (() => void) | undefined;

export function usePreferencesSync(): void {
  const ctx = useEntry();
  const store = useStore();
  const pluginId = experimental_usePluginId();
  useEffect(() => {
    unsubscribe ??= subscribe(ctx, pluginId, store);
    owners++;
    return () => {
      if (--owners === 0) {
        unsubscribe?.();
        unsubscribe = undefined;
      }
    };
  }, [pluginId, ctx, store]);
}

export function PreferencesSync() {
  usePreferencesSync();
  return null;
}
