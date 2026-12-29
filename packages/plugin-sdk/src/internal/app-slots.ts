import type {
  PluginAppBuilder,
  ExperimentalPluginActionContext,
  ExperimentalSidebarFooterDisclosureRegistration,
} from "../app-contract.js";
import { registerMessageAction, registerPanelAction } from "./action-slots.js";
import { composerCommand, composerCustomization } from "./composer-slots.js";
import { interactionRenderer } from "./interaction-renderer.js";
import * as targets from "../slot-contracts.js";
import {
  createElement,
  useMemo,
  type ComponentType,
  type ReactNode,
} from "react";
import type { AppSlots, AppOutlet } from "../next-app.js";
import {
  requireSlotId,
  requireFunction,
  requireComponent,
  requireUniqueId,
} from "./composer-customization-validation.js";

interface ReplaceablePart {
  readonly title: string;
  readonly description?: string;
}
export interface AppSlotDeclaration {
  kind: "outlet";
  id: string;
  mode: "single" | "list";
  token: symbol;
  /** The plugin that the slot is named after, when another plugin provides it. */
  owner?: string;
  /** One plugin draws it, or its owner. The person picks which. */
  replaceable?: ReplaceablePart;
}
/** What the owner of a slot can read about an entry. */
export interface AppSlotEntry {
  readonly key: string;
  readonly id: string;
  readonly pluginId: string;
  readonly data: unknown;
}
export interface AppOutletEntries {
  useEntries(): readonly AppSlotEntry[];
}
export interface CollectingAppSlots extends AppSlots {
  declare<Props extends object>(
    name: string | targets.Slot<Props>,
    options?: {
      mode: "single" | "list";
      owner?: string;
      replaceable?: ReplaceablePart;
    },
  ): AppOutlet<Props> & AppOutletEntries;
}

export type CollectedAppSlot =
  | AppSlotDeclaration
  | {
      kind: "contribution";
      target: string;
      id: string;
      order: number;
      /** What Settings shows when this can replace the owner's part. */
      title?: string;
      description?: string;
      data?: unknown;
      component: ComponentType<object>;
    };

export type CreateAppOutlet = (
  declaration: AppSlotDeclaration,
) => ((props: {
  input: object;
  exclude?: readonly string[];
  only?: string;
  children?: ReactNode;
}) => ReactNode) &
  AppOutletEntries;

const builtins = {
  [targets.browserToolbarAction]: "experimental_browserToolbarAction",
  [targets.composerRenderer]: "experimental_composer",
  [targets.diffRenderer]: "experimental_diffRenderer",
  [targets.environmentProviderInputs]: "experimental_environmentProviderInputs",
  [targets.machineProviderInputs]: "experimental_machineProviderInputs",
  [targets.messageMetadata]: "experimental_messageMetadata",
  [targets.providerIcon]: "experimental_providerIcon",
  [targets.sidebarNavigation]: "experimental_sidebarNavigation",
  [targets.sourceCodeRenderer]: "experimental_sourceCodeRenderer",
  [targets.terminalRenderer]: "experimental_terminalRenderer",
  [targets.threadContextCardRow]: "experimental_threadContextCardRow",
  [targets.threadContextCardSection]: "experimental_threadContextCardSection",
  [targets.threadContextSegment]: "experimental_threadContextSegment",
  [targets.threadHeaderRow]: "experimental_threadHeaderRow",
  [targets.threadHeaderTitle]: "experimental_threadHeaderTitle",
  [targets.threadList]: "experimental_threadList",
  [targets.threadRail]: "experimental_threadRail",
  [targets.threadRailOutline]: "experimental_threadRailOutline",
  [targets.timelineRenderer]: "experimental_timelineRenderer",

  [targets.messageDirective]: "messageDirective",
  [targets.codeFenceRenderer]: "experimental_codeFenceRenderer",
  [targets.navigation]: "navPanel",
  [targets.settingsSection]: "settingsSection",
  [targets.homepageSection]: "homepageSection",
  [targets.tab]: "experimental_tab",
  [targets.appOverlay]: "experimental_appOverlay",
  "@bb/setupGuideSection": "internal_DO_NOT_USE_setupGuideSection",
  [targets.threadInfoRow]: "experimental_threadInfoRow",
  [targets.threadInfoSection]: "experimental_threadInfoSection",
  [targets.threadContextItem]: "experimental_threadContextItem",
  [targets.threadRowMetadata]: "experimental_threadRowMetadata",
} as const satisfies Record<string, keyof PluginAppBuilder["slots"]>;

const renamedProps: Partial<Record<keyof typeof builtins, string>> = {
  [targets.sidebarNavigation]: "Original",
  [targets.browserToolbarAction]: "page",
  [targets.threadList]: "scrollElement",
  [targets.diffRenderer]: "fullFileContents",
};

function coreRegistration(target: keyof typeof builtins, registration: object) {
  const prop = renamedProps[target];
  if (prop) {
    const Component = requireComponent<ComponentType<object>>(
      "slots.register",
      Reflect.get(registration, "component"),
    );
    return {
      ...registration,
      component: function SlotView(props: Record<string, unknown>) {
        const { ["experimental_" + prop]: value, ...rest } = props;
        return createElement(Component, { ...rest, [prop]: value });
      },
    };
  }
  const renamed: Record<string, string> =
    target === targets.navigation
      ? {
          sidebar: "experimental_sidebar",
          usePageTitle: "experimental_usePageTitle",
          useBadge: "experimental_useBadge",
          headerTitle: "experimental_headerTitle",
          hideFromNavigation: "experimental_hideFromNavigation",
        }
      : target === targets.tab
        ? { target: "experimental_target" }
        : target === targets.settingsSection
          ? { page: "experimental_page" }
          : {};
  return Object.fromEntries(
    Object.entries(registration).map(([key, value]) => [
      Object.hasOwn(renamed, key) ? renamed[key] : key,
      value,
    ]),
  );
}

export function collectAppSlots(
  collected: CollectedAppSlot[],
  createOutlet: CreateAppOutlet,
  {
    slots: core,
    commands,
    composer,
    experimental_sidebarFooter: footer,
    experimental_icons: icons,
  }: Pick<
    PluginAppBuilder,
    | "slots"
    | "commands"
    | "composer"
    | "experimental_sidebarFooter"
    | "experimental_icons"
  >,
  pluginId?: string,
): CollectingAppSlots {
  const outlets = new Set<string>();
  const contributions = new Set<string>();
  return {
    declare(name, options) {
      const kind = "slots.declare";
      if (typeof name !== "string") {
        if (!pluginId || !name.key.startsWith(pluginId + ":"))
          throw new Error("Expected an owned slot: " + name.key);
        name = name.key.slice(pluginId.length + 1);
      }
      const id = requireSlotId(kind, name);
      requireUniqueId(kind, outlets, id);
      const mode = options === undefined ? "list" : options.mode;
      if (mode !== "single" && mode !== "list")
        throw new Error("slots.declare: invalid mode");
      const declaration: AppSlotDeclaration = {
        kind: "outlet",
        id,
        mode,
        token: Symbol(id),
        ...(options?.owner !== undefined &&
          options.owner !== pluginId && { owner: options.owner }),
        ...(options?.replaceable && { replaceable: options.replaceable }),
      };
      collected.push(declaration);
      return createOutlet(declaration);
    },
    register,
  };
  function register(
    target: typeof targets.sidebarFooter,
    registration: ExperimentalSidebarFooterDisclosureRegistration,
  ): targets.SidebarFooterController;
  function register(
    target: string | targets.Slot<object> | targets.Interaction,
    registration: object,
  ): void;
  function register(
    target: string | targets.Slot<object> | targets.Interaction,
    registration: {
      id?: string;
      order?: number;
      title?: unknown;
      description?: unknown;
      data?: unknown;
      component?: unknown;
      invalid?: unknown;
    },
  ) {
    const kind = "slots.register";
    if (target === targets.icon) {
      icons.register(registration as Parameters<typeof icons.register>[0]);
      return;
    }
    if (target === targets.newThreadPanelAction) {
      registerPanelAction(
        core,
        registration as targets.NewThreadPanelActionRegistration,
      );
      return;
    }
    if (target === targets.messageAction) {
      registerMessageAction(
        core,
        registration as targets.MessageActionRegistration<unknown>,
      );
      return;
    }
    if (target === targets.sidebarFooter) {
      const item = registration as
        | targets.SidebarFooterAction
        | ExperimentalSidebarFooterDisclosureRegistration;
      if (item.kind === "disclosure") return footer.register(item);
      const { onActivate } = item;
      requireFunction(kind, "onActivate", onActivate);
      return footer.register({
        ...item,
        onActivate: ({ panel, openPluginDetails }) =>
          onActivate({ panel, openPluginDetails }),
      });
    }
    if (target === targets.composerCustomization) {
      composer.customize(
        composerCustomization(registration as targets.ComposerCustomization),
      );
      return;
    }
    if (target === targets.composerCommand) {
      composer.experimental_registerCommand(
        composerCommand(registration as targets.ComposerCommandRegistration),
      );
      return;
    }
    if (target === targets.tab) {
      const { run, ...fields } = registration as { run?: unknown };
      const tab = coreRegistration(targets.tab, fields);
      if (run !== undefined) requireFunction(kind, "run", run);
      Reflect.apply(core.experimental_tab, core, [
        typeof run !== "function"
          ? tab
          : {
              ...tab,
              run: ({
                sdk: _sdk,
                navigate: _navigate,
                threadRequests: _threadRequests,
                composer: _composer,
                ...input
              }: ExperimentalPluginActionContext) => run(input),
            },
      ]);
      return;
    }
    if (target === targets.command) {
      const { id, title, defaultShortcut, run, isAvailable, keyScope } =
        registration as targets.CommandRegistration;
      requireFunction(kind, "run", run);
      if (isAvailable !== undefined)
        requireFunction(kind, "isAvailable", isAvailable);
      commands.register({
        id,
        title,
        ...(defaultShortcut === undefined ? {} : { defaultShortcut }),
        ...(keyScope === undefined ? {} : { experimental_keyScope: keyScope }),
        ...(isAvailable === undefined
          ? {}
          : {
              isAvailable: ({ panel, projectId, threadId }) =>
                isAvailable({ panel, projectId, threadId }),
            }),
        run: ({ panel, projectId, threadId }) =>
          run({ panel, projectId, threadId }),
      });
      return;
    }
    if (target === targets.threadAction) {
      const {
        id,
        title,
        group,
        order,
        icon,
        placement,
        useData,
        item,
        bulkItem,
      } = registration as targets.ThreadActionRegistration<unknown>;
      requireFunction(kind, "item", item);
      if (useData !== undefined) requireFunction(kind, "useData", useData);
      if (bulkItem !== undefined) requireFunction(kind, "bulkItem", bulkItem);
      core.experimental_threadAction({
        id,
        title,
        group,
        icon,
        ...(order === undefined ? {} : { order }),
        ...(placement === undefined ? {} : { placement }),
        ...(useData === undefined
          ? {}
          : {
              useData: ({ threadIds, experimental_threads: threads }) =>
                useData({ threadIds, threads }),
            }),
        item: ({ thread, data, panel }) => item({ thread, data, panel }),
        ...(bulkItem === undefined
          ? {}
          : {
              experimental_bulkItem: ({ threads, data, panel }) =>
                bulkItem({ threads, data, panel }),
            }),
      });
      return;
    }
    if (target === targets.fileOpener) {
      const { filenames, component, ...fields } =
        registration as targets.FileOpenerRegistration;
      const Opener = requireComponent<ComponentType<targets.FileOpenerProps>>(
        kind,
        component,
      );
      core.fileOpener({
        ...fields,
        experimental_filenames: filenames,
        component: function FileOpener({
          source,
          experimental_lineRange,
          ...props
        }) {
          const plain = useMemo(() => {
            const { experimental_hostId, ...rest } = source;
            return experimental_hostId === undefined
              ? rest
              : { ...rest, hostId: experimental_hostId };
          }, [source]);
          return createElement(Opener, {
            ...props,
            source: plain,
            lineRange: experimental_lineRange,
          });
        },
      });
      return;
    }
    if (typeof target === "string" && Object.hasOwn(builtins, target)) {
      const key = target as keyof typeof builtins;
      if (!registration || typeof registration !== "object")
        throw new Error(kind + ": expected a registration");
      Reflect.apply(core[builtins[key]], core, [
        coreRegistration(key, registration),
      ]);
      return;
    }
    if (
      typeof target === "object" &&
      target &&
      "input" in target &&
      "output" in target
    ) {
      core.pendingInteraction({
        id: target.id,
        component: interactionRenderer(
          target,
          requireComponent(kind, registration?.component),
          registration.invalid === undefined
            ? undefined
            : requireComponent(kind, registration.invalid),
        ),
      });
      return;
    }
    if (typeof target === "object" && target) target = target.key;
    if (
      typeof target !== "string" ||
      !/^[a-z0-9][a-z0-9-]*:[a-zA-Z0-9_-]+$/.test(target)
    )
      throw new Error("slots.register: expected plugin-id:slot-id");
    const id = requireSlotId(kind, registration?.id);
    requireUniqueId(kind, contributions, target + ":" + id);
    const order = registration.order === undefined ? 0 : registration.order;
    if (!Number.isFinite(order))
      throw new Error("slots.register: expected finite order");
    collected.push({
      kind: "contribution",
      target,
      id,
      order,
      ...(typeof registration.title === "string" && {
        title: registration.title,
      }),
      ...(typeof registration.description === "string" && {
        description: registration.description,
      }),
      ...(registration.data !== undefined && { data: registration.data }),
      component: requireComponent(kind, registration.component),
    });
  }
}
