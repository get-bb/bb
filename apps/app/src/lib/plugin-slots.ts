import coreThreadInfo from "@/core-contributions/thread-info";
import coreMessageTime from "@/core-contributions/message-time";
import { collectCoreContributionSlots } from "@/lib/core-contributions";
import { coreSettingsSlots } from "@/settings-sections";
import { setAppIcons } from "@bb/shared-ui/icon-registry";
import { PluginContext } from "@/components/plugin/plugin-context";
import {
  createElement,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from "react";
import { usePluginFrontendsSettled } from "@/lib/plugin-frontend-boot-state";
import type {
  ExperimentalTabRegistration,
  ComposerCustomization,
  ExperimentalAppOverlayRegistration,
  InternalDoNotUseSetupGuideSectionRegistration,
  ExperimentalCodeFenceRendererRegistration,
  PluginDiffRendererRegistration,
  ExperimentalComposerRegistration,
  PluginEnvironmentProviderInputsRegistration,
  PluginMachineProviderInputsRegistration,
  PluginPendingInteractionRegistration,
  PluginHomepageSectionRegistration,
  ExperimentalMessageMetadataRegistration,
  PluginMessageDirectiveRegistration,
  PluginNavPanelRegistration,
  PluginNewThreadPanelActionRegistration,
  ExperimentalIconRegistration,
  PluginSettingsSectionRegistration,
  PluginSidebarFooterActionRegistration,
  PluginSourceCodeRendererRegistration,
  ExperimentalTerminalRendererRegistration,
  ExperimentalThreadContextSegmentRegistration,
  ExperimentalThreadInfoRowRegistration,
  ExperimentalThreadRowMetadataRegistration,
  ExperimentalThreadInfoSectionRegistration,
  ExperimentalThreadHeaderRowRegistration,
  ExperimentalThreadHeaderTitleRegistration,
  ExperimentalThreadRailRegistration,
  ExperimentalThreadRailOutlineRegistration,
  ExperimentalThreadContextCardRowRegistration,
  PluginThreadActionRegistration,
  ExperimentalPluginBrowserToolbarActionRegistration,
  PluginThreadListRegistration,
  PluginTimelineRendererRegistration,
} from "@get-bb/plugin-sdk";
import {
  type CollectedAppSlot,
  type CollectedPluginCommandRegistration,
  type CollectedPluginMessageActionRegistration,
  type LegacyThreadPanelActionRegistration,
  type LegacyThreadHeaderActionRegistration,
  type LegacyNavPanelRegistration,
  adaptSidebarFooterAction,
  getCollectedSidebarFooterItems,
  type CollectedPluginProviderIconRegistration,
  type CollectedExperimentalSidebarFooterItem,
  type CollectedManagedSidebarFooterItem,
  type CollectedSidebarFooterItem,
  type CollectedSidebarNavigationRegistration,
  type CollectedFileOpenerRegistration,
  type CollectedThreadContextCardSectionRegistration,
  collectPluginAppRegistrations,
  type CollectedThreadContextItemRegistration,
} from "@get-bb/plugin-sdk/internal/plugin-app-collector";

const coreMessageMetadata = collectCoreContributionSlots(
  coreMessageTime,
  "messageMetadata",
);
export const coreThreadInfoRegistrations =
  collectPluginAppRegistrations(coreThreadInfo);
const coreTabs = collectCoreContributionSlots(coreThreadInfo, "tabs");
const coreThreadInfoRows = collectCoreContributionSlots(
  coreThreadInfo,
  "threadInfoRows",
);
const coreThreadInfoSections = collectCoreContributionSlots(
  coreThreadInfo,
  "threadInfoSections",
);

interface ProviderIconRegistration extends CollectedPluginProviderIconRegistration {
  activity?: "compact";
}

export interface PluginRegistrationSet {
  appContext?: object;
  appSlots?: readonly CollectedAppSlot[];
  homepageSections: readonly PluginHomepageSectionRegistration[];
  settingsSections: readonly PluginSettingsSectionRegistration[];
  appOverlays?: readonly ExperimentalAppOverlayRegistration[];
  setupGuideSections?: readonly InternalDoNotUseSetupGuideSectionRegistration[];
  navPanels: readonly LegacyNavPanelRegistration[];
  tabs?: readonly ExperimentalTabRegistration[];
  threadPanelActions: readonly LegacyThreadPanelActionRegistration[];
  newThreadPanelActions?: readonly PluginNewThreadPanelActionRegistration[];
  composerCustomizations?: readonly ComposerCustomization[];
  pendingInteractions?: readonly PluginPendingInteractionRegistration[];
  sidebarFooterActions: readonly PluginSidebarFooterActionRegistration[];
  experimentalSidebarFooterItems?: readonly CollectedExperimentalSidebarFooterItem[];
  threadLists?: readonly PluginThreadListRegistration[];
  experimentalSidebarNavigations?: readonly CollectedSidebarNavigationRegistration[];
  threadHeaderActions?: readonly LegacyThreadHeaderActionRegistration[];
  threadContextItems?: readonly CollectedThreadContextItemRegistration[];
  threadContextSegments?: readonly ExperimentalThreadContextSegmentRegistration[];
  threadInfoRows?: readonly ExperimentalThreadInfoRowRegistration[];
  threadRowMetadata?: readonly ExperimentalThreadRowMetadataRegistration<unknown>[];
  threadInfoSections?: readonly ExperimentalThreadInfoSectionRegistration[];
  threadHeaderRows?: readonly ExperimentalThreadHeaderRowRegistration[];
  threadHeaderTitles?: readonly ExperimentalThreadHeaderTitleRegistration[];
  threadRails?: readonly ExperimentalThreadRailRegistration[];
  threadRailOutlines?: readonly ExperimentalThreadRailOutlineRegistration[];
  threadContextCardRows?: readonly ExperimentalThreadContextCardRowRegistration[];
  threadContextCardSections?: readonly CollectedThreadContextCardSectionRegistration[];
  threadActions?: readonly PluginThreadActionRegistration<unknown>[];
  browserToolbarActions?: readonly ExperimentalPluginBrowserToolbarActionRegistration[];
  fileOpeners: readonly CollectedFileOpenerRegistration[];
  sourceCodeRenderers?: readonly PluginSourceCodeRendererRegistration[];
  terminalRenderers?: readonly ExperimentalTerminalRendererRegistration[];
  diffRenderers?: readonly PluginDiffRendererRegistration[];
  composers?: readonly ExperimentalComposerRegistration[];
  messageDirectives: readonly PluginMessageDirectiveRegistration[];
  codeFenceRenderers?: readonly ExperimentalCodeFenceRendererRegistration[];
  messageActions?: readonly CollectedPluginMessageActionRegistration[];
  messageMetadata?: readonly ExperimentalMessageMetadataRegistration[];
  commandPaletteActions?: readonly CollectedPluginCommandRegistration[];
  providerIcons?: readonly ProviderIconRegistration[];
  icons?: readonly ExperimentalIconRegistration[];
  timelineRenderers?: readonly PluginTimelineRendererRegistration[];
  environmentProviderInputs?: readonly PluginEnvironmentProviderInputsRegistration[];
  machineProviderInputs?: readonly PluginMachineProviderInputsRegistration[];
}

interface PluginSlotBase {
  pluginId: string;
  generation: number;
}

export interface PluginHomepageSectionSlot
  extends PluginHomepageSectionRegistration, PluginSlotBase {}
export interface PluginSettingsSectionSlot
  extends PluginSettingsSectionRegistration, PluginSlotBase {}
export interface ExperimentalAppOverlaySlot
  extends ExperimentalAppOverlayRegistration, PluginSlotBase {}
export interface PluginSetupGuideSectionSlot
  extends InternalDoNotUseSetupGuideSectionRegistration, PluginSlotBase {}
export interface PluginNavPanelSlot
  extends PluginNavPanelRegistration, PluginSlotBase {}
export type PluginTabSlot = ExperimentalTabRegistration & PluginSlotBase;
export type PluginThreadTabSlot = Extract<
  PluginTabSlot,
  { context: { kind: "thread" } }
>;
export type PluginNavTabSlot = Extract<
  PluginTabSlot,
  { context: { kind: "nav-panel" } }
>;
export type PluginAnyPanelTabSlot = Extract<
  PluginTabSlot,
  { context: { kind: "panel" } }
>;
export type PluginThreadFixedTabSlot = Extract<
  PluginThreadTabSlot,
  { availability: "fixed" }
>;
export function isThreadTab(tab: PluginTabSlot): tab is PluginThreadTabSlot {
  return tab.context.kind === "thread";
}
export function isAnyPanelTab(
  tab: PluginTabSlot,
): tab is PluginAnyPanelTabSlot {
  return tab.context.kind === "panel";
}
export function isNavTab(tab: PluginTabSlot): tab is PluginNavTabSlot {
  return tab.context.kind === "nav-panel";
}
export interface PluginThreadPanelActionSlot
  extends LegacyThreadPanelActionRegistration, PluginSlotBase {}
export interface PluginNewThreadPanelActionSlot
  extends PluginNewThreadPanelActionRegistration, PluginSlotBase {}
export interface PluginComposerCustomizationSlot
  extends ComposerCustomization, PluginSlotBase {}
export interface PluginPendingInteractionSlot
  extends PluginPendingInteractionRegistration, PluginSlotBase {}
export type PluginSidebarFooterItemSlot = CollectedSidebarFooterItem &
  PluginSlotBase;
export interface PluginThreadListSlot
  extends PluginThreadListRegistration, PluginSlotBase {}
export interface ExperimentalSidebarNavigationSlot
  extends CollectedSidebarNavigationRegistration, PluginSlotBase {}
interface PluginThreadHeaderActionSlot
  extends LegacyThreadHeaderActionRegistration, PluginSlotBase {}
export type PluginThreadContextItemSlot =
  CollectedThreadContextItemRegistration & PluginSlotBase;
export interface PluginThreadInfoRowSlot
  extends ExperimentalThreadInfoRowRegistration, PluginSlotBase {}
export interface PluginThreadRowMetadataSlot
  extends ExperimentalThreadRowMetadataRegistration<unknown>, PluginSlotBase {}
export interface PluginThreadInfoSectionSlot
  extends ExperimentalThreadInfoSectionRegistration, PluginSlotBase {}

export interface PluginThreadHeaderRowSlot
  extends ExperimentalThreadHeaderRowRegistration, PluginSlotBase {}
export interface PluginThreadHeaderTitleSlot
  extends ExperimentalThreadHeaderTitleRegistration, PluginSlotBase {}
export interface PluginThreadRailSlot
  extends ExperimentalThreadRailRegistration, PluginSlotBase {}
export interface PluginThreadRailOutlineSlot
  extends ExperimentalThreadRailOutlineRegistration, PluginSlotBase {}
export interface PluginThreadActionSlot
  extends PluginThreadActionRegistration<unknown>, PluginSlotBase {}
export interface PluginBrowserToolbarActionSlot
  extends ExperimentalPluginBrowserToolbarActionRegistration, PluginSlotBase {}
export interface PluginFileOpenerSlot
  extends CollectedFileOpenerRegistration, PluginSlotBase {}
export interface PluginSourceCodeRendererSlot
  extends PluginSourceCodeRendererRegistration, PluginSlotBase {}

export interface PluginTerminalRendererSlot
  extends ExperimentalTerminalRendererRegistration, PluginSlotBase {}
export interface PluginDiffRendererSlot
  extends PluginDiffRendererRegistration, PluginSlotBase {}
export interface PluginComposerSlot
  extends ExperimentalComposerRegistration, PluginSlotBase {}
export interface PluginMessageDirectiveSlot
  extends PluginMessageDirectiveRegistration, PluginSlotBase {}
export interface PluginCodeFenceRendererSlot
  extends ExperimentalCodeFenceRendererRegistration, PluginSlotBase {}
export type PluginMessageActionSlot = CollectedPluginMessageActionRegistration &
  PluginSlotBase;
export interface PluginMessageMetadataSlot
  extends ExperimentalMessageMetadataRegistration, PluginSlotBase {}
export type PluginCommandPaletteActionSlot =
  CollectedPluginCommandRegistration & PluginSlotBase;
interface PluginIconSlot extends ExperimentalIconRegistration, PluginSlotBase {}
interface PluginProviderIconSlot
  extends ProviderIconRegistration, PluginSlotBase {}
export interface PluginTimelineRendererSlot
  extends PluginTimelineRendererRegistration, PluginSlotBase {}
export interface PluginEnvironmentProviderInputsSlot
  extends PluginEnvironmentProviderInputsRegistration, PluginSlotBase {}
export interface PluginMachineProviderInputsSlot
  extends PluginMachineProviderInputsRegistration, PluginSlotBase {}

export interface PluginSlotSnapshot {
  appSlots: readonly (CollectedAppSlot & PluginSlotBase)[];
  homepageSections: readonly PluginHomepageSectionSlot[];
  settingsSections: readonly PluginSettingsSectionSlot[];
  appOverlays: readonly ExperimentalAppOverlaySlot[];
  setupGuideSections: readonly PluginSetupGuideSectionSlot[];
  navPanels: readonly PluginNavPanelSlot[];
  tabs: readonly PluginTabSlot[];
  threadPanelActions: readonly PluginThreadPanelActionSlot[];
  newThreadPanelActions: readonly PluginNewThreadPanelActionSlot[];
  composerCustomizations: readonly PluginComposerCustomizationSlot[];
  pendingInteractions: readonly PluginPendingInteractionSlot[];
  sidebarFooterItems: readonly PluginSidebarFooterItemSlot[];
  threadLists: readonly PluginThreadListSlot[];
  experimentalSidebarNavigations: readonly ExperimentalSidebarNavigationSlot[];
  threadHeaderActions: readonly PluginThreadHeaderActionSlot[];
  threadContextItems: readonly PluginThreadContextItemSlot[];
  threadInfoRows: readonly PluginThreadInfoRowSlot[];
  threadRowMetadata: readonly PluginThreadRowMetadataSlot[];
  threadInfoSections: readonly PluginThreadInfoSectionSlot[];
  threadHeaderRows: readonly PluginThreadHeaderRowSlot[];
  threadHeaderTitles: readonly PluginThreadHeaderTitleSlot[];
  threadRails: readonly PluginThreadRailSlot[];
  threadRailOutlines: readonly PluginThreadRailOutlineSlot[];
  threadActions: readonly PluginThreadActionSlot[];
  browserToolbarActions: readonly PluginBrowserToolbarActionSlot[];
  fileOpeners: readonly PluginFileOpenerSlot[];
  sourceCodeRenderers: readonly PluginSourceCodeRendererSlot[];
  terminalRenderers: readonly PluginTerminalRendererSlot[];
  diffRenderers: readonly PluginDiffRendererSlot[];
  composers: readonly PluginComposerSlot[];
  messageDirectives: readonly PluginMessageDirectiveSlot[];
  codeFenceRenderers: readonly PluginCodeFenceRendererSlot[];
  messageActions: readonly PluginMessageActionSlot[];
  messageMetadata: readonly PluginMessageMetadataSlot[];
  commandPaletteActions: readonly PluginCommandPaletteActionSlot[];
  providerIcons: readonly PluginProviderIconSlot[];
  icons: readonly PluginIconSlot[];
  timelineRenderers: readonly PluginTimelineRendererSlot[];
  environmentProviderInputs: readonly PluginEnvironmentProviderInputsSlot[];
  machineProviderInputs: readonly PluginMachineProviderInputsSlot[];
}

export const EMPTY_PLUGIN_SLOT_SNAPSHOT: PluginSlotSnapshot = {
  appSlots: coreSettingsSlots,
  homepageSections: [],
  settingsSections: [],
  appOverlays: [],
  setupGuideSections: [],
  navPanels: [],
  tabs: coreTabs,
  threadPanelActions: [],
  newThreadPanelActions: [],
  composerCustomizations: [],
  pendingInteractions: [],
  sidebarFooterItems: [],
  threadLists: [],
  experimentalSidebarNavigations: [],
  threadHeaderActions: [],
  threadContextItems: [],
  threadInfoRows: coreThreadInfoRows,
  threadRowMetadata: [],
  threadInfoSections: coreThreadInfoSections,
  threadHeaderRows: [],
  threadHeaderTitles: [],
  threadRails: [],
  threadRailOutlines: [],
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
  messageMetadata: coreMessageMetadata,
  commandPaletteActions: [],
  providerIcons: [],
  icons: [],
  timelineRenderers: [],
  environmentProviderInputs: [],
  machineProviderInputs: [],
};

const registrationsByPluginId = new Map<string, PluginRegistrationSet>();
const generationByPluginId = new Map<string, number>();
const listeners = new Set<() => void>();
let snapshot: PluginSlotSnapshot = EMPTY_PLUGIN_SLOT_SNAPSHOT;

export type PluginSlotKind = keyof PluginSlotSnapshot;
type SlotKind = PluginSlotKind;

const SLOT_KINDS: readonly SlotKind[] = [
  "appSlots",
  "homepageSections",
  "settingsSections",
  "appOverlays",
  "setupGuideSections",
  "navPanels",
  "tabs",
  "threadPanelActions",
  "newThreadPanelActions",
  "composerCustomizations",
  "pendingInteractions",
  "sidebarFooterItems",
  "threadLists",
  "experimentalSidebarNavigations",
  "threadHeaderActions",
  "threadContextItems",
  "threadInfoRows",
  "threadRowMetadata",
  "threadInfoSections",
  "threadHeaderRows",
  "threadHeaderTitles",
  "threadRails",
  "threadRailOutlines",
  "threadActions",
  "browserToolbarActions",
  "fileOpeners",
  "sourceCodeRenderers",
  "terminalRenderers",
  "diffRenderers",
  "composers",
  "messageDirectives",
  "codeFenceRenderers",
  "messageActions",
  "messageMetadata",
  "commandPaletteActions",
  "providerIcons",
  "icons",
  "timelineRenderers",
  "environmentProviderInputs",
  "machineProviderInputs",
];

type FlattenedPluginSlots = {
  readonly [K in SlotKind]: PluginSlotSnapshot[K];
};

const flattenedByPluginId = new Map<string, FlattenedPluginSlots>();

function adaptExperimentalSidebarFooterItem(
  item: CollectedExperimentalSidebarFooterItem,
): CollectedManagedSidebarFooterItem {
  return { ...item, source: "experimental_sidebarFooter" };
}

function threadContextItemsOf(
  set: PluginRegistrationSet,
): CollectedThreadContextItemRegistration[] {
  return [
    ...(set.threadContextItems ?? []),
    ...(set.threadContextSegments ?? []).map(
      ({ id, title, group, order, summary, action, details, useVisible }) => ({
        id,
        group,
        ...(order === undefined ? {} : { order }),
        banner: {
          title,
          summary,
          ...(action === undefined ? {} : { action }),
          ...(details === undefined ? {} : { details }),
          ...(useVisible === undefined ? {} : { useVisible }),
        },
        card: null,
      }),
    ),
    ...(set.threadContextCardRows ?? []).map(
      ({ id, group, order, component }) => ({
        id,
        group,
        ...(order === undefined ? {} : { order }),
        banner: null,
        card: { kind: "row" as const, component },
      }),
    ),
    ...(set.threadContextCardSections ?? []).map(
      ({ id, group, order, component, legacyTitle }) => ({
        id,
        group,
        ...(order === undefined ? {} : { order }),
        banner: null,
        card: { kind: "section" as const, component, legacyTitle },
      }),
    ),
  ];
}

function flattenRegistrations(
  pluginId: string,
  generation: number,
  set: PluginRegistrationSet,
): FlattenedPluginSlots {
  const stamp = <T extends object>(
    registrations: readonly T[] | undefined,
  ): readonly (T & PluginSlotBase)[] =>
    (registrations ?? []).map((registration) => ({
      ...registration,
      pluginId,
      generation,
    }));
  const sidebarFooterItems = getCollectedSidebarFooterItems(set) ?? [
    ...set.sidebarFooterActions.map(adaptSidebarFooterAction),
    ...(set.experimentalSidebarFooterItems ?? []).map(
      adaptExperimentalSidebarFooterItem,
    ),
  ];
  const tabs = set.tabs ?? [
    ...set.threadPanelActions.map((action) => ({
      ...action,
      icon: action.icon ?? "",
      context: { kind: "thread" as const },
      availability: "action" as const,
    })),
    ...set.navPanels.flatMap((panel) =>
      (panel.fixedTabs ?? []).map((tab) => ({
        ...tab,
        context: { kind: "nav-panel" as const, panelId: panel.id },
        availability: "fixed" as const,
      })),
    ),
  ];
  return {
    appSlots: stamp(set.appSlots),
    homepageSections: stamp(set.homepageSections),
    settingsSections: stamp(set.settingsSections),
    appOverlays: stamp(set.appOverlays),
    setupGuideSections: stamp(set.setupGuideSections),
    navPanels: stamp(set.navPanels),
    tabs: stamp(tabs),
    threadPanelActions: stamp(
      tabs.filter(
        (
          tab,
        ): tab is Extract<
          ExperimentalTabRegistration,
          { context: { kind: "thread" }; availability: "action" }
        > => tab.context.kind === "thread" && tab.availability === "action",
      ),
    ),
    newThreadPanelActions: stamp(set.newThreadPanelActions),
    composerCustomizations: stamp(set.composerCustomizations),
    pendingInteractions: stamp(set.pendingInteractions),
    sidebarFooterItems: stamp<CollectedSidebarFooterItem>(sidebarFooterItems),
    threadLists: stamp(set.threadLists),
    experimentalSidebarNavigations: stamp(set.experimentalSidebarNavigations),
    threadHeaderActions: stamp(set.threadHeaderActions),
    threadContextItems: stamp(threadContextItemsOf(set)),
    threadInfoRows: stamp(set.threadInfoRows),
    threadRowMetadata: stamp(set.threadRowMetadata),
    threadInfoSections: stamp(set.threadInfoSections),
    threadHeaderRows: stamp(set.threadHeaderRows),
    threadHeaderTitles: stamp(set.threadHeaderTitles),
    threadRails: stamp(set.threadRails),
    threadRailOutlines: stamp(set.threadRailOutlines),
    threadActions: stamp(set.threadActions),
    browserToolbarActions: stamp(set.browserToolbarActions),
    fileOpeners: stamp(set.fileOpeners),
    sourceCodeRenderers: stamp(set.sourceCodeRenderers),
    terminalRenderers: stamp(set.terminalRenderers),
    diffRenderers: stamp(set.diffRenderers),
    composers: stamp(set.composers),
    messageDirectives: stamp(set.messageDirectives),
    codeFenceRenderers: stamp(set.codeFenceRenderers),
    messageActions: stamp(set.messageActions),
    messageMetadata: stamp(set.messageMetadata),
    commandPaletteActions: stamp(set.commandPaletteActions),
    providerIcons: stamp(set.providerIcons),
    icons: stamp(set.icons),
    timelineRenderers: stamp(set.timelineRenderers),
    environmentProviderInputs: stamp(set.environmentProviderInputs),
    machineProviderInputs: stamp(set.machineProviderInputs),
  };
}

function sameSlotSequence(
  previous: readonly unknown[],
  next: readonly unknown[],
): boolean {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== next[index]) return false;
  }
  return true;
}

function collectKind<K extends SlotKind>(
  kind: K,
  pluginIds: readonly string[],
): PluginSlotSnapshot[K][number][] {
  const collected: PluginSlotSnapshot[K][number][] = [];
  if (kind === "appSlots") {
    for (const slot of coreSettingsSlots) collected.push(slot);
  }
  if (kind === "tabs") {
    for (const slot of coreTabs) collected.push(slot);
  }
  if (kind === "messageMetadata") {
    for (const slot of coreMessageMetadata) collected.push(slot);
  }
  if (kind === "threadInfoRows") {
    for (const slot of coreThreadInfoRows) collected.push(slot);
  }
  if (kind === "threadInfoSections") {
    for (const slot of coreThreadInfoSections) collected.push(slot);
  }
  for (const pluginId of pluginIds) {
    const flattened = flattenedByPluginId.get(pluginId);
    if (flattened === undefined) continue;
    for (const slot of flattened[kind]) collected.push(slot);
  }
  return collected;
}

function collectProviderIcons(
  pluginIds: readonly string[],
): PluginProviderIconSlot[] {
  const collected: PluginProviderIconSlot[] = [];
  for (const pluginId of pluginIds) {
    const flattened = flattenedByPluginId.get(pluginId);
    if (flattened === undefined) continue;
    for (const slot of flattened.providerIcons) {
      const claimed = collected.find(
        (existing) =>
          existing.providerKind === slot.providerKind &&
          existing.providerId === slot.providerId,
      );
      if (claimed !== undefined) {
        console.warn(
          `plugin ${pluginId}: provider icon for "${slot.providerId}" ignored — already registered by plugin ${claimed.pluginId}`,
        );
        continue;
      }
      collected.push(slot);
    }
  }
  return collected;
}

function collectTimelineRenderers(
  pluginIds: readonly string[],
): PluginTimelineRendererSlot[] {
  const collected: PluginTimelineRendererSlot[] = [];
  for (const pluginId of pluginIds) {
    const flattened = flattenedByPluginId.get(pluginId);
    if (flattened === undefined) continue;
    for (const slot of flattened.timelineRenderers) {
      if (slot.kind !== "tool" && !slot.kind.startsWith(`${pluginId}/`)) {
        console.warn(
          `plugin ${pluginId}: timeline renderer for "${slot.kind}" ignored — a plugin renders only its own extension kinds ("${pluginId}/<name>") and "tool"`,
        );
        continue;
      }
      collected.push(slot);
    }
  }
  return collected;
}

function buildSnapshot(previous: PluginSlotSnapshot): PluginSlotSnapshot {
  const pluginIds = [...registrationsByPluginId.keys()].sort();
  const next: { -readonly [K in SlotKind]: PluginSlotSnapshot[K] } = {
    ...previous,
  };
  let changed = false;
  for (const kind of SLOT_KINDS) {
    const collected =
      kind === "providerIcons"
        ? collectProviderIcons(pluginIds)
        : kind === "timelineRenderers"
          ? collectTimelineRenderers(pluginIds)
          : collectKind(kind, pluginIds);
    if (sameSlotSequence(previous[kind], collected)) continue;
    changed = true;
    Object.assign(next, { [kind]: collected });
  }
  return changed ? next : previous;
}

let appliedIcons: PluginSlotSnapshot["icons"] = [];
let openBatchDepth = 0;
let batchMaxHoldMs = 0;
let snapshotStale = false;
let notifyPending = false;
let batchFlushTimer: ReturnType<typeof setTimeout> | null = null;
let stagedLoadingPluginIds: ReadonlySet<string> | null = null;
let loadingPluginIds: ReadonlySet<string> | null = null;

function rebuildIfStale(): void {
  if (!snapshotStale) return;
  snapshotStale = false;
  const previous = snapshot;
  snapshot = buildSnapshot(previous);
  if (snapshot !== previous) notifyPending = true;
}

const drawnIcons = new WeakMap<PluginIconSlot, PluginIconSlot["component"]>();
function iconDrawnAsPlugin(icon: PluginIconSlot): PluginIconSlot["component"] {
  let drawn = drawnIcons.get(icon);
  if (drawn === undefined) {
    drawn = (props) =>
      createElement(
        PluginContext.Provider,
        { value: icon.pluginId },
        createElement(icon.component, props),
      );
    drawnIcons.set(icon, drawn);
  }
  return drawn;
}

function flushChange(): void {
  if (batchFlushTimer !== null) {
    clearTimeout(batchFlushTimer);
    batchFlushTimer = null;
  }
  rebuildIfStale();
  if (loadingPluginIds !== stagedLoadingPluginIds) {
    loadingPluginIds = stagedLoadingPluginIds;
    notifyPending = true;
  }
  if (snapshot.icons !== appliedIcons) {
    appliedIcons = snapshot.icons;
    const icons = new Map<string, PluginIconSlot>();
    for (const icon of snapshot.icons) {
      const previousIcon = icons.get(icon.name);
      if (previousIcon !== undefined) {
        console.warn(
          `plugin ${icon.pluginId}: icon "${icon.name}" ignored; already registered by plugin ${previousIcon.pluginId}`,
        );
      } else {
        icons.set(icon.name, icon);
      }
    }
    setAppIcons(
      new Map(
        [...icons].map(([name, icon]) => [
          name,
          {
            component: iconDrawnAsPlugin(icon),
            key: `${icon.pluginId}:${icon.generation}:${name}`,
          },
        ]),
      ),
    );
  }
  if (!notifyPending) return;
  notifyPending = false;
  for (const listener of listeners) listener();
}

function emitChange(): void {
  snapshotStale = true;
  scheduleFlush();
}

function scheduleFlush(): void {
  if (openBatchDepth === 0) {
    flushChange();
    return;
  }
  if (batchFlushTimer !== null) return;
  batchFlushTimer = setTimeout(() => {
    batchFlushTimer = null;
    flushChange();
  }, batchMaxHoldMs);
}

export function beginPluginSlotBatch(options: {
  maxHoldMs: number;
}): () => void {
  openBatchDepth += 1;
  batchMaxHoldMs =
    openBatchDepth === 1
      ? options.maxHoldMs
      : Math.min(batchMaxHoldMs, options.maxHoldMs);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    openBatchDepth = Math.max(0, openBatchDepth - 1);
    if (openBatchDepth === 0) flushChange();
  };
}

export function flushPluginSlotChanges(): void {
  flushChange();
}

export function getPluginAppContext(pluginId: string) {
  return registrationsByPluginId.get(pluginId)?.appContext;
}

export function setPluginSlotRegistrations(
  pluginId: string,
  registrations: PluginRegistrationSet,
): void {
  registrationsByPluginId.set(pluginId, registrations);
  const generation = (generationByPluginId.get(pluginId) ?? 0) + 1;
  generationByPluginId.set(pluginId, generation);
  flattenedByPluginId.set(
    pluginId,
    flattenRegistrations(pluginId, generation, registrations),
  );
  emitChange();
}

export function removePluginSlotRegistrations(pluginId: string): void {
  if (!registrationsByPluginId.delete(pluginId)) return;
  flattenedByPluginId.delete(pluginId);
  emitChange();
}

export function setLoadingPluginFrontends(pluginIds: readonly string[]): void {
  const current = stagedLoadingPluginIds;
  if (
    current !== null &&
    current.size === pluginIds.length &&
    pluginIds.every((pluginId) => current.has(pluginId))
  ) {
    return;
  }
  stagedLoadingPluginIds = new Set(pluginIds);
  scheduleFlush();
}

export function settleLoadingPluginFrontend(pluginId: string): void {
  if (stagedLoadingPluginIds?.has(pluginId) !== true) return;
  const next = new Set(stagedLoadingPluginIds);
  next.delete(pluginId);
  stagedLoadingPluginIds = next;
  scheduleFlush();
}

function getLoadingPluginIds(): ReadonlySet<string> | null {
  return loadingPluginIds;
}

export function useIsPluginFrontendSettled(): (pluginId: string) => boolean {
  const allSettled = usePluginFrontendsSettled();
  const loading = useSyncExternalStore(
    subscribePluginSlots,
    getLoadingPluginIds,
    getLoadingPluginIds,
  );
  return useMemo(
    () => (pluginId: string) =>
      allSettled || (loading !== null && !loading.has(pluginId)),
    [allSettled, loading],
  );
}

export function usePluginFrontendSettled(pluginId: string): boolean {
  return useIsPluginFrontendSettled()(pluginId);
}

export function subscribePluginSlots(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPluginSlotSnapshot(): PluginSlotSnapshot {
  rebuildIfStale();
  return snapshot;
}

export function usePluginSlots(): PluginSlotSnapshot {
  return useSyncExternalStore(subscribePluginSlots, getPluginSlotSnapshot);
}

export function usePluginSlotKind<K extends PluginSlotKind>(
  kind: K,
): PluginSlotSnapshot[K] {
  const getKind = useCallback(() => getPluginSlotSnapshot()[kind], [kind]);
  return useSyncExternalStore(subscribePluginSlots, getKind, getKind);
}

export function usePluginFrontendRegistered(pluginId: string): boolean {
  return useSyncExternalStore(subscribePluginSlots, () =>
    registrationsByPluginId.has(pluginId),
  );
}

let builtinPluginIds: ReadonlySet<string> = new Set();
const builtinPluginIdListeners = new Set<() => void>();

let officialMarketplacePluginIds: ReadonlySet<string> = new Set();
let bbPluginIds: ReadonlySet<string> = new Set();

function sameIds(left: ReadonlySet<string>, right: ReadonlySet<string>) {
  return left.size === right.size && [...left].every((id) => right.has(id));
}

function updateBbPluginIds(): void {
  const next = new Set([...builtinPluginIds, ...officialMarketplacePluginIds]);
  if (!sameIds(next, bbPluginIds)) bbPluginIds = next;
}

export function setBuiltinPluginIds(ids: Iterable<string>): void {
  const next = new Set(ids);
  if (sameIds(next, builtinPluginIds)) return;
  builtinPluginIds = next;
  updateBbPluginIds();
  for (const listener of builtinPluginIdListeners) listener();
}

export function setOfficialMarketplacePluginIds(ids: Iterable<string>): void {
  const next = new Set(ids);
  if (sameIds(next, officialMarketplacePluginIds)) return;
  officialMarketplacePluginIds = next;
  updateBbPluginIds();
  for (const listener of builtinPluginIdListeners) listener();
}

function subscribeBuiltinPluginIds(listener: () => void): () => void {
  builtinPluginIdListeners.add(listener);
  return () => {
    builtinPluginIdListeners.delete(listener);
  };
}

export function useBbPluginIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeBuiltinPluginIds,
    () => bbPluginIds,
    () => bbPluginIds,
  );
}

export function useBuiltinPluginIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeBuiltinPluginIds,
    () => builtinPluginIds,
    () => builtinPluginIds,
  );
}

export function resetPluginSlotStoreForTest(): void {
  setBuiltinPluginIds([]);
  setOfficialMarketplacePluginIds([]);
  registrationsByPluginId.clear();
  generationByPluginId.clear();
  flattenedByPluginId.clear();
  stagedLoadingPluginIds = null;
  openBatchDepth = 0;
  emitChange();
}
