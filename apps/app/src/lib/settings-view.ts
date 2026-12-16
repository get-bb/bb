import type { ComponentType } from "react";
import { describeService } from "@get-bb/plugin";
import { SettingsView } from "@get-bb/plugin/settings-view";
import {
  readServiceEntry,
  type ServiceSource,
  type OutletStore,
  type Contribution,
} from "@bb/plugin-runtime";
import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "./plugin-app-definition";

export const appCoreNames: ReadonlySet<string> = new Set(["settings"]);

export function settingsView(changed: () => void) {
  let store: OutletStore | undefined;
  const source: ServiceSource = {
    ...readServiceEntry(
      {
        format: 1,
        provides: [describeService(SettingsView)],
        inject: [],
        optional: [],
      },
      {
        pluginId: "@bb/settings",
        runtime: "app",
        coreNames: appCoreNames,
        allowedCore: new Set([SettingsView.id]),
      },
    ),
    validateContribution(_id, _name, key) {
      if (!/^[a-zA-Z0-9_-]+$/.test(key))
        throw Error("Invalid settings section ID: " + key);
    },
    apply(scope) {
      scope.provide(SettingsView.id, {});
      scope.effect(() => {
        store = scope.outlet(SettingsView.id, "section");
        const off = store.subscribe(changed);
        return () => {
          off();
          store = undefined;
        };
      });
    },
  };
  return {
    source,
    sections(pluginId: string, previous: readonly Contribution[] = []) {
      const sections =
        store?.getSnapshot().filter((item) => item.pluginId === pluginId) ?? [];
      if (
        sections.length === previous.length &&
        sections.every((item, index) => item === previous[index])
      )
        return;
      const registrations = !sections.length
        ? undefined
        : collectPluginAppRegistrations(
            definePluginApp((app) => {
              for (const { id, component } of sections)
                app.slots.settingsSection({
                  id,
                  component: component as ComponentType<object>,
                });
            }),
          );
      return { sections, registrations };
    },
  };
}
