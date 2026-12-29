import { getDefaultStore, type WritableAtom } from "jotai";
import type {
  LocalChoice,
  LocalSettings,
} from "@get-bb/plugin-sdk/internal/graph-types";
import { setPreferredTheme, themePreferenceStore } from "@/hooks/useTheme";
import { audioInputDevicePreferenceAtom } from "@/lib/audio-input-device-preference";
import { getBbDesktopInfo, isDesktopBrowserAvailable } from "@/lib/bb-desktop";
import { getFaviconGlyphHref } from "@/lib/favicon-color-preference";
import { openLinksInAppBrowserPreferenceAtom } from "@/lib/in-app-browser-link-preference";
import { rewriteLocalhostLinksPreferenceAtom } from "@/lib/localhost-link-rewrite-preference";
import { membershipStore } from "@/lib/membership";
import { navigateToThreadAfterCreatePreferenceAtom } from "@/lib/root-compose-create-preference";
import { dimInactiveSplitsAtom } from "@/lib/split-layout/atoms";
import { createBrowserImport } from "./browser-import";
import {
  loadedLater,
  ofAtom,
  ready,
  type JotaiStore,
  type Ready,
} from "./observables";
import type { Observable } from "@get-bb/plugin-sdk/internal/graph-types";

function choice<T>(
  source: Observable<T>,
  set: (value: T) => void,
): LocalChoice<T> {
  const observable: Observable<Ready<T>> = ready(source);
  return { observe: () => observable, set };
}

export function createLocalSettings(
  store: JotaiStore = getDefaultStore(),
): LocalSettings {
  const kept = <T>(atom: WritableAtom<T, [T], void>) =>
    choice(ofAtom(store, atom), (value) => store.set(atom, value));
  const details = loadedLater(async () => {
    const { createLocalSettingsDetails } = await import("./details");
    return createLocalSettingsDetails(store);
  });
  const isMember = ready(membershipStore);
  let browserImport: LocalSettings["browserImport"] = null;
  return Object.freeze<LocalSettings>({
    get isDesktop() {
      return getBbDesktopInfo() !== null;
    },
    get hasAppBrowser() {
      return isDesktopBrowserAvailable();
    },
    isMember: { observe: () => isMember },
    goToNewThread: kept(navigateToThreadAfterCreatePreferenceAtom),
    openLinksInAppBrowser: kept(openLinksInAppBrowserPreferenceAtom),
    rewriteLocalhostLinks: kept(rewriteLocalhostLinksPreferenceAtom),
    dimInactiveSplits: kept(dimInactiveSplitsAtom),
    colorScheme: choice(themePreferenceStore, setPreferredTheme),
    microphone: kept(audioInputDevicePreferenceAtom),
    appLinks: {
      observe: details.follow(({ appLinks }) => appLinks),
      async revoke(scheme) {
        const { revokeAppLink } = await details.load();
        await revokeAppLink(scheme);
      },
    },
    faviconUrl: getFaviconGlyphHref(),
    palettePreview: {
      prepare: (themeIds) =>
        details.run(({ palettes }) => palettes.prefetchThemes(themeIds)),
      show: (themeId) =>
        details.run(({ palettes }) => palettes.previewTheme(themeId)),
    },
    pluginChoices: {
      observe: details.follow(({ pluginChoices }) => pluginChoices.rows),
      choose: (id, option) =>
        details.run(({ pluginChoices }) => pluginChoices.choose(id, option)),
    },
    sidebarFooter: {
      observe: details.follow(({ sidebarFooter }) => sidebarFooter.items),
      setShown: (id, shown) =>
        details.run(({ sidebarFooter }) => sidebarFooter.setShown(id, shown)),
      move: (id, overId) =>
        details.run(({ sidebarFooter }) => sidebarFooter.move(id, overId)),
    },
    openTargets: {
      observe: details.follow(({ openTargets }) => openTargets.targets),
      choose: (kind, id) =>
        details.run(({ openTargets }) => openTargets.choose(kind, id)),
      async requestAccess() {
        const { openTargets } = await details.load();
        return openTargets.requestAccess();
      },
    },
    commands: { observe: details.follow(({ commands }) => commands) },
    get browserImport() {
      browserImport ??= createBrowserImport(store);
      return browserImport;
    },
  });
}

export const localSettings = createLocalSettings();
