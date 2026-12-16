import { lazy, Suspense, type ComponentType } from "react";
import type { PluginAppBuilder } from "@get-bb/plugin-sdk";
import { describeService } from "@get-bb/plugin";
import { AppCommands, ComposerCommands } from "@get-bb/plugin/app-commands";
import {
  displayContracts,
  displayOwners,
  displayOptions,
  registerDisplay,
} from "./builtin-display";
import {
  claims,
  isRenderer,
  renderContracts,
  renderOwners,
  renderOptions,
  registerRenderer,
} from "./builtin-renderers";
import { builtinDecorations } from "./builtin-decorations";
import { ThreadDecorations } from "@get-bb/plugin/thread-decorations";
import { InputOutlet } from "./input-outlet";
import {
  MachineInputView,
  EnvironmentInputView,
} from "@get-bb/plugin/provider-inputs";
import { builtinCommands } from "./builtin-commands";
import { InteractionView } from "@get-bb/plugin/interaction-view";
import { FormOutlet } from "./form-outlet";
import { SettingsView, readPanel } from "@get-bb/plugin/settings-view";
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
  "files",
  "machines",
  "environments",
  "plugin",
  "interactions",
  "settings",
  "threads",
]);
const views = [
  InteractionView,
  SettingsView,
  ThreadView,
  MachineInputView,
  EnvironmentInputView,
  ...displayContracts,
  ...renderContracts,
];
const contracts = [...views, AppCommands, ComposerCommands, ThreadDecorations];
const slotOwners = {
  ...renderOwners,
  panel: SettingsView.id,
  machineInputs: MachineInputView.id,
  environmentInputs: EnvironmentInputView.id,
  ...displayOwners,
  form: InteractionView.id,
  section: SettingsView.id,
  banner: ThreadView.id,
  directive: ThreadView.id,
  actionTab: ThreadView.id,
};
type Slot = keyof typeof slotOwners;
const slots = Object.keys(slotOwners) as Slot[];

function validateContribution(
  _id: string,
  name: string,
  key: string,
  options: unknown,
) {
  if (
    name === "glyph"
      ? key.trim() !== key
      : name === "directive"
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
  if (isRenderer(name)) return renderOptions(name, key, options);
  if (name === "panel") return readPanel(options);
  if (name === "actionTab") return readThreadTabOptions(options);
  return displayOptions(name, options);
}

function register(
  app: PluginAppBuilder,
  name: Slot,
  item: Contribution,
  active: () => boolean,
) {
  const { id, component } = item;
  switch (name) {
    case "form":
      app.slots.pendingInteraction({
        id,
        component: (props) => (
          <FormOutlet
            key={JSON.stringify([
              props.interaction.threadId,
              props.interaction.id,
            ])}
            {...props}
            item={item}
            active={active}
          />
        ),
      });
      break;
    case "machineInputs":
      app.slots.experimental_machineProviderInputs({
        machineProviderId: id,
        component: (props) => (
          <InputOutlet {...props} item={item} active={active} />
        ),
      });
      return;
    case "environmentInputs":
      app.slots.experimental_environmentProviderInputs({
        environmentProviderId: id,
        component: (props) => (
          <InputOutlet {...props} item={item} active={active} />
        ),
      });
      return;
    case "panel": {
      const { page, title, description } = readPanel(item.options);
      app.slots.settingsSection({
        id,
        title,
        description,
        experimental_page: page,
        component: component as ComponentType<object>,
      });
      return;
    }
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
      break;
    default:
      if (isRenderer(name)) return registerRenderer(app, name, item);
      registerDisplay(app, name, item);
  }
}
export function builtinViews(changed: () => void) {
  const commands = builtinCommands();
  const stores = new Map<Slot, OutletStore>();
  const source: ServiceSource = {
    ...readServiceEntry(
      {
        format: 1,
        provides: contracts.map((view) => describeService(view)),
        inject: [],
        optional: [],
      },
      {
        pluginId: "@bb/views",
        runtime: "app",
        coreNames: appCoreNames,
        allowedCore: new Set(contracts.map((view) => view.id)),
      },
    ),
    contributionKeys: claims,
    validateContribution,
    apply(scope) {
      for (const view of views) scope.provide(view.id, {});
      scope.provide(ThreadDecorations.id, builtinDecorations());
      scope.provide(AppCommands.id, commands.app);
      scope.provide(ComposerCommands.id, commands.composer);
      scope.effect(() => {
        const releases = slots.map((name) => {
          const store = scope.outlet(slotOwners[name], name);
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
    collect(pluginId: string, previous?: readonly Contribution[]) {
      const actions = commands.collect(pluginId);
      const entries = slots.flatMap((name) =>
        (stores.get(name)?.getSnapshot() ?? [])
          .filter((item) => item.pluginId === pluginId)
          .map((item) => ({ name, item })),
      );
      if (
        (previous !== undefined || !actions.length) &&
        entries.length === (previous?.length ?? 0) &&
        entries.every(({ item }, i) => item === previous?.[i])
      )
        return;
      const registrations =
        !entries.length && !actions.length
          ? undefined
          : collectPluginAppRegistrations(
              definePluginApp((app) => {
                for (const { name, item } of entries) {
                  register(
                    app,
                    name,
                    item,
                    () =>
                      stores.get(name)?.getSnapshot().includes(item) ?? false,
                  );
                }
              }),
            );
      if (registrations) registrations.commandPaletteActions.push(...actions);
      return { contributions: entries.map(({ item }) => item), registrations };
    },
  };
}
