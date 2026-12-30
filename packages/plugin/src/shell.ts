import type { CoreCalls } from "@get-bb/plugin-sdk/internal/core-parts";
import type * as Core from "@get-bb/plugin-sdk/internal/graph-types";
import type { Local, NativeSlot, Service } from "./contract.js";
import { declare, type PartNames, type PartsOf } from "./core.js";

type Entry<K extends keyof Core.SlotRegistrations> = NativeSlot<
  (entry: Core.SlotRegistrations[K]) => void
>;

type Calls<Api> = { readonly [K in keyof Api]: Local<Api[K]> };
type ProviderIcon = Core.SlotRegistrations["@bb/providerIcon"];
type AgentPresentation = Omit<ProviderIcon, "providerKind"> & {
  /** Fold runs of reasoning and tools into one disclosure. Use a flat
   * completed turn display to keep notices between runs visible. */
  activity?: "compact";
  message?: import("react").ComponentType<Core.AgentMessageProps>;
  importedContent?: import("react").ComponentType<Core.ImportedMessageProps>;
  timelineFooter?: import("react").ComponentType<{ threadId: string }>;
};

type ShellMembers = Calls<CoreCalls["shell"]> & {
  /** A page with an entry in the navigation. */
  readonly navPanel: Entry<"@bb/navigation">;
  readonly settingsSection: Entry<"@bb/settingsSection">;
  readonly homepageSection: Entry<"@bb/homepageSection">;
  readonly tab: Entry<"@bb/tab">;
  readonly appOverlay: Entry<"@bb/appOverlay">;
  readonly command: Entry<"@bb/command">;
  readonly fileOpener: Entry<"@bb/fileOpener">;
  readonly codeFenceRenderer: Entry<"@bb/codeFenceRenderer">;
  readonly diffRenderer: Entry<"@bb/diffRenderer">;
  readonly sourceCodeRenderer: Entry<"@bb/sourceCodeRenderer">;
  /** Draw terminals. The user picks which plugin does. */
  readonly terminalRenderer: Entry<"@bb/terminalRenderer">;
  readonly browserToolbarAction: Entry<"@bb/browserToolbarAction">;
  readonly sidebarNavigation: Entry<"@bb/sidebarNavigation">;
  readonly sidebarFooter: NativeSlot<{
    (
      entry: import("@get-bb/plugin-sdk").ExperimentalSidebarFooterDisclosureRegistration,
    ): Core.SidebarFooterController;
    (entry: Core.SidebarFooterAction): void;
  }>;
  readonly icon: Entry<"@bb/icon">;
  readonly providerIcon: NativeSlot<
    (entry: Omit<ProviderIcon, "threadHeader">) => void
  >;
  readonly agentPresentation: NativeSlot<(entry: AgentPresentation) => void>;
  readonly environmentProviderInputs: Entry<"@bb/environmentProviderInputs">;
  readonly machineProviderInputs: Entry<"@bb/machineProviderInputs">;
};
/** The app's frame: pages, settings, commands and renderers. */
export const Shell = declare(
  "shell",
  {
    navPanel: "slot",
    settingsSection: "slot",
    homepageSection: "slot",
    tab: "slot",
    appOverlay: "slot",
    command: "slot",
    fileOpener: "slot",
    codeFenceRenderer: "slot",
    diffRenderer: "slot",
    sourceCodeRenderer: "slot",
    terminalRenderer: "slot",
    browserToolbarAction: "slot",
    sidebarNavigation: "slot",
    sidebarFooter: "slot",
    icon: "slot",
    providerIcon: "slot",
    agentPresentation: "slot",
    environmentProviderInputs: "slot",
    machineProviderInputs: "slot",
    ...({
      SidebarNavigationIcon: "component",
      ShortcutHint: "component",
      useNavigation: "reactHook",
      useNavigationSplit: "reactHook",
      useShortcut: "reactHook",
      useConnection: "reactHook",
      useServers: "reactHook",
      useSettings: "reactHook",
      usePluginId: "reactHook",
    } satisfies PartNames<"shell">),
  },
  "app",
) as unknown as Service<"shell", ShellMembers, "app"> & PartsOf<"shell">;

type ThreadsViewMembers = Calls<Core.ThreadRequests> & {
  readonly action: NativeSlot<
    <Data = undefined>(entry: Core.ThreadActionRegistration<Data>) => void
  >;
  readonly messageAction: NativeSlot<
    <Data = undefined>(entry: Core.MessageActionRegistration<Data>) => void
  >;
  readonly rowMetadata: NativeSlot<
    <Data = undefined>(entry: Core.ThreadRowMetadataRegistration<Data>) => void
  >;
  readonly messageDirective: Entry<"@bb/messageDirective">;
  readonly messageMetadata: Entry<"@bb/messageMetadata">;
  readonly infoRow: Entry<"@bb/threadInfoRow">;
  readonly infoSection: Entry<"@bb/threadInfoSection">;
  readonly contextItem: Entry<"@bb/threadContextItem">;
  readonly headerRow: Entry<"@bb/threadHeaderRow">;
  readonly headerTitle: Entry<"@bb/threadHeaderTitle">;
  readonly rail: Entry<"@bb/threadRail">;
  readonly railOutline: Entry<"@bb/threadRailOutline">;
  readonly timelineRenderer: Entry<"@bb/timelineRenderer">;
  /** Replace the thread list. The user picks which one is shown. */
  readonly list: Entry<"@bb/threadList">;
};
/** The thread page: its header, timeline, messages, actions and side panels. Also bb's own Archive and Delete. */
export const ThreadsView = declare(
  "threads/view",
  {
    action: "slot",
    messageAction: "slot",
    rowMetadata: "slot",
    messageDirective: "slot",
    messageMetadata: "slot",
    infoRow: "slot",
    infoSection: "slot",
    contextItem: "slot",
    headerRow: "slot",
    headerTitle: "slot",
    rail: "slot",
    railOutline: "slot",
    timelineRenderer: "slot",
    list: "slot",
    ...({
      ThreadChat: "component",
      ThreadInfo: "component",
      ThreadInfoEnvironmentRows: "component",
      ThreadActionsMenu: "component",
      ThreadActionsContextMenu: "component",
      ThreadRowMetadata: "component",
      WideBlock: "component",
      ThreadTitle: "component",
      ThreadTitleText: "component",
      ThreadStatusGlyph: "component",
      ThreadContextCardRow: "component",
      useSidebar: "reactHook",
      useOutline: "reactHook",
      useStorageFiles: "reactHook",
      useExtensionState: "reactHook",
      useActions: "reactHook",
      useActionList: "reactHook",
      useRowStatus: "reactHook",
      useRowStatuses: "reactHook",
      useDraft: "reactHook",
      useDraftIds: "reactHook",
      useShortcut: "reactHook",
      useSplitDrag: "reactHook",
      useTitleText: "reactHook",
      useViewport: "reactHook",
      useQuestionForm: "reactHook",
    } satisfies PartNames<"threads/view">),
  },
  "app",
) as unknown as Service<"threads/view", ThreadsViewMembers, "app"> &
  PartsOf<"threads/view">;

type ComposerMembers = Calls<Core.Composer> & {
  readonly customization: Entry<"@bb/composerCustomization">;
  readonly command: Entry<"@bb/composerCommand">;
  /** Replace the composer. The user picks which one is shown. */
  readonly renderer: Entry<"@bb/composerRenderer">;
};
/** The message box: open it, write in it and add to it. */
export const Composer = declare(
  "composer",
  {
    customization: "slot",
    command: "slot",
    renderer: "slot",
    ...({
      NewThreadComposer: "component",
      FollowUpComposer: "component",
      ProviderModelPicker: "component",
      PermissionModePicker: "component",
      BranchPicker: "component",
      VoiceInputTextarea: "component",
      useCurrent: "reactHook",
      useActive: "reactHook",
      useAll: "reactHook",
    } satisfies PartNames<"composer">),
  },
  "app",
) as unknown as Service<"composer", ComposerMembers, "app"> &
  PartsOf<"composer">;

/** What a plugin needs to draw a composer of its own, for `composer.renderer`. */
export const ComposerView = declare(
  "composer/view",
  {
    ComposerRoot: "component",
    VoiceInputButton: "component",
    VoiceRecordingBar: "component",
    FailedVoiceRecordings: "component",
    PromptMentionIcon: "component",
    useBox: "reactHook",
    useContributions: "reactHook",
    useMentionSearch: "reactHook",
    useCommandSearch: "reactHook",
  } satisfies PartNames<"composer/view">,
  "app",
) as unknown as Service<"composer/view", {}, "app"> & PartsOf<"composer/view">;

/** Move around the app. */
export const Navigate = declare(
  "navigate",
  { useCanOpenFile: "reactHook" } satisfies PartNames<"navigate">,
  "app",
) as unknown as Service<
  "navigate",
  Calls<Core.Navigation & CoreCalls["navigate"]>,
  "app"
> &
  PartsOf<"navigate">;

/** bb's look: what a plugin draws with to fit in. */
export const Ui = declare(
  "ui",
  {
    Markdown: "component",
    Diff: "component",
    SourceCode: "component",
    FilePreview: "component",
    FileLink: "component",
    UrlLink: "component",
    ImageLightbox: "component",
    Icon: "component",
    ProviderIcon: "component",
    PluginIcon: "component",
    InfoList: "component",
    InfoListRow: "component",
    InfoSection: "component",
    DetailRow: "component",
    CollapsibleStackCard: "component",
    useProviderLabel: "reactHook",
    useCodeTheme: "reactHook",
  } satisfies PartNames<"ui">,
  "app",
) as unknown as Service<"ui", {}, "app"> & PartsOf<"ui">;

/** The device that the app runs on: its clipboard, its files and bb's error messages. */
export const Device = declare("device", {}, "app") as unknown as Service<
  "device",
  Calls<CoreCalls["device"]>,
  "app"
>;
