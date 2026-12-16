import { lazy, Suspense, type ComponentType } from "react";
import type { PluginAppBuilder } from "@get-bb/plugin-sdk";
import { describeService } from "@get-bb/plugin";
import { SettingsView } from "@get-bb/plugin/settings-view";
import { ThreadView, readThreadTabOptions } from "@get-bb/plugin/thread-view";
import {
  readServiceEntry,
  type Contribution,
  type OutletStore,
  type ServiceSource,
} from "@bb/plugin-runtime";
import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "./plugin-app-definition";

const ThreadOutlet = lazy(() => import("./thread-view-outlet"));
export const appCoreNames: ReadonlySet<string> = new Set([
  "settings",
  "threads",
]);
const slots = ["section", "banner", "directive", "actionTab"] as const;
type Slot = (typeof slots)[number];

function validateContribution(
  _id: string,
  name: string,
  key: string,
  options: unknown,
) {
  if (
    name === "directive"
      ? !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/u.test(key)
      : !/^[a-zA-Z0-9_-]+$/u.test(key)
  ) {
    throw Error(
      "Invalid " +
        (name === "section" ? "settings section" : name) +
        " ID: " +
        key,
    );
  }
  if (name === "actionTab") return readThreadTabOptions(options);
  if (options !== undefined) throw Error("Unexpected slot options: " + name);
}

function register(
  app: PluginAppBuilder,
  name: Slot,
  item: Contribution,
  active: () => boolean,
) {
  const { id, component } = item;
  switch (name) {
    case "section":
      app.slots.settingsSection({
        id,
        component: component as ComponentType<object>,
      });
      break;
    case "banner":
      app.composer.customize({
        id,
        scopes: ["thread"],
        banners: [
          {
            id,
            chrome: "bare",
            component: () => (
              <Suspense fallback={null}>
                <ThreadOutlet item={item} active={active} kind="banner" />
              </Suspense>
            ),
          },
        ],
      });
      break;
    case "directive":
      app.slots.messageDirective({
        id,
        component: ({ message, attributes, source }) => (
          <Suspense fallback={null}>
            <ThreadOutlet
              item={item}
              active={active}
              kind="directive"
              threadId={message.threadId}
              attributes={attributes}
              source={source}
            />
          </Suspense>
        ),
      });
      break;
    case "actionTab":
      app.slots.experimental_tab({
        id,
        context: { kind: "thread" },
        availability: "action",
        ...readThreadTabOptions(item.options),
        component: ({ threadId, params }) => (
          <Suspense fallback={null}>
            <ThreadOutlet
              item={item}
              active={active}
              kind="actionTab"
              threadId={threadId}
              params={params}
            />
          </Suspense>
        ),
      });
  }
}
export function builtinViews(changed: () => void) {
  const stores = new Map<Slot, OutletStore>();
  const source: ServiceSource = {
    ...readServiceEntry(
      {
        format: 1,
        provides: [describeService(SettingsView), describeService(ThreadView)],
        inject: [],
        optional: [],
      },
      {
        pluginId: "@bb/views",
        runtime: "app",
        coreNames: appCoreNames,
        allowedCore: new Set([SettingsView.id, ThreadView.id]),
      },
    ),
    validateContribution,
    apply(scope) {
      scope.provide(SettingsView.id, {});
      scope.provide(ThreadView.id, {});
      scope.effect(() => {
        const releases = slots.map((name) => {
          const store = scope.outlet(
            name === "section" ? SettingsView.id : ThreadView.id,
            name,
          );
          stores.set(name, store);
          return store.subscribe(changed);
        });
        return () => {
          for (const release of releases) release();
          stores.clear();
        };
      });
    },
  };
  return {
    source,
    collect(pluginId: string, previous: readonly Contribution[] = []) {
      const entries = slots.flatMap((name) =>
        (stores.get(name)?.getSnapshot() ?? [])
          .filter((item) => item.pluginId === pluginId)
          .map((item) => ({ name, item })),
      );
      if (
        entries.length === previous.length &&
        entries.every(({ item }, i) => item === previous[i])
      )
        return;
      const registrations = !entries.length
        ? undefined
        : collectPluginAppRegistrations(
            definePluginApp((app) => {
              for (const { name, item } of entries) {
                register(
                  app,
                  name,
                  item,
                  () => stores.get(name)?.getSnapshot().includes(item) ?? false,
                );
              }
            }),
          );
      return { contributions: entries.map(({ item }) => item), registrations };
    },
  };
}
