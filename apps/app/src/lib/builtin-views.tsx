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
import {
  isPanel,
  panelContracts,
  panelOwners,
  panelOptions,
  registerPanel,
} from "./builtin-panels";
import { readPage } from "@get-bb/plugin/app-panels";
import { readFence } from "@get-bb/plugin/app-renderers";
import {
  ThreadLists,
  ThreadRows,
  SidebarNavigation,
  readNavigation,
  readThreadList,
  type NavigationProps,
  type RowMetadataProps,
} from "@get-bb/plugin/sidebar-views";
import { readOrder } from "@get-bb/plugin/app-views";
import {
  ThreadContext,
  readItem,
  readSegment,
} from "@get-bb/plugin/thread-context-view";
import { TimelineViews, readTimeline } from "@get-bb/plugin/timeline-view";
import { registerContext } from "./builtin-thread-context-view";
import { registerTimeline } from "./builtin-timeline-view";
import { ThreadMenus, MessageMenus } from "@get-bb/plugin/app-menus";
import { SidebarFooter } from "@get-bb/plugin/app-footer";
import { builtinFooter } from "./builtin-footer";
import { ComposerFrames, readFrame } from "@get-bb/plugin/composer-view";
import { composerFrame } from "./composer-frame";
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
  type ServiceCaller,
} from "@bb/plugin-runtime";
import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "./plugin-app-definition";

const NavigationOutlet = lazy(() =>
  import("./sidebar-outlets").then((m) => ({ default: m.NavigationOutlet })),
);
const ListOutlet = lazy(() =>
  import("./sidebar-outlets").then((m) => ({ default: m.ListOutlet })),
);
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
  ...panelContracts,
  ThreadLists,
  SidebarNavigation,
  ThreadRows,
  ThreadContext,
  TimelineViews,
  ComposerFrames,
  ...displayContracts,
  ...renderContracts,
];
const contracts = [
  ...views,
  AppCommands,
  SidebarFooter,
  ThreadMenus,
  MessageMenus,
  ComposerCommands,
  ThreadDecorations,
];
const slotOwners = {
  disclosure: SidebarFooter.id,
  ...renderOwners,
  panel: SettingsView.id,
  machineInputs: MachineInputView.id,
  environmentInputs: EnvironmentInputView.id,
  ...panelOwners,
  threadList: ThreadLists.id,
  navigation: SidebarNavigation.id,
  rowMetadata: ThreadRows.id,
  contextItem: ThreadContext.id,
  segment: ThreadContext.id,
  timeline: TimelineViews.id,
  frame: ComposerFrames.id,
  ...displayOwners,
  form: InteractionView.id,
  section: SettingsView.id,
  banner: ThreadView.id,
  directive: ThreadView.id,
  actionTab: ThreadView.id,
};
type Slot = keyof typeof slotOwners;
const slots = Object.keys(slotOwners) as Slot[];

function claims(_id: string, name: string, key: string, options: unknown) {
  if (name === "contextItem")
    return ["segment:" + key, "cardRow:" + key, "cardSection:" + key];
  if (name === "segment" || name === "cardRow" || name === "cardSection")
    return [name + ":" + key];
  if (name === "timeline") {
    const target = readTimeline(key, options);
    return target.kind === "extension" ? [] : ["timeline:" + target.kind];
  }
  if (name === "page") return ["page:" + readPage(options).path];
  if (name === "fence")
    return readFence(options).languages.map(
      (language) => "language:" + language,
    );
  if (name === "section" || name === "panel") return ["settings:" + key];
  return [];
}
function validateContribution(
  footer: ReturnType<typeof builtinFooter>,
  caller: ServiceCaller,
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
  if (name === "disclosure") return footer.reserve(caller, key, options);
  if (isPanel(name)) return panelOptions(name, options);
  if (name === "threadList") return readThreadList(options);
  if (name === "navigation") return readNavigation(options);
  if (name === "rowMetadata") return readOrder(options);
  if (name === "timeline") return readTimeline(key, options);
  if (name === "segment") return readSegment(options);
  if (name === "contextItem") return readItem(options);
  if (name === "frame") return readFrame(options);
  if (isRenderer(name)) return renderOptions(name, key, options);
  if (name === "panel") return readPanel(options);
  if (name === "actionTab") return readThreadTabOptions(options);
  return displayOptions(name, options);
}

function register(
  app: PluginAppBuilder,
  name: Exclude<Slot, "disclosure">,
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
    case "rowMetadata": {
      const Meta = component as ComponentType<RowMetadataProps>;
      app.slots.experimental_threadRowMetadata({
        id,
        ...readOrder(item.options),
        component: ({ thread }) => {
          const {
            id: threadId,
            projectId,
            providerId,
            displayTitle,
            sectionId,
            parentThreadId,
          } = thread;
          return (
            <Meta
              threadId={threadId}
              projectId={projectId}
              providerId={providerId}
              displayTitle={displayTitle}
              sectionId={sectionId}
              parentThreadId={parentThreadId}
            />
          );
        },
      });
      return;
    }
    case "navigation": {
      const Nav = component as ComponentType<NavigationProps>;
      const { header, ...options } = readNavigation(item.options);
      app.slots.experimental_sidebarNavigation({
        id,
        ...options,
        component: (props) => (
          <Suspense fallback={null}>
            <NavigationOutlet {...props} item={item} active={active} />
          </Suspense>
        ),
        headerComponent: header
          ? ({ width, controlSize, isCompactViewport }) => (
              <Nav
                part="header"
                width={width}
                controlSize={controlSize}
                isCompactViewport={isCompactViewport}
              />
            )
          : undefined,
      });
      return;
    }
    case "threadList":
      app.slots.experimental_threadList({
        id,
        ...readThreadList(item.options),
        component: (props) => (
          <Suspense fallback={null}>
            <ListOutlet {...props} item={item} active={active} />
          </Suspense>
        ),
      });
      return;
    case "timeline":
      return registerTimeline(app, item, active);
    case "segment":
    case "contextItem":
      return registerContext(app, name, item, active);
    case "frame":
      app.slots.experimental_composer({
        id,
        ...readFrame(item.options),
        component: composerFrame(item, active),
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
      if (isPanel(name)) return registerPanel(app, name, item);
      registerDisplay(app, name, item);
  }
}
export function builtinViews(changed: () => void) {
  const footer = builtinFooter();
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
    validateContribution(_id, name, key, options, caller) {
      return validateContribution(footer, caller, name, key, options);
    },
    apply(scope) {
      for (const view of views) scope.provide(view.id, {});
      scope.provide(ThreadDecorations.id, builtinDecorations());
      scope.provide(AppCommands.id, commands.app);
      scope.provide(SidebarFooter.id, footer.service);
      scope.provide(ThreadMenus.id, commands.thread);
      scope.provide(MessageMenus.id, commands.message);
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
      const links = footer.actions(pluginId);
      const actions = commands.collect(pluginId);
      const entries = slots.flatMap((name) =>
        (stores.get(name)?.getSnapshot() ?? [])
          .filter((item) => item.pluginId === pluginId)
          .map((item) => ({ name, item })),
      );
      if (
        (previous !== undefined || (!actions.length && !links.length)) &&
        entries.length === (previous?.length ?? 0) &&
        entries.every(({ item }, i) => item === previous?.[i])
      )
        return;
      const registrations =
        !entries.length && !actions.length && !links.length
          ? undefined
          : collectPluginAppRegistrations(
              definePluginApp((app) => {
                for (const link of links) link(app);
                for (const { name, item } of entries) {
                  const active = () =>
                    stores.get(name)?.getSnapshot().includes(item) ?? false;
                  if (name === "disclosure") footer.register(app, item, active);
                  else register(app, name, item, active);
                }
              }),
            );
      if (registrations) for (const apply of actions) apply(registrations);
      return { contributions: entries.map(({ item }) => item), registrations };
    },
  };
}
