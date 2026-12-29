import { createElement, use, type ComponentType } from "react";
import type {
  SettingsPluginPageProps,
  SettingsProjectFoldersProps,
  SettingsVisibilityProps,
} from "@/lib/settings-slots";

function loadedOnce<Module>(load: () => Promise<Module>) {
  let loaded: Module | null = null;
  let pending: Promise<Module> | null = null;
  const start = (): Promise<Module> => {
    pending ??= load().then(
      (module) => {
        loaded = module;
        return module;
      },
      (error: unknown) => {
        pending = null;
        throw error;
      },
    );
    return pending;
  };
  return { load: start, useModule: (): Module => loaded ?? use(start()) };
}

const views = loadedOnce(
  () => import("@/components/settings/settings-section-views"),
);
const visibilities = loadedOnce(
  () => import("@/components/settings/settings-section-visibility"),
);

const pluginPages = loadedOnce(
  () => import("@/components/plugin/PluginSettingsSections"),
);

export const loadSettingsViews = views.load;
export const loadSettingsVisibilities = visibilities.load;

export function sectionView(
  name: keyof Awaited<ReturnType<typeof loadSettingsViews>>,
): ComponentType<object> {
  return function SettingsSectionPart() {
    return createElement(views.useModule()[name]);
  };
}

export function sectionVisibility(
  name: keyof Awaited<ReturnType<typeof loadSettingsVisibilities>>,
): ComponentType<SettingsVisibilityProps> {
  return function SettingsVisibilityPart(props) {
    return createElement(visibilities.useModule()[name], props);
  };
}

export function SettingsPluginPage(props: SettingsPluginPageProps) {
  return createElement(
    pluginPages.useModule().PluginPageSettingsSections,
    props,
  );
}

export function SettingsProjectFolders(props: SettingsProjectFoldersProps) {
  return createElement(views.useModule().SettingsProjectFolders, props);
}
