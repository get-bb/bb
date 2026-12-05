// agents: the person's settings as Agents says them (`AppSettings` from `@bb-box/agents-client`'s
// `createAppSettings`, which the page keeps: page.ts) and the deployment's models,
// as atoms. The settings pages, the model picker and a new thread read these; a change is saved
// with the gateway's `users.saveAppSettings`. The device's own settings (ClientSettings) are
// apart, in hooks/useSettings.ts. See docs/backend-for-front.md, "Settings".
import type {
  AppSettingsState,
  AppSettingsStore,
  ModelCatalog,
} from "@bb-box/agents-client/appSettings";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
} from "@bb-box/agents-protocol";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { thisPage } from "../page";
import { toastManager } from "../toasts";

const EMPTY_STATE: AppSettingsState = {
  settings: DEFAULT_APP_SETTINGS,
  catalog: null,
  status: "empty",
};

let settingsStore: Promise<AppSettingsStore | undefined> | undefined;
let settingsNow: AppSettingsStore | undefined;

/** The page's settings, once it knows who is signed in. Undefined: nobody is, or there is no page. */
export function appSettingsStore(): Promise<AppSettingsStore | undefined> {
  if (settingsStore !== undefined) return settingsStore;
  if (typeof window === "undefined" || window.location === undefined) {
    return Promise.resolve(undefined);
  }
  settingsStore = thisPage()
    .appSettings()
    .then((store) => (settingsNow = store))
    .catch(() => undefined);
  return settingsStore;
}

/** For tests: a store of their own, in place of the page's. */
export function setAppSettingsStoreForTests(
  store: AppSettingsStore | undefined,
): void {
  settingsNow = store;
  settingsStore = Promise.resolve(store);
}

export const appSettingsStateAtom = Atom.make((get): AppSettingsState => {
  let stop = () => {};
  let alive = true;
  get.addFinalizer(() => {
    alive = false;
    stop();
  });
  void appSettingsStore().then((store) => {
    if (!alive || store === undefined) return;
    const update = () => get.setSelf(store.state());
    stop = store.subscribe(update);
    update();
  });
  return settingsNow?.state() ?? EMPTY_STATE;
}).pipe(Atom.keepAlive, Atom.withLabel("agents-app-settings"));

export const appSettingsAtom = Atom.make(
  (get): AppSettings => get(appSettingsStateAtom).settings,
).pipe(Atom.withLabel("agents-app-settings-value"));

export const modelCatalogAtom = Atom.make(
  (get): ModelCatalog | null => get(appSettingsStateAtom).catalog,
).pipe(Atom.withLabel("agents-model-catalog"));

export function useAppSettings(): AppSettings {
  return useAtomValue(appSettingsAtom);
}

/** Change some of the person's settings: shown at once; a refusal takes it back and says so. */
export async function saveAppSettings(
  patch: Partial<AppSettings>,
): Promise<boolean> {
  const store = await appSettingsStore();
  if (store === undefined) return false;
  try {
    await store.save(patch);
    return true;
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Setting not saved",
      description:
        error instanceof Error ? error.message : "The save failed. Try again.",
    });
    return false;
  }
}

/** Read the settings and the models again: the person's default model changed (Account). */
export function refreshAppSettings(): void {
  void appSettingsStore().then((store) => store?.refresh());
}
