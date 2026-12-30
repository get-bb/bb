import {
  collectAppSlots,
  type CollectedAppSlot,
  type CreateAppOutlet,
} from "./app-slots.js";
import type { ClientBinding } from "../client.js";
import { applyGraphApp, parseGraphAppEntry } from "./graph-app.js";
import type { AgentMessageProps, ImportedMessageProps } from "./graph-types.js";
import type { GraphService } from "./graph-contract.js";
import type { AppRealtime } from "./legacy-realtime.js";
import type { Transport } from "../service.js";
import type { ComponentType, ReactNode } from "react";
import { z } from "zod";
import type {
  ExperimentalTabRegistration,
  ComposerCustomization,
  ExperimentalAppOverlayRegistration,
  InternalDoNotUseSetupGuideSectionRegistration,
  ExperimentalCodeFenceRendererRegistration,
  ExperimentalSidebarFooter,
  ExperimentalSidebarFooterActionRegistration,
  ExperimentalSidebarFooterDisclosureController,
  ExperimentalSidebarFooterDisclosureRegistration,
  ExperimentalSidebarFooterItemRegistration,
  PluginAppDefinition,
  PluginAppBuilder,
  PluginContentScriptRegistration,
  PluginDiffRendererRegistration,
  ExperimentalComposerRegistration,
  PluginEnvironmentProviderInputsRegistration,
  PluginMachineProviderInputsRegistration,
  PluginFileOpenerRegistration,
  PluginHomepageSectionRegistration,
  PluginCommandRegistration,
  ExperimentalComposerCommandRegistration,
  PluginComposerScope,
  PluginMessageActionRegistration,
  ExperimentalMessageActionPlacement,
  ExperimentalThreadChatMessageAction,
  ExperimentalMessageActionSurface,
  ExperimentalMessageMetadataRegistration,
  PluginMessageDirectiveRegistration,
  PluginNavPanelRegistration,
  PluginNewThreadPanelActionRegistration,
  PluginPendingInteractionRegistration,
  PluginProviderIconRegistration,
  ExperimentalIconRegistration,
  PluginSettingsSectionRegistration,
  PluginSidebarFooterActionRegistration,
  PluginSourceCodeRendererRegistration,
  ExperimentalTerminalRendererRegistration,
  ExperimentalThreadContextCardProps,
  ExperimentalThreadContextItemBanner,
  ExperimentalThreadContextItemCard,
  ExperimentalThreadContextSegmentRegistration,
  ExperimentalThreadInfoRowRegistration,
  ExperimentalThreadRowMetadataRegistration,
  ExperimentalThreadInfoSectionRegistration,
  ExperimentalThreadHeaderRowRegistration,
  ExperimentalThreadHeaderTitleRegistration,
  ExperimentalThreadRailRegistration,
  ExperimentalThreadRailOutlineRegistration,
  ExperimentalThreadContextCardRowRegistration,
  ExperimentalThreadContextCardSectionRegistration,
  PluginThreadActionRegistration,
  ExperimentalPluginBrowserToolbarActionRegistration,
  ExperimentalSidebarHeaderProps,
  ExperimentalSidebarNavigationPlacement,
  ExperimentalSidebarNavigationRegistration,
  PluginThreadListRegistration,
  PluginTimelineRendererRegistration,
} from "@get-bb/plugin-sdk";
import {
  collectComposerCustomization,
  PLUGIN_SLOT_ID_PATTERN,
  requireComponent,
  requireEnvironmentProviderId,
  requireMessageDirectiveId,
  requireNonEmptyString,
  requireOptionalString,
  requireProviderId,
  requireSlotId,
  requireTimelineRendererKind,
  requireUniqueId,
} from "./composer-customization-validation.js";
import {
  type CollectedExperimentalSidebarFooterItem,
  type CollectedManagedSidebarFooterItem,
  type CollectedSidebarFooterItem,
  adaptSidebarFooterAction,
  SidebarFooterItemRuntime,
  sidebarFooterItemsByRegistrationSet,
} from "./sidebar-footer-runtime.js";
const CODE_FENCE_LANGUAGE_PATTERN = /^[a-z0-9][a-z0-9+#._-]*$/;

const SIDEBAR_FOOTER_ACTION_KEYS: ReadonlySet<string> = new Set([
  "id",
  "label",
  "icon",
  "kind",
  "onActivate",
]);

const SIDEBAR_FOOTER_DISCLOSURE_KEYS: ReadonlySet<string> = new Set([
  "id",
  "label",
  "icon",
  "kind",
  "component",
]);

class SidebarFooterCollector implements ExperimentalSidebarFooter {
  constructor(
    private readonly collected: CollectedExperimentalSidebarFooterItem[],
    private readonly allCollected: CollectedSidebarFooterItem[],
    private readonly seenIds: Set<string>,
  ) {}

  register(registration: ExperimentalSidebarFooterActionRegistration): void;
  register(
    registration: ExperimentalSidebarFooterDisclosureRegistration,
  ): ExperimentalSidebarFooterDisclosureController;
  register(
    registration: ExperimentalSidebarFooterItemRegistration,
  ): void | ExperimentalSidebarFooterDisclosureController {
    const kind = "experimental_sidebarFooter.register";
    const id = requireSlotId(kind, registration?.id);
    requireUniqueId(kind, this.seenIds, id);
    const label = requireNonEmptyString(kind, "label", registration.label);
    const icon = requireNonEmptyString(kind, "icon", registration.icon);
    const runtime = new SidebarFooterItemRuntime();

    if (registration.kind === "action") {
      this.rejectUnknownKeys(kind, registration, SIDEBAR_FOOTER_ACTION_KEYS);
      if (typeof registration.onActivate !== "function") {
        throw new Error(`${kind}: "onActivate" must be a function`);
      }
      const item: CollectedManagedSidebarFooterItem = {
        id,
        label,
        icon,
        kind: "action",
        onActivate: registration.onActivate,
        source: "experimental_sidebarFooter",
        runtime,
      };
      this.collected.push(item);
      this.allCollected.push(item);
      return;
    }

    if (registration.kind === "disclosure") {
      this.rejectUnknownKeys(
        kind,
        registration,
        SIDEBAR_FOOTER_DISCLOSURE_KEYS,
      );
      const item: CollectedManagedSidebarFooterItem = {
        id,
        label,
        icon,
        kind: "disclosure",
        component: requireComponent(kind, registration.component),
        source: "experimental_sidebarFooter",
        runtime,
      };
      this.collected.push(item);
      this.allCollected.push(item);
      return runtime.createDisclosureController();
    }

    throw new Error(`${kind}: "kind" must be "action" or "disclosure"`);
  }

  private rejectUnknownKeys(
    kind: string,
    registration: ExperimentalSidebarFooterItemRegistration,
    allowed: ReadonlySet<string>,
  ): void {
    for (const key of Object.keys(registration)) {
      if (!allowed.has(key)) throw new Error(`${kind}: unknown field "${key}"`);
    }
  }
}

export interface LegacyThreadPanelActionRegistration {
  id: string;
  title: string;
  icon?: string;
  component: ComponentType<
    import("@get-bb/plugin-sdk").ExperimentalThreadActionTabProps
  >;
  layout?: "padded" | "flush";
  run?(
    context: import("@get-bb/plugin-sdk").ExperimentalThreadTabActionContext,
  ): void | Promise<void>;
}

export interface LegacyThreadHeaderActionProps {
  threadId: string;
  projectId: string;
  isCompactViewport: boolean;
}

export interface LegacyThreadHeaderActionRegistration {
  id: string;
  title: string;
  component: ComponentType<LegacyThreadHeaderActionProps>;
}

export type LegacyNavPanelRegistration = PluginNavPanelRegistration & {
  fixedTabs?: readonly PluginNavPanelFixedTabRegistration[];
};

type PluginNavPanelFixedTabRegistration = {
  id: string;
  panelId: string;
  title: string;
  icon: string;
  component: ComponentType<import("@get-bb/plugin-sdk").PluginNavPanelProps>;
  layout?: "padded" | "flush";
  experimental_target?: import("@get-bb/plugin-sdk").ExperimentalFixedTabTargetContract<
    import("@get-bb/plugin-sdk").JsonValue
  >;
};

const NAV_PANEL_REGISTRATION_KEYS = {
  id: true,
  title: true,
  icon: true,
  path: true,
  component: true,
  fixedTabs: true,
  experimental_useBadge: true,
  experimental_usePageTitle: true,
  experimental_sidebar: true,
  headerContent: true,
  experimental_headerTitle: true,
  experimental_hideFromNavigation: true,
} satisfies Record<keyof PluginNavPanelRegistration | "fixedTabs", true>;

const RENAMED_NAV_PANEL_KEYS: ReadonlyMap<string, string> = new Map([
  ["experimental_fixedTabs", 'was renamed to "fixedTabs" in SDK 0.4.16'],
]);

const RETIRED_NAV_PANEL_KEYS: ReadonlyMap<string, string> = new Map([
  [
    "experimental_sidebarAccessory",
    'is ignored: it was replaced by "experimental_useBadge", a hook returning a badge value, in SDK 0.6.53',
  ],
]);

function checkStaleNavPanelKeys(
  kind: string,
  registration: object,
  onWarning: (message: string) => void,
): void {
  for (const key of Object.keys(registration)) {
    if (Object.hasOwn(NAV_PANEL_REGISTRATION_KEYS, key)) continue;
    const renamed = RENAMED_NAV_PANEL_KEYS.get(key);
    if (renamed !== undefined) {
      throw new Error(`${kind}: "${key}" ${renamed}`);
    }
    const retired = RETIRED_NAV_PANEL_KEYS.get(key);
    if (retired !== undefined) {
      onWarning(`${kind}: "${key}" ${retired}`);
      continue;
    }
    if (key.startsWith("experimental_")) {
      throw new Error(`${kind}: unknown field "${key}"`);
    }
  }
}

function readLegacyCardSectionTitle(
  kind: string,
  registration: ExperimentalThreadContextCardSectionRegistration,
  onWarning: (message: string) => void,
): string | null {
  const title = "title" in registration ? registration.title : undefined;
  if (typeof title !== "string" || title === "") return null;
  onWarning(
    `${kind}: "title" is retired; render experimental_InfoSection from the component instead.`,
  );
  return title;
}

export interface CollectedThreadContextCardSectionRegistration extends ExperimentalThreadContextCardSectionRegistration {
  legacyTitle: string | null;
}

export interface CollectedFileOpenerRegistration extends Omit<
  PluginFileOpenerRegistration,
  "experimental_filenames"
> {
  /** Lowercased `experimental_filenames`; empty when the plugin names none. */
  filenames: readonly string[];
}

export type CollectedPluginProviderIconRegistration = Omit<
  PluginProviderIconRegistration,
  "providerKind"
> & {
  providerKind: PluginProviderIconRegistration["providerKind"] | "all";
  activity?: "compact";
  message?: ComponentType<AgentMessageProps>;
  importedContent?: ComponentType<ImportedMessageProps>;
  timelineFooter?: ComponentType<{ threadId: string }>;
};

const BARE_KEY_SHORTCUT_MESSAGE =
  'Use Command, Control, or Alt with a key, or a function key; bare keys need experimental_keyScope: "pluginPage"';

function createCommandShortcutSchema() {
  return z
    .object({
      key: z
        .string()
        .min(1)
        .max(32)
        .refine(
          (key) =>
            ![
              "Alt",
              "Control",
              "Meta",
              "OS",
              "Shift",
              "Dead",
              "Unidentified",
            ].includes(key),
        ),
      mod: z.boolean().default(false),
      meta: z.boolean().default(false),
      control: z.boolean().default(false),
      alt: z.boolean().default(false),
      shift: z.boolean().default(false),
    })
    .strict();
}

function isBareKeyShortcut(
  shortcut: z.infer<ReturnType<typeof createCommandShortcutSchema>>,
): boolean {
  return !(
    shortcut.mod ||
    shortcut.meta ||
    shortcut.control ||
    shortcut.alt ||
    /^F(?:[1-9]|1[0-9]|2[0-4])$/u.test(shortcut.key)
  );
}

type CollectedCommandShortcut = z.infer<
  ReturnType<typeof createCommandShortcutSchema>
> | null;

const COMPOSER_COMMAND_SCOPES: ReadonlySet<unknown> = new Set<
  PluginComposerScope["kind"]
>(["thread", "queued-message", "new-thread", "threads"]);

export type CollectedPluginCommandRegistration =
  | (Omit<PluginCommandRegistration, "defaultShortcut"> & {
      target: "app";
      defaultShortcut: CollectedCommandShortcut;
    })
  | (Omit<ExperimentalComposerCommandRegistration, "defaultShortcut"> & {
      target: "composer";
      defaultShortcut: CollectedCommandShortcut;
    });

export type CollectedPluginMessageActionRegistration = Omit<
  PluginMessageActionRegistration<unknown>,
  "experimental_surfaces" | "experimental_placement"
> & {
  experimental_surfaces: readonly ExperimentalMessageActionSurface[];
  experimental_placement: ExperimentalMessageActionPlacement;
};

function collectMessageActionPlacement(
  kind: string,
  value: unknown,
): ExperimentalMessageActionPlacement {
  if (value === undefined) return "inline";
  if (value !== "inline" && value !== "menu") {
    throw new Error(
      `${kind}: "experimental_placement" must be "inline" or "menu" when set, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function collectMessageActionOrder(
  kind: string,
  value: unknown,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(
      `${kind}: "experimental_order" must be a finite number when set, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function optionalFunction<T>(kind: string, field: string, value: T): T {
  if (value !== undefined && typeof value !== "function") {
    throw new Error(`${kind}: "${field}" must be a function when set`);
  }
  return value;
}

/**
 * Validates one `slots.messageAction` registration and fills its defaults.
 * It is either the item form (`experimental_item` and/or
 * `experimental_selectionItem`) or the run-only form (`run`).
 */
export function collectMessageActionRegistration(
  kind: string,
  registration: PluginMessageActionRegistration<unknown>,
): CollectedPluginMessageActionRegistration {
  const id = requireSlotId(kind, registration?.id);
  const item = optionalFunction(
    kind,
    "experimental_item",
    registration.experimental_item,
  );
  const selectionItem = optionalFunction(
    kind,
    "experimental_selectionItem",
    registration.experimental_selectionItem,
  );
  const useData = optionalFunction(
    kind,
    "experimental_useData",
    registration.experimental_useData,
  );
  const run = optionalFunction(kind, "run", registration.run);
  const hasItem = item !== undefined || selectionItem !== undefined;
  if (hasItem === (run !== undefined)) {
    throw new Error(
      `${kind}: needs "experimental_item" and/or "experimental_selectionItem", or "run" alone`,
    );
  }
  if (useData !== undefined && !hasItem) {
    throw new Error(
      `${kind}: "experimental_useData" needs "experimental_item" or "experimental_selectionItem"`,
    );
  }
  if (registration.experimental_placement !== undefined && item === undefined) {
    throw new Error(
      `${kind}: "experimental_placement" places "experimental_item"; set it only with one`,
    );
  }
  const order = collectMessageActionOrder(
    kind,
    registration.experimental_order,
  );
  const group =
    registration.experimental_group === undefined
      ? undefined
      : requireNonEmptyString(
          kind,
          "experimental_group",
          registration.experimental_group,
        );
  return {
    id,
    title: requireNonEmptyString(kind, "title", registration.title),
    ...(registration.icon !== undefined
      ? { icon: requireNonEmptyString(kind, "icon", registration.icon) }
      : {}),
    experimental_surfaces: collectMessageActionSurfaces(
      kind,
      registration.experimental_surfaces,
    ),
    experimental_placement: collectMessageActionPlacement(
      kind,
      registration.experimental_placement,
    ),
    ...(group === undefined ? {} : { experimental_group: group }),
    ...(order === undefined ? {} : { experimental_order: order }),
    ...(useData === undefined ? {} : { experimental_useData: useData }),
    ...(item === undefined ? {} : { experimental_item: item }),
    ...(selectionItem === undefined
      ? {}
      : { experimental_selectionItem: selectionItem }),
    ...(run === undefined ? {} : { run }),
  };
}

/**
 * Validates one `ThreadChat` `experimental_messageActions` entry: the item
 * form without `experimental_surfaces` or `experimental_useData`.
 */
export function collectThreadChatMessageAction(
  kind: string,
  action: ExperimentalThreadChatMessageAction,
): CollectedPluginMessageActionRegistration {
  const fields: Record<string, unknown> = { ...action };
  for (const field of [
    "experimental_surfaces",
    "experimental_useData",
    "run",
  ]) {
    if (fields[field] !== undefined) {
      throw new Error(
        `${kind}: "${field}" is not supported on a ThreadChat message action`,
      );
    }
  }
  return collectMessageActionRegistration(kind, action);
}

const MESSAGE_ACTION_SURFACES: readonly ExperimentalMessageActionSurface[] = [
  "thread-view",
  "embedded-chat",
];

function isMessageActionSurface(
  value: unknown,
): value is ExperimentalMessageActionSurface {
  return value === "thread-view" || value === "embedded-chat";
}

function collectMessageActionSurfaces(
  kind: string,
  value: unknown,
): readonly ExperimentalMessageActionSurface[] {
  if (value === undefined) return MESSAGE_ACTION_SURFACES;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every(isMessageActionSurface)
  ) {
    throw new Error(
      `${kind}: "experimental_surfaces" must be a non-empty array of "thread-view" or "embedded-chat", got ${JSON.stringify(value)}`,
    );
  }
  return MESSAGE_ACTION_SURFACES.filter((surface) => value.includes(surface));
}

export interface CollectedThreadContextItemBanner extends ExperimentalThreadContextItemBanner {
  title: string;
}

export type CollectedThreadContextItemCard =
  | {
      kind: "row";
      component: ComponentType<ExperimentalThreadContextCardProps>;
    }
  | {
      kind: "section";
      component: ComponentType<ExperimentalThreadContextCardProps>;
      legacyTitle: string | null;
    };

export interface CollectedThreadContextItemRegistration {
  id: string;
  group: string;
  order?: number;
  banner: CollectedThreadContextItemBanner | null;
  card: CollectedThreadContextItemCard | null;
}

function collectThreadContextItemBanner(
  kind: string,
  title: string,
  banner: ExperimentalThreadContextItemBanner | undefined,
): CollectedThreadContextItemBanner | null {
  if (banner === undefined) return null;
  if (typeof banner !== "object" || banner === null) {
    throw new Error(`${kind}: "banner" must be an object`);
  }
  const optionalComponent = (field: "action" | "details") => {
    const value = banner[field];
    if (value === undefined) return {};
    if (typeof value !== "function") {
      throw new Error(
        `${kind}: "banner.${field}" must be a React component function`,
      );
    }
    return { [field]: value };
  };
  if (typeof banner.summary !== "function") {
    throw new Error(
      `${kind}: "banner.summary" must be a React component function`,
    );
  }
  if (
    banner.useVisible !== undefined &&
    typeof banner.useVisible !== "function"
  ) {
    throw new Error(`${kind}: "banner.useVisible" must be a function`);
  }
  return {
    title,
    summary: banner.summary,
    ...optionalComponent("action"),
    ...optionalComponent("details"),
    ...(banner.useVisible !== undefined
      ? { useVisible: banner.useVisible }
      : {}),
  };
}

function collectThreadContextItemCard(
  kind: string,
  card: ExperimentalThreadContextItemCard | undefined,
): CollectedThreadContextItemCard | null {
  if (card === undefined) return null;
  if (typeof card !== "object" || card === null) {
    throw new Error(`${kind}: "card" must be an object`);
  }
  if ("row" in card === "section" in card) {
    throw new Error(
      `${kind}: "card" must have exactly one of "row" or "section"`,
    );
  }
  return "row" in card
    ? { kind: "row", component: requireComponent(kind, card.row) }
    : {
        kind: "section",
        component: requireComponent(kind, card.section),
        legacyTitle: null,
      };
}

export interface CollectedPluginAppRegistrations {
  appSlots: CollectedAppSlot[];
  homepageSections: PluginHomepageSectionRegistration[];
  settingsSections: PluginSettingsSectionRegistration[];
  appOverlays: ExperimentalAppOverlayRegistration[];
  setupGuideSections: InternalDoNotUseSetupGuideSectionRegistration[];
  navPanels: LegacyNavPanelRegistration[];
  tabs: ExperimentalTabRegistration[];
  threadPanelActions: LegacyThreadPanelActionRegistration[];
  newThreadPanelActions: PluginNewThreadPanelActionRegistration[];
  composerCustomizations: ComposerCustomization[];
  pendingInteractions: PluginPendingInteractionRegistration[];
  sidebarFooterActions: PluginSidebarFooterActionRegistration[];
  experimentalSidebarFooterItems: CollectedExperimentalSidebarFooterItem[];
  threadLists: PluginThreadListRegistration[];
  experimentalSidebarNavigations: CollectedSidebarNavigationRegistration[];
  threadHeaderActions: LegacyThreadHeaderActionRegistration[];
  threadContextItems: CollectedThreadContextItemRegistration[];
  threadContextSegments: ExperimentalThreadContextSegmentRegistration[];
  threadInfoRows: ExperimentalThreadInfoRowRegistration[];
  threadRowMetadata: ExperimentalThreadRowMetadataRegistration<unknown>[];
  threadInfoSections: ExperimentalThreadInfoSectionRegistration[];
  threadHeaderRows: ExperimentalThreadHeaderRowRegistration[];
  threadHeaderTitles: ExperimentalThreadHeaderTitleRegistration[];
  threadRails: ExperimentalThreadRailRegistration[];
  threadRailOutlines: ExperimentalThreadRailOutlineRegistration[];
  threadContextCardRows: ExperimentalThreadContextCardRowRegistration[];
  threadContextCardSections: CollectedThreadContextCardSectionRegistration[];
  threadActions: PluginThreadActionRegistration<unknown>[];
  browserToolbarActions: ExperimentalPluginBrowserToolbarActionRegistration[];
  fileOpeners: CollectedFileOpenerRegistration[];
  sourceCodeRenderers: PluginSourceCodeRendererRegistration[];
  terminalRenderers: ExperimentalTerminalRendererRegistration[];
  diffRenderers: PluginDiffRendererRegistration[];
  composers: ExperimentalComposerRegistration[];
  messageDirectives: PluginMessageDirectiveRegistration[];
  codeFenceRenderers: ExperimentalCodeFenceRendererRegistration[];
  messageActions: CollectedPluginMessageActionRegistration[];
  messageMetadata: ExperimentalMessageMetadataRegistration[];
  commandPaletteActions: CollectedPluginCommandRegistration[];
  providerIcons: CollectedPluginProviderIconRegistration[];
  icons: ExperimentalIconRegistration[];
  timelineRenderers: PluginTimelineRendererRegistration[];
  environmentProviderInputs: PluginEnvironmentProviderInputsRegistration[];
  machineProviderInputs: PluginMachineProviderInputsRegistration[];
  contentScripts: PluginContentScriptRegistration[];
}

export interface CollectedSidebarNavigationRegistration extends ExperimentalSidebarNavigationRegistration {
  placement: ExperimentalSidebarNavigationPlacement;
}

function requireOptionalOrder(
  kind: string,
  order: number | undefined,
): { order?: number } {
  if (order === undefined) return {};
  if (!Number.isFinite(order)) {
    throw new Error(`${kind}: "order" must be a finite number`);
  }
  return { order };
}

function collectTitledComponent<C>(
  kind: string,
  seen: Set<string>,
  registration: {
    id: string;
    title: string;
    description?: string;
    component: C;
  },
): { id: string; title: string; description?: string; component: C } {
  const id = requireSlotId(kind, registration?.id);
  requireUniqueId(kind, seen, id);
  const description = requireOptionalString(
    kind,
    "description",
    registration.description,
  );
  return {
    id,
    title: requireNonEmptyString(kind, "title", registration.title),
    ...(description !== undefined ? { description } : {}),
    component: requireComponent<C>(kind, registration.component),
  };
}

function collectPanelAction<C, Run>(
  kind: string,
  seen: Set<string>,
  registration: {
    id: string;
    title: string;
    icon?: string;
    component: C;
    layout?: "padded" | "flush";
    run?: Run;
  },
): {
  id: string;
  title: string;
  icon?: string;
  component: C;
  layout?: "padded" | "flush";
  run?: Run;
} {
  const id = requireSlotId(kind, registration?.id);
  requireUniqueId(kind, seen, id);
  if (
    registration.run !== undefined &&
    typeof registration.run !== "function"
  ) {
    throw new Error(`${kind}: "run" must be a function when set`);
  }
  if (
    registration.layout !== undefined &&
    registration.layout !== "padded" &&
    registration.layout !== "flush"
  ) {
    throw new Error(`${kind}: "layout" must be "padded" or "flush"`);
  }
  return {
    id,
    title: requireNonEmptyString(kind, "title", registration.title),
    ...(registration.icon !== undefined
      ? { icon: requireNonEmptyString(kind, "icon", registration.icon) }
      : {}),
    component: requireComponent<C>(kind, registration.component),
    ...(registration.layout !== undefined
      ? { layout: registration.layout }
      : {}),
    ...(registration.run !== undefined ? { run: registration.run } : {}),
  };
}

export function collectPluginAppRegistrations(
  definition: PluginAppDefinition,
  onWarning: (message: string) => void = (message) => console.warn(message),
  createOutlet: CreateAppOutlet = () =>
    Object.assign(
      ({ children }: { children?: ReactNode }) => children ?? null,
      { useEntries: () => [] },
    ),
  transport?: Transport,
  client?: ClientBinding,
  scope?: {
    pluginId: string;
    capture(context: object): void;
    realtime?(pluginId: string): AppRealtime;
    available?(service: GraphService): boolean;
    serves?(service: GraphService): boolean;
    published?: boolean;
    added?: (slot: string, entry: object) => void;
    faked?: (service: string) => object | undefined;
    share?: (service: GraphService, name: string, value: unknown) => unknown;
  },
): CollectedPluginAppRegistrations {
  const commandShortcutSchema = createCommandShortcutSchema();
  const sidebarFooterItems: CollectedSidebarFooterItem[] = [];
  const collected: CollectedPluginAppRegistrations = {
    appSlots: [],
    homepageSections: [],
    settingsSections: [],
    appOverlays: [],
    setupGuideSections: [],
    navPanels: [],
    tabs: [],
    get threadPanelActions() {
      return this.tabs.filter(
        (
          tab,
        ): tab is Extract<
          ExperimentalTabRegistration,
          { context: { kind: "thread" }; availability: "action" }
        > => tab.context.kind === "thread" && tab.availability === "action",
      );
    },
    newThreadPanelActions: [],
    composerCustomizations: [],
    pendingInteractions: [],
    sidebarFooterActions: [],
    experimentalSidebarFooterItems: [],
    threadLists: [],
    experimentalSidebarNavigations: [],
    threadHeaderActions: [],
    threadContextItems: [],
    threadContextSegments: [],
    threadInfoRows: [],
    threadRowMetadata: [],
    threadInfoSections: [],
    threadHeaderRows: [],
    threadHeaderTitles: [],
    threadRails: [],
    threadRailOutlines: [],
    threadContextCardRows: [],
    threadContextCardSections: [],
    threadActions: [],
    browserToolbarActions: [],
    fileOpeners: [],
    sourceCodeRenderers: [],
    terminalRenderers: [],
    diffRenderers: [],
    composers: [],
    messageDirectives: [],
    codeFenceRenderers: [],
    messageActions: [],
    messageMetadata: [],
    commandPaletteActions: [],
    providerIcons: [],
    icons: [],
    timelineRenderers: [],
    environmentProviderInputs: [],
    machineProviderInputs: [],
    contentScripts: [],
  };
  sidebarFooterItemsByRegistrationSet.set(collected, sidebarFooterItems);
  const seenIds = {
    homepageSection: new Set<string>(),
    settingsSection: new Set<string>(),
    appOverlay: new Set<string>(),
    setupGuideSection: new Set<string>(),
    navPanel: new Set<string>(),
    tab: new Set<string>(),
    newThreadPanelAction: new Set<string>(),
    composerCustomization: new Set<string>(),
    composerPopup: new Set<string>(),
    pendingInteraction: new Set<string>(),
    sidebarFooterItem: new Set<string>(),
    threadList: new Set<string>(),
    sidebarNavigation: new Set<string>(),
    sidebarHeader: new Set<string>(),
    threadHeaderAction: new Set<string>(),
    threadContextItem: new Set<string>(),
    threadContextSegment: new Set<string>(),
    threadInfoRow: new Set<string>(),
    threadRowMetadata: new Set<string>(),
    threadInfoSection: new Set<string>(),
    threadHeaderRow: new Set<string>(),
    threadHeaderTitle: new Set<string>(),
    threadRail: new Set<string>(),
    threadRailOutline: new Set<string>(),
    threadContextCardRow: new Set<string>(),
    threadContextCardSection: new Set<string>(),
    threadAction: new Set<string>(),
    browserToolbarAction: new Set<string>(),
    fileOpener: new Set<string>(),
    sourceCodeRenderer: new Set<string>(),
    terminalRenderer: new Set<string>(),
    diffRenderer: new Set<string>(),
    composer: new Set<string>(),
    messageDirective: new Set<string>(),
    codeFenceRenderer: new Set<string>(),
    codeFenceLanguage: new Set<string>(),
    messageAction: new Set<string>(),
    messageMetadata: new Set<string>(),
    command: new Set<string>(),
    providerIcon: new Set<string>(),
    timelineRenderer: new Set<string>(),
    environmentProviderInputs: new Set<string>(),
    machineProviderInputs: new Set<string>(),
    contentScript: new Set<string>(),
  };
  const requireNoThreadContextItem = (kind: string, id: string) => {
    if (seenIds.threadContextItem.has(id)) {
      throw new Error(`${kind}: id "${id}" is already a thread context item`);
    }
  };

  function collectTab(value: unknown, legacy = false): void {
    const registration = value as ExperimentalTabRegistration;
    const kind = "slots.experimental_tab";
    const id = requireSlotId(kind, registration?.id);
    const context = registration.context;
    if (
      context?.kind !== "thread" &&
      context?.kind !== "nav-panel" &&
      context?.kind !== "panel"
    ) {
      throw new Error(`${kind}: context must be thread, nav-panel or panel`);
    }
    if (context.kind === "nav-panel") requireSlotId(kind, context.panelId);
    const availability = registration.availability;
    if (availability !== "fixed" && availability !== "action") {
      throw new Error(`${kind}: availability must be fixed or action`);
    }
    if (context.kind === "panel" && availability !== "action") {
      throw new Error(`${kind}: a panel tab requires action availability`);
    }
    if (
      availability === "action" &&
      (collected.tabs.some(
        (tab) =>
          tab.id === id &&
          tab.availability === "action" &&
          (tab.context.kind === "panel") !== (context.kind === "panel"),
      ) ||
        (context.kind === "panel" &&
          collected.newThreadPanelActions.some((action) => action.id === id)))
    ) {
      throw new Error(sharedPanelTabId(kind, id));
    }
    requireUniqueId(
      kind,
      seenIds.tab,
      `${context.kind}/${context.kind === "nav-panel" ? context.panelId : ""}/${id}`,
    );
    if (
      registration.useVisible !== undefined &&
      typeof registration.useVisible !== "function"
    ) {
      throw new Error(`${kind}: useVisible must be a function`);
    }
    if (
      availability === "fixed" &&
      (registration.run !== undefined || registration.params !== undefined)
    ) {
      throw new Error(`${kind}: run and params require action availability`);
    }
    if (registration.launcher !== undefined) {
      if (availability !== "action") {
        throw new Error(`${kind}: launcher requires action availability`);
      }
      const { command, trailing } = registration.launcher;
      if (command !== undefined) requireSlotId(kind, command);
      if (trailing !== undefined) requireComponent(kind, trailing);
    }
    for (const name of ["usePresentation", "onClose"] as const) {
      const member: unknown = registration[name];
      if (member === undefined) continue;
      if (availability !== "action") {
        throw new Error(`${kind}: ${name} requires action availability`);
      }
      if (typeof member !== "function") {
        throw new Error(`${kind}: ${name} must be a function`);
      }
    }
    const target = registration.experimental_target;
    if (
      target !== undefined &&
      (availability !== "fixed" || typeof target?.validate !== "function")
    ) {
      throw new Error(
        `${kind}: experimental_target requires a fixed tab and a validate function`,
      );
    }
    const validated = {
      ...registration,
      ...collectPanelAction<
        ExperimentalTabRegistration["component"],
        ExperimentalTabRegistration["run"]
      >(kind, new Set(), {
        ...registration,
        icon:
          legacy && registration.icon === "" ? undefined : registration.icon,
      }),
      icon:
        legacy && registration.icon === ""
          ? ""
          : requireNonEmptyString(kind, "icon", registration.icon),
      ...(registration.tooltip === undefined
        ? {}
        : {
            tooltip: requireNonEmptyString(
              kind,
              "tooltip",
              registration.tooltip,
            ),
          }),
      ...(availability === "action" && registration.params !== undefined
        ? { params: z.json().parse(registration.params) }
        : {}),
    };
    collected.tabs.push(validated as ExperimentalTabRegistration);
  }

  function collectCommand(
    kind: string,
    registration:
      | PluginCommandRegistration
      | ExperimentalComposerCommandRegistration,
    keyScope: PluginCommandRegistration["experimental_keyScope"],
  ) {
    const id = requireSlotId(kind, registration?.id);
    requireUniqueId(kind, seenIds.command, id);
    if (typeof registration.run !== "function") {
      throw new Error(`${kind}: "run" must be a function`);
    }
    const defaultShortcut =
      registration.defaultShortcut === undefined
        ? null
        : commandShortcutSchema.parse(registration.defaultShortcut);
    if (
      defaultShortcut !== null &&
      keyScope !== "pluginPage" &&
      isBareKeyShortcut(defaultShortcut)
    ) {
      throw new Error(`${kind}: ${BARE_KEY_SHORTCUT_MESSAGE}`);
    }
    return {
      id,
      defaultShortcut,
      title: requireNonEmptyString(kind, "title", registration.title),
    };
  }

  function registerCommand(registration: PluginCommandRegistration): void {
    const kind = "commands.register";
    const keyScope = registration?.experimental_keyScope;
    if (keyScope !== undefined && keyScope !== "pluginPage") {
      throw new Error(
        `${kind}: "experimental_keyScope" must be "pluginPage" or omitted`,
      );
    }
    const command = collectCommand(kind, registration, keyScope);
    if (
      registration.isAvailable !== undefined &&
      typeof registration.isAvailable !== "function"
    ) {
      throw new Error(`${kind}: "isAvailable" must be a function`);
    }
    collected.commandPaletteActions.push({
      target: "app",
      ...command,
      ...(keyScope !== undefined ? { experimental_keyScope: keyScope } : {}),
      ...(registration.isAvailable !== undefined
        ? { isAvailable: registration.isAvailable }
        : {}),
      run: registration.run,
    });
  }

  function registerComposerCommand(
    registration: ExperimentalComposerCommandRegistration,
  ): void {
    const kind = "composer.experimental_registerCommand";
    const command = collectCommand(kind, registration, undefined);
    const scopes = registration.scopes;
    if (scopes !== undefined) {
      if (!Array.isArray(scopes)) {
        throw new Error(`${kind}: "scopes" must be an array when set`);
      }
      for (const scope of scopes) {
        if (!COMPOSER_COMMAND_SCOPES.has(scope)) {
          throw new Error(
            `${kind}: invalid scope kind ${JSON.stringify(scope)}`,
          );
        }
      }
    }
    if (
      registration.isAvailable !== undefined &&
      typeof registration.isAvailable !== "function"
    ) {
      throw new Error(`${kind}: "isAvailable" must be a function`);
    }
    collected.commandPaletteActions.push({
      target: "composer",
      ...command,
      ...(scopes !== undefined ? { scopes: [...scopes] } : {}),
      ...(registration.isAvailable !== undefined
        ? { isAvailable: registration.isAvailable }
        : {}),
      run: registration.run,
    });
  }

  const legacySidebarHeaders: ComponentType<ExperimentalSidebarHeaderProps>[] =
    [];
  const legacySlotAliases = {
    threadPanelAction(registration: LegacyThreadPanelActionRegistration) {
      try {
        const action = collectPanelAction(
          "slots.threadPanelAction",
          new Set(),
          registration,
        );
        collectTab(
          {
            ...action,
            icon: action.icon ?? "",
            context: { kind: "thread" },
            availability: "action",
          },
          true,
        );
      } catch (error) {
        onWarning(`Legacy threadPanelAction ignored: ${String(error)}`);
      }
    },

    experimental_threadHeaderAction(
      registration: LegacyThreadHeaderActionRegistration,
    ) {
      const kind = "slots.experimental_threadHeaderAction";
      const id = requireSlotId(kind, registration?.id);
      requireUniqueId(kind, seenIds.threadHeaderAction, id);
      collected.threadHeaderActions.push({
        id,
        title: requireNonEmptyString(kind, "title", registration.title),
        component: requireComponent(kind, registration.component),
      });
    },

    experimental_sidebarHeader(registration: LegacySidebarHeaderRegistration) {
      legacySidebarHeaders.push(
        collectTitledComponent(
          "slots.experimental_sidebarHeader",
          seenIds.sidebarHeader,
          registration,
        ).component,
      );
    },
  };

  const builder: PluginAppBuilder = {
    commands: { register: registerCommand },
    slots: {
      ...legacySlotAliases,
      homepageSection(registration) {
        const kind = "slots.homepageSection";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.homepageSection, id);
        collected.homepageSections.push({
          id,
          title: requireNonEmptyString(kind, "title", registration.title),
          component: requireComponent(kind, registration.component),
        });
      },
      settingsSection(registration) {
        const kind = "slots.settingsSection";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.settingsSection, id);
        const title = requireOptionalString(kind, "title", registration.title);
        const description = requireOptionalString(
          kind,
          "description",
          registration.description,
        );
        const page = registration.experimental_page;
        if (page !== undefined && page !== "mobile" && page !== "people") {
          throw new Error(
            `${kind}: experimental_page must be "mobile" or "people"`,
          );
        }
        const access = registration.experimental_access;
        if (access !== undefined && access !== "everyone") {
          throw new Error(`${kind}: experimental_access must be "everyone"`);
        }
        collected.settingsSections.push({
          ...(page !== undefined ? { experimental_page: page } : {}),
          ...(access !== undefined ? { experimental_access: access } : {}),
          id,
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_appOverlay(registration) {
        const kind = "slots.experimental_appOverlay";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.appOverlay, id);
        collected.appOverlays.push({
          id,
          component: requireComponent(kind, registration.component),
        });
      },
      internal_DO_NOT_USE_setupGuideSection(registration) {
        const kind = "slots.internal_DO_NOT_USE_setupGuideSection";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.setupGuideSection, id);
        collected.setupGuideSections.push({
          id,
          component: requireComponent(kind, registration.component),
        });
      },
      navPanel(registration) {
        const kind = "slots.navPanel";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.navPanel, id);
        checkStaleNavPanelKeys(kind, registration, onWarning);
        const panelId = id;
        const path = requireNonEmptyString(kind, "path", registration.path);
        if (!PLUGIN_SLOT_ID_PATTERN.test(path)) {
          throw new Error(
            `${kind}: "path" must match ${String(PLUGIN_SLOT_ID_PATTERN)} (it becomes a URL segment), got ${JSON.stringify(path)}`,
          );
        }
        if (
          registration.headerContent !== undefined &&
          typeof registration.headerContent !== "function"
        ) {
          throw new Error(
            `${kind}: "headerContent" must be a React component function when set`,
          );
        }
        if (
          registration.experimental_useBadge !== undefined &&
          typeof registration.experimental_useBadge !== "function"
        ) {
          throw new Error(
            `${kind}: "experimental_useBadge" must be a React hook function when set`,
          );
        }
        if (
          registration.experimental_sidebar !== undefined &&
          typeof registration.experimental_sidebar !== "function"
        ) {
          throw new Error(
            `${kind}: "experimental_sidebar" must be a React component function when set`,
          );
        }
        if (
          registration.experimental_headerTitle !== undefined &&
          typeof registration.experimental_headerTitle !== "function"
        ) {
          throw new Error(
            `${kind}: "experimental_headerTitle" must be a React component function when set`,
          );
        }
        if (
          registration.experimental_hideFromNavigation !== undefined &&
          typeof registration.experimental_hideFromNavigation !== "boolean"
        ) {
          throw new Error(
            `${kind}: "experimental_hideFromNavigation" must be a boolean when set`,
          );
        }
        if (
          registration.experimental_usePageTitle !== undefined &&
          typeof registration.experimental_usePageTitle !== "function"
        ) {
          throw new Error(
            `${kind}: "experimental_usePageTitle" must be a React hook function when set`,
          );
        }
        const legacy = registration as PluginNavPanelRegistration & {
          fixedTabs?: readonly PluginNavPanelFixedTabRegistration[];
        };
        const fixedTabs: PluginNavPanelFixedTabRegistration[] = [];
        if (
          legacy.fixedTabs !== undefined &&
          !Array.isArray(legacy.fixedTabs)
        ) {
          onWarning("Legacy navPanel.fixedTabs ignored: expected an array");
        }
        for (const value of Array.isArray(legacy.fixedTabs)
          ? legacy.fixedTabs
          : []) {
          try {
            const id = requireSlotId(kind, value?.id);
            const tab: PluginNavPanelFixedTabRegistration = {
              id,
              panelId,
              title: requireNonEmptyString(kind, "title", value.title ?? id),
              icon: typeof value.icon === "string" ? value.icon : "",
              component: requireComponent(kind, value.component),
              ...(value.layout === "flush" ? { layout: "flush" } : {}),
              ...(typeof value.experimental_target?.validate === "function"
                ? { experimental_target: value.experimental_target }
                : {}),
            };
            collectTab(
              {
                ...tab,
                context: { kind: "nav-panel", panelId },
                availability: "fixed",
              },
              true,
            );
            fixedTabs.push(tab);
          } catch (error) {
            onWarning(
              `Legacy navPanel.fixedTabs entry ignored: ${String(error)}`,
            );
          }
        }
        collected.navPanels.push({
          id,
          title: requireNonEmptyString(kind, "title", registration.title),
          icon: requireNonEmptyString(kind, "icon", registration.icon),
          path,
          ...(fixedTabs.length === 0 ? {} : { fixedTabs }),
          component: requireComponent(kind, registration.component),
          ...(registration.experimental_useBadge !== undefined
            ? {
                experimental_useBadge: registration.experimental_useBadge,
              }
            : {}),
          ...(registration.experimental_usePageTitle !== undefined
            ? {
                experimental_usePageTitle:
                  registration.experimental_usePageTitle,
              }
            : {}),
          ...(registration.experimental_sidebar !== undefined
            ? { experimental_sidebar: registration.experimental_sidebar }
            : {}),
          ...(registration.headerContent !== undefined
            ? { headerContent: registration.headerContent }
            : {}),
          ...(registration.experimental_headerTitle !== undefined
            ? {
                experimental_headerTitle: registration.experimental_headerTitle,
              }
            : {}),
          ...(registration.experimental_hideFromNavigation === true
            ? { experimental_hideFromNavigation: true }
            : {}),
        });
      },
      experimental_tab(registration: unknown) {
        collectTab(registration);
      },
      experimental_newThreadPanelAction(registration) {
        const kind = "slots.experimental_newThreadPanelAction";
        const action = collectPanelAction(
          kind,
          seenIds.newThreadPanelAction,
          registration,
        );
        if (
          collected.tabs.some(
            (tab) => tab.id === action.id && tab.context.kind === "panel",
          )
        ) {
          throw new Error(sharedPanelTabId(kind, action.id));
        }
        collected.newThreadPanelActions.push(action);
      },
      pendingInteraction(registration) {
        const kind = "slots.pendingInteraction";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.pendingInteraction, id);
        collected.pendingInteractions.push({
          id,
          component: requireComponent(kind, registration.component),
        });
      },
      sidebarFooterAction(registration) {
        const kind = "slots.sidebarFooterAction";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.sidebarFooterItem, id);
        if (typeof registration.run !== "function") {
          throw new Error(`${kind}: "run" must be a function`);
        }
        const legacyRegistration = {
          id,
          title: requireNonEmptyString(kind, "title", registration.title),
          icon: requireNonEmptyString(kind, "icon", registration.icon),
          run: registration.run,
        };
        collected.sidebarFooterActions.push(legacyRegistration);
        sidebarFooterItems.push(adaptSidebarFooterAction(legacyRegistration));
      },
      experimental_threadList(registration) {
        collected.threadLists.push(
          collectTitledComponent(
            "slots.experimental_threadList",
            seenIds.threadList,
            registration,
          ),
        );
      },
      experimental_sidebarNavigation(registration) {
        const kind = "slots.experimental_sidebarNavigation";
        const collectedRegistration = collectTitledComponent(
          kind,
          seenIds.sidebarNavigation,
          registration,
        );
        const placement = registration.placement;
        if (
          placement !== undefined &&
          placement !== "rail" &&
          placement !== "list"
        ) {
          throw new Error(`${kind}: "placement" must be "rail" or "list"`);
        }
        const headerComponent = registration.headerComponent;
        if (
          headerComponent !== undefined &&
          typeof headerComponent !== "function"
        ) {
          throw new Error(
            `${kind}: "headerComponent" must be a React component function`,
          );
        }
        collected.experimentalSidebarNavigations.push({
          ...collectedRegistration,
          placement: placement ?? "list",
          ...(headerComponent !== undefined ? { headerComponent } : {}),
        });
      },
      experimental_threadContextSegment(registration) {
        const kind = "slots.experimental_threadContextSegment";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadContextSegment, id);
        requireNoThreadContextItem(kind, id);
        const optionalComponent = (field: "action" | "details") => {
          const value = registration[field];
          if (value === undefined) return {};
          if (typeof value !== "function") {
            throw new Error(
              `${kind}: "${field}" must be a React component function`,
            );
          }
          return { [field]: value };
        };
        if (typeof registration.summary !== "function") {
          throw new Error(
            `${kind}: "summary" must be a React component function`,
          );
        }
        if (
          registration.useVisible !== undefined &&
          typeof registration.useVisible !== "function"
        ) {
          throw new Error(`${kind}: "useVisible" must be a function`);
        }
        collected.threadContextSegments.push({
          id,
          title: requireNonEmptyString(kind, "title", registration.title),
          group: requireNonEmptyString(kind, "group", registration.group),
          ...requireOptionalOrder(kind, registration.order),
          summary: registration.summary,
          ...optionalComponent("action"),
          ...optionalComponent("details"),
          ...(registration.useVisible !== undefined
            ? { useVisible: registration.useVisible }
            : {}),
        });
      },
      experimental_threadRowMetadata(registration) {
        const kind = "slots.experimental_threadRowMetadata";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadRowMetadata, id);
        if (
          registration.useData !== undefined &&
          typeof registration.useData !== "function"
        )
          throw new Error(`${kind}: "useData" must be a function`);
        collected.threadRowMetadata.push({
          id,
          ...requireOptionalOrder(kind, registration.order),
          ...(registration.useData !== undefined
            ? { useData: registration.useData }
            : {}),
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_threadInfoRow(registration) {
        const kind = "slots.experimental_threadInfoRow";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadInfoRow, id);
        collected.threadInfoRows.push({
          id,
          group: requireNonEmptyString(kind, "group", registration.group),
          ...requireOptionalOrder(kind, registration.order),
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_threadInfoSection(registration) {
        const kind = "slots.experimental_threadInfoSection";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadInfoSection, id);
        collected.threadInfoSections.push({
          id,
          group: requireNonEmptyString(kind, "group", registration.group),
          ...requireOptionalOrder(kind, registration.order),
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_threadHeaderRow(registration) {
        const kind = "slots.experimental_threadHeaderRow";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadHeaderRow, id);
        collected.threadHeaderRows.push({
          id,
          ...requireOptionalOrder(kind, registration.order),
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_threadRail(registration) {
        const kind = "slots.experimental_threadRail";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadRail, id);
        collected.threadRails.push({
          id,
          ...requireOptionalOrder(kind, registration.order),
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_threadRailOutline(registration) {
        const kind = "slots.experimental_threadRailOutline";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadRailOutline, id);
        collected.threadRailOutlines.push({
          id,
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_threadHeaderTitle(registration) {
        const kind = "slots.experimental_threadHeaderTitle";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadHeaderTitle, id);
        collected.threadHeaderTitles.push({
          id,
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_threadContextItem(registration) {
        const kind = "slots.experimental_threadContextItem";
        const id = requireSlotId(kind, registration?.id);
        if (
          seenIds.threadContextSegment.has(id) ||
          seenIds.threadContextCardRow.has(id) ||
          seenIds.threadContextCardSection.has(id)
        ) {
          throw new Error(
            `${kind}: id "${id}" is already a thread context segment, card row or card section`,
          );
        }
        requireUniqueId(kind, seenIds.threadContextItem, id);
        const title = requireNonEmptyString(kind, "title", registration.title);
        const banner = collectThreadContextItemBanner(
          kind,
          title,
          registration.banner,
        );
        const card = collectThreadContextItemCard(kind, registration.card);
        if (banner === null && card === null) {
          throw new Error(
            `${kind}: give a "banner" part, a "card" part, or both`,
          );
        }
        collected.threadContextItems.push({
          id,
          group: requireNonEmptyString(kind, "group", registration.group),
          ...requireOptionalOrder(kind, registration.order),
          banner,
          card,
        });
      },
      experimental_threadContextCardRow(registration) {
        const kind = "slots.experimental_threadContextCardRow";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadContextCardRow, id);
        requireNoThreadContextItem(kind, id);
        collected.threadContextCardRows.push({
          id,
          group: requireNonEmptyString(kind, "group", registration.group),
          ...requireOptionalOrder(kind, registration.order),
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_threadContextCardSection(registration) {
        const kind = "slots.experimental_threadContextCardSection";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadContextCardSection, id);
        requireNoThreadContextItem(kind, id);
        collected.threadContextCardSections.push({
          id,
          group: requireNonEmptyString(kind, "group", registration.group),
          ...requireOptionalOrder(kind, registration.order),
          component: requireComponent(kind, registration.component),
          legacyTitle: readLegacyCardSectionTitle(
            kind,
            registration,
            onWarning,
          ),
        });
      },
      experimental_threadAction(registration) {
        const kind = "slots.experimental_threadAction";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.threadAction, id);
        if (typeof registration.item !== "function") {
          throw new Error(`${kind}: "item" must be a function`);
        }
        if (
          registration.useData !== undefined &&
          typeof registration.useData !== "function"
        ) {
          throw new Error(`${kind}: "useData" must be a function`);
        }
        if (
          registration.experimental_bulkItem !== undefined &&
          typeof registration.experimental_bulkItem !== "function"
        ) {
          throw new Error(
            `${kind}: "experimental_bulkItem" must be a function`,
          );
        }
        if (
          registration.placement !== undefined &&
          registration.placement !== "menu" &&
          registration.placement !== "header"
        ) {
          throw new Error(`${kind}: "placement" must be "menu" or "header"`);
        }
        collected.threadActions.push({
          id,
          title: requireNonEmptyString(kind, "title", registration.title),
          icon: requireNonEmptyString(kind, "icon", registration.icon),
          group: requireNonEmptyString(kind, "group", registration.group),
          ...requireOptionalOrder(kind, registration.order),
          ...(registration.placement !== undefined
            ? { placement: registration.placement }
            : {}),
          ...(registration.useData !== undefined
            ? { useData: registration.useData }
            : {}),
          item: registration.item,
          ...(registration.experimental_bulkItem !== undefined
            ? {
                experimental_bulkItem: registration.experimental_bulkItem,
              }
            : {}),
        });
      },
      experimental_browserToolbarAction(registration) {
        const kind = "slots.experimental_browserToolbarAction";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.browserToolbarAction, id);
        collected.browserToolbarActions.push({
          id,
          title: requireNonEmptyString(kind, "title", registration.title),
          component: requireComponent(kind, registration.component),
        });
      },
      fileOpener(registration) {
        const kind = "slots.fileOpener";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.fileOpener, id);
        const rawExtensions = registration?.extensions;
        if (!Array.isArray(rawExtensions)) {
          throw new Error(
            `${kind}: "extensions" must be an array of lowercase extensions without the dot`,
          );
        }
        const extensions = rawExtensions.map((extension) => {
          if (
            typeof extension !== "string" ||
            !/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(extension)
          ) {
            throw new Error(
              `${kind}: extensions must be lowercase alphanumerics with single underscores or hyphens between segments, without the dot, got ${JSON.stringify(extension)}`,
            );
          }
          return extension;
        });
        const rawFilenames = registration.experimental_filenames ?? [];
        if (!Array.isArray(rawFilenames)) {
          throw new Error(
            `${kind}: "experimental_filenames" must be an array of file names`,
          );
        }
        const filenames = rawFilenames.map((filename) => {
          if (
            typeof filename !== "string" ||
            filename === "." ||
            filename === ".." ||
            !/^[^/\\\0]+$/.test(filename) ||
            filename.replaceAll("*", "") === ""
          ) {
            throw new Error(
              `${kind}: experimental_filenames must be file names or "*" patterns without "/" or "\\", with at least one character besides "*", got ${JSON.stringify(filename)}`,
            );
          }
          return filename.toLowerCase();
        });
        collected.fileOpeners.push({
          id,
          title: requireNonEmptyString(kind, "title", registration.title),
          extensions,
          filenames,
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_terminalRenderer(registration) {
        const kind = "slots.experimental_terminalRenderer";
        const { preload } = registration;
        if (preload !== undefined && typeof preload !== "function") {
          throw new Error(`${kind}: "preload" must be a function`);
        }
        collected.terminalRenderers.push({
          ...collectTitledComponent(
            kind,
            seenIds.terminalRenderer,
            registration,
          ),
          ...(preload === undefined ? {} : { preload }),
        });
      },
      experimental_sourceCodeRenderer(registration) {
        collected.sourceCodeRenderers.push(
          collectTitledComponent(
            "slots.experimental_sourceCodeRenderer",
            seenIds.sourceCodeRenderer,
            registration,
          ),
        );
      },
      experimental_diffRenderer(registration) {
        collected.diffRenderers.push(
          collectTitledComponent(
            "slots.experimental_diffRenderer",
            seenIds.diffRenderer,
            registration,
          ),
        );
      },
      experimental_composer(registration) {
        collected.composers.push(
          collectTitledComponent(
            "slots.experimental_composer",
            seenIds.composer,
            registration,
          ),
        );
      },
      messageDirective(registration) {
        const kind = "slots.messageDirective";
        const id = requireMessageDirectiveId(kind, registration?.id);
        requireUniqueId(kind, seenIds.messageDirective, id);
        collected.messageDirectives.push({
          id,
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_codeFenceRenderer(registration) {
        const kind = "slots.experimental_codeFenceRenderer";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.codeFenceRenderer, id);
        const rawLanguages: unknown = registration.languages;
        if (!Array.isArray(rawLanguages) || rawLanguages.length === 0) {
          throw new Error(
            `${kind}: "languages" must be a non-empty array of lowercase info-string languages`,
          );
        }
        const languages = rawLanguages.map((language: unknown) => {
          if (
            typeof language !== "string" ||
            !CODE_FENCE_LANGUAGE_PATTERN.test(language)
          ) {
            throw new Error(
              `${kind}: languages must match ${CODE_FENCE_LANGUAGE_PATTERN}, got ${JSON.stringify(language)}`,
            );
          }
          if (seenIds.codeFenceLanguage.has(language)) {
            throw new Error(`${kind}: duplicate language "${language}"`);
          }
          seenIds.codeFenceLanguage.add(language);
          return language;
        });
        collected.codeFenceRenderers.push({
          id,
          languages,
          component: requireComponent(kind, registration.component),
        });
      },
      messageAction(registration) {
        const kind = "slots.messageAction";
        const action = collectMessageActionRegistration(kind, registration);
        requireUniqueId(kind, seenIds.messageAction, action.id);
        collected.messageActions.push(action);
      },
      experimental_messageMetadata(registration) {
        const kind = "slots.experimental_messageMetadata";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.messageMetadata, id);
        const placement = registration.placement ?? "above";
        if (placement !== "above" && placement !== "actionRow") {
          throw new Error(
            `${kind}: "placement" must be "above" or "actionRow"`,
          );
        }
        collected.messageMetadata.push({
          id,
          placement,
          component: requireComponent(kind, registration.component),
        });
      },
      commandPaletteAction(registration) {
        registerCommand(registration);
      },
      experimental_providerIcon(registration) {
        const kind = "slots.experimental_providerIcon";
        const providerId = requireProviderId(kind, registration?.providerId);
        const declaredKind = registration.providerKind;
        if (
          declaredKind !== undefined &&
          declaredKind !== "agent" &&
          declaredKind !== "machine" &&
          declaredKind !== "environment"
        ) {
          throw new Error(`${kind}: invalid providerKind`);
        }
        const providerKind = declaredKind ?? "all";
        requireUniqueId(
          kind,
          seenIds.providerIcon,
          `${providerKind}:${providerId}`,
        );
        const modelLabel = optionalFunction(
          kind,
          "modelLabel",
          registration.modelLabel,
        );
        const activity =
          "apiVersion" in definition && "activity" in registration
            ? registration.activity
            : undefined;
        if (
          activity !== undefined &&
          (providerKind !== "agent" || activity !== "compact")
        )
          throw new Error('Only agent providers support activity: "compact"');
        const message =
          "apiVersion" in definition && "message" in registration
            ? registration.message
            : undefined;
        if (message !== undefined && providerKind !== "agent")
          throw new Error("Only agent providers support a message renderer");
        const footer =
          "apiVersion" in definition && "timelineFooter" in registration
            ? registration.timelineFooter
            : undefined;
        if (footer !== undefined && providerKind !== "agent")
          throw new Error("Only agent providers support a timeline footer");
        const imported =
          "apiVersion" in definition && "importedContent" in registration
            ? registration.importedContent
            : undefined;
        if (imported !== undefined && providerKind !== "agent")
          throw new Error(
            "Only agent providers support imported message content",
          );
        collected.providerIcons.push({
          ...(imported !== undefined && {
            importedContent: requireComponent<
              ComponentType<ImportedMessageProps>
            >(kind, imported),
          }),
          ...(footer !== undefined && {
            timelineFooter: requireComponent<
              ComponentType<{ threadId: string }>
            >(kind, footer),
          }),
          ...(message !== undefined && {
            message: requireComponent<ComponentType<AgentMessageProps>>(
              kind,
              message,
            ),
          }),
          ...(activity === "compact" && { activity }),
          providerKind,
          providerId,
          icon: requireComponent(kind, registration.icon),
          ...(registration.threadHeader === undefined
            ? {}
            : {
                threadHeader: requireComponent(kind, registration.threadHeader),
              }),
          ...(modelLabel === undefined ? {} : { modelLabel }),
        });
      },
      experimental_timelineRenderer(registration) {
        const kind = "slots.experimental_timelineRenderer";
        const itemKind = requireTimelineRendererKind(kind, registration?.kind);
        const ownsTool = optionalFunction(
          kind,
          "ownsTool",
          registration.ownsTool,
        );
        if (ownsTool !== undefined && itemKind !== "tool") {
          throw new Error(`${kind}: "ownsTool" is only for kind "tool"`);
        }
        requireUniqueId(
          kind,
          seenIds.timelineRenderer,
          ownsTool === undefined ? itemKind : `${itemKind}:ownsTool`,
        );
        collected.timelineRenderers.push({
          kind: itemKind,
          ...(ownsTool === undefined ? {} : { ownsTool }),
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_environmentProviderInputs(registration) {
        const kind = "slots.experimental_environmentProviderInputs";
        const environmentProviderId = requireEnvironmentProviderId(
          kind,
          registration?.environmentProviderId,
        );
        requireUniqueId(
          kind,
          seenIds.environmentProviderInputs,
          environmentProviderId,
        );
        collected.environmentProviderInputs.push({
          environmentProviderId,
          component: requireComponent(kind, registration.component),
        });
      },
      experimental_machineProviderInputs(registration) {
        const kind = "slots.experimental_machineProviderInputs";
        const machineProviderId = requireProviderId(
          kind,
          registration?.machineProviderId,
        );
        requireUniqueId(kind, seenIds.machineProviderInputs, machineProviderId);
        collected.machineProviderInputs.push({
          machineProviderId,
          component: requireComponent(kind, registration.component),
        });
      },
    },
    experimental_sidebarFooter: new SidebarFooterCollector(
      collected.experimentalSidebarFooterItems,
      sidebarFooterItems,
      seenIds.sidebarFooterItem,
    ),
    composer: {
      customize(registration) {
        const customization = collectComposerCustomization(
          registration,
          seenIds.composerCustomization,
          (reason) => onWarning(`composer customization rejected: ${reason}`),
          seenIds.composerPopup,
        );
        if (customization !== null) {
          collected.composerCustomizations.push(customization);
        }
      },
      experimental_registerCommand: registerComposerCommand,
    },
    experimental_icons: {
      register(registration) {
        const kind = "experimental_icons.register";
        const name = requireNonEmptyString(
          kind,
          "name",
          registration?.name,
        ).trim();
        if (name.length === 0)
          throw new Error(`${kind}: "name" must not be blank`);
        if (collected.icons.some((icon) => icon.name === name)) {
          throw new Error(`${kind}: duplicate icon name "${name}"`);
        }
        collected.icons.push({
          name,
          component: requireComponent(kind, registration.component),
        });
      },
    },
    contentScripts: {
      register(registration) {
        const kind = "contentScripts.register";
        const id = requireSlotId(kind, registration?.id);
        requireUniqueId(kind, seenIds.contentScript, id);
        if (typeof registration.mount !== "function") {
          throw new Error(`${kind}: "mount" must be a function`);
        }
        collected.contentScripts.push({ id, mount: registration.mount });
      },
    },
  };
  if ("apiVersion" in definition) {
    const entry = parseGraphAppEntry(definition);
    if (!scope?.realtime || !transport || !client)
      throw new Error("This plugin needs a newer version of bb");
    scope.capture(
      applyGraphApp(entry, {
        pluginId: scope.pluginId,
        builder,
        slots: collectAppSlots(
          collected.appSlots,
          createOutlet,
          builder,
          scope.pluginId,
        ),
        transport,
        client,
        realtime: (id) => scope.realtime!(id),
        available: (service) => scope.available?.(service) ?? true,
        published: scope.published ?? false,
        ...(scope.added && { added: scope.added }),
        ...(scope.faked && { faked: scope.faked }),
        ...(scope.share && { share: scope.share }),
        serves: (service) => scope.serves?.(service) ?? true,
      }),
    );
  } else {
    definition.setup(builder);
  }

  attachLegacySidebarHeaders(
    collected.experimentalSidebarNavigations,
    legacySidebarHeaders,
    onWarning,
  );
  return collected;
}

interface LegacySidebarHeaderRegistration {
  id: string;
  title: string;
  description?: string;
  component: ComponentType<ExperimentalSidebarHeaderProps>;
}

function attachLegacySidebarHeaders(
  navigations: CollectedSidebarNavigationRegistration[],
  headers: readonly ComponentType<ExperimentalSidebarHeaderProps>[],
  onWarning: (message: string) => void,
): void {
  const [header, ...extraHeaders] = headers;
  if (header === undefined) return;
  const kind = "slots.experimental_sidebarHeader";
  if (extraHeaders.length > 0) {
    onWarning(
      `${kind}: only the first header is used; pass "headerComponent" to each experimental_sidebarNavigation instead`,
    );
  }
  let attached = false;
  navigations.forEach((navigation, index) => {
    if (navigation.headerComponent !== undefined) return;
    navigations[index] = { ...navigation, headerComponent: header };
    attached = true;
  });
  if (!attached) {
    onWarning(
      `${kind}: ignored because the plugin registers no navigation without a "headerComponent"`,
    );
  }
}

function sharedPanelTabId(kind: string, id: string): string {
  return `${kind}: "${id}" is already the id of an action tab that shares its side panel`;
}
