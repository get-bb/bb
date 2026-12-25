import { useEffect } from "react";
import { useAtomValue, useStore } from "jotai";
import { usePluginId } from "@get-bb/plugin/experimental-ui";
import type { Client } from "@get-bb/plugin";
import { useEvent, useService } from "@get-bb/plugin/app";
import { Layout } from "../../shared/layout.js";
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

function subscribe(
  layout: Client<typeof Layout, "app">,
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
  const stop = source.subscribe(update);
  update();
  return stop;
}

let owners = 0;
let unsubscribe: (() => void) | undefined;

export function usePreferencesSync(): void {
  const layout = useService(Layout);
  const store = useStore();
  const pluginId = usePluginId();
  useEffect(() => {
    unsubscribe ??= subscribe(layout, pluginId, store);
    owners++;
    return () => {
      if (--owners === 0) {
        unsubscribe?.();
        unsubscribe = undefined;
      }
    };
  }, [pluginId, layout, store]);
  useEvent(Layout, "changed", applyRemotePreferenceSignal);
}

export function PreferencesSync() {
  usePreferencesSync();
  return null;
}
