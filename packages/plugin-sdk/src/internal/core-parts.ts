import {
  experimental_copyToClipboard,
  experimental_getApplicationLinkApprovals,
  experimental_hasServers,
  experimental_revokeApplicationLinkApproval,
  experimental_saveFile,
  experimental_showErrorToast,
  ThreadTitle,
  UrlLink,
  experimental_BranchPicker,
  experimental_CollapsibleStackCard,
  experimental_ComposerRoot,
  experimental_DetailRow,
  experimental_Diff,
  experimental_FailedVoiceRecordings,
  experimental_FileLink,
  experimental_FilePreview,
  experimental_FollowUpComposer,
  experimental_Icon,
  experimental_ImageLightbox,
  experimental_InfoList,
  experimental_InfoListRow,
  experimental_InfoSection,
  experimental_NewThreadComposer,
  experimental_PanelTabIcon,
  experimental_PermissionModePicker,
  experimental_PluginIcon,
  experimental_PromptMentionIcon,
  experimental_ProviderIcon,
  experimental_ProviderModelPicker,
  experimental_ShortcutHint,
  experimental_SidebarNavigationIcon,
  experimental_SourceCode,
  experimental_ThreadActionsContextMenu,
  experimental_ThreadActionsMenu,
  experimental_ThreadContextCardRow,
  experimental_ThreadInfo,
  experimental_ThreadInfoEnvironmentRows,
  experimental_ThreadRowMetadata,
  experimental_ThreadStatusGlyph,
  experimental_ThreadTitleText,
  experimental_VoiceInputButton,
  experimental_VoiceInputTextarea,
  experimental_VoiceRecordingBar,
  experimental_WideBlock,
  Markdown as NativeMarkdown,
  ThreadChat as NativeThreadChat,
  experimental_useActiveComposer,
  experimental_useAppPanel,
  experimental_useBranches,
  experimental_useCanOpenFileExternally,
  experimental_useCheckoutState,
  experimental_useCodeTheme,
  experimental_useCommandShortcut,
  experimental_useComposerCommandSearch,
  experimental_useComposerContributions,
  experimental_useComposerMentionSearch,
  experimental_useComposerRenderer,
  experimental_useConversationOutline,
  experimental_useEnvironment,
  experimental_useFixedTabTarget,
  experimental_usePanelTabs,
  experimental_usePluginId,
  experimental_useProviderIconLabel,
  experimental_useQuestionFormHost,
  experimental_useServers,
  experimental_useSidebarNavigation,
  experimental_useSidebarNavigationSplit,
  experimental_useSidebarThreadSplit,
  experimental_useSidebarThreads,
  experimental_useTabVisible,
  experimental_useThreadActionRegistrations,
  experimental_useThreadActions,
  experimental_useThreadExtensionState,
  experimental_useThreadStorageFiles,
  experimental_useThreadTitleDisplayText,
  experimental_useTimelineViewport,
  useEnvironmentProviders,
  useRealtimeConnectionState,
  useSettings,
  useSidebarSplitLayout,
  useSidebarThreadDraft,
  useSidebarThreadDraftIds,
  useSidebarThreadRowStatus,
  useSidebarThreadRowStatuses,
  useSidebarThreadShortcut,
  useBbContext as useNativeContext,
  useComposer as useNativeComposer,
  useComposers as useNativeComposers,
  type ExperimentalEnvironment,
  type ExperimentalFixedTabTargetState,
  type ExperimentalThreadStorageFile,
  type ExperimentalThreadStorageFilesOptions,
  type JsonValue,
} from "@get-bb/plugin-sdk/app";
import {
  createElement,
  useMemo,
  type ComponentType,
  type ReactElement,
} from "react";
import { composerApi } from "./composer-api.js";
import type { ComposerApi } from "./graph-types.js";
import {
  nativeSidebarOptions,
  nativeTab,
  nativeTarget,
  snapshotOf,
  type BbContext,
  type ComposerContributions,
  type FixedTabReference,
  type LiveFileTarget,
  type SidebarThreadsOptions,
  type SidebarThreadsState,
  type Snapshot,
  type TabTargetReference,
  nativeChatActions,
  nativeContextMenu,
  nativeDiff,
  nativeFileLink,
  nativeMarkdown,
  type DiffProps,
  type FileLinkProps,
  type FilePreviewProps,
  type MarkdownProps,
  type ThreadActionsContextMenuProps,
  type ThreadChatProps,
  type ThreadRowMetadataLineProps,
} from "./plain-names.js";

export function useComposer(): ComposerApi {
  return composerApi(useNativeComposer());
}
export function useComposers(): readonly ComposerApi[] {
  const all = useNativeComposers();
  return useMemo(() => all.map(composerApi), [all]);
}
export function useActiveComposer(): ComposerApi | null {
  const native = experimental_useActiveComposer();
  return native && composerApi(native);
}
export function useComposerContributions(): ComposerContributions {
  return experimental_useComposerContributions() as unknown as ComposerContributions;
}
export function useBbContext(): BbContext {
  return useNativeContext() as unknown as BbContext;
}
export function useCanOpenFileExternally(target: LiveFileTarget): boolean {
  return experimental_useCanOpenFileExternally(nativeTarget(target));
}
export function useEnvironment(
  environmentId: string,
): Snapshot<ExperimentalEnvironment> {
  return snapshotOf(experimental_useEnvironment(environmentId), "environment");
}
export function useThreadStorageFiles(
  threadId: string,
  options?: ExperimentalThreadStorageFilesOptions,
): Snapshot<readonly ExperimentalThreadStorageFile[]> {
  return snapshotOf(
    experimental_useThreadStorageFiles(threadId, options),
    "files",
  );
}
export function useSidebarThreads(
  options?: SidebarThreadsOptions,
): SidebarThreadsState {
  return experimental_useSidebarThreads(
    options && nativeSidebarOptions(options),
  ) as unknown as SidebarThreadsState;
}
export function useFixedTabTarget<Target extends JsonValue>(
  tab: TabTargetReference<Target> | FixedTabReference<Target>,
): ExperimentalFixedTabTargetState<Target> | null {
  return experimental_useFixedTabTarget<Target>(nativeTab(tab));
}

export function Markdown(props: MarkdownProps): ReactElement {
  return createElement(NativeMarkdown, nativeMarkdown(props));
}
export function Diff(props: DiffProps): ReactElement {
  return createElement(experimental_Diff, nativeDiff(props));
}
export function FileLink(props: FileLinkProps): ReactElement {
  return createElement(experimental_FileLink, nativeFileLink(props));
}
export function FilePreview({
  target,
  ...props
}: FilePreviewProps): ReactElement {
  return createElement(experimental_FilePreview, {
    ...props,
    target: nativeTarget(target),
  });
}
export function ThreadActionsContextMenu(
  props: ThreadActionsContextMenuProps,
): ReactElement {
  return createElement(
    experimental_ThreadActionsContextMenu,
    nativeContextMenu(props),
  );
}
export function ThreadChat({
  messageActions,
  ...props
}: ThreadChatProps): ReactElement {
  const experimental_messageActions = useMemo(
    () => nativeChatActions(messageActions),
    [messageActions],
  );
  return createElement(NativeThreadChat, {
    ...props,
    experimental_messageActions,
  });
}
export function ThreadRowMetadata(
  props: ThreadRowMetadataLineProps,
): ReactElement {
  return createElement(
    experimental_ThreadRowMetadata as unknown as ComponentType<ThreadRowMetadataLineProps>,
    props,
  );
}

/**
 * bb's own components and hooks, by service. They run as the plugin that uses
 * them. The contracts of `@get-bb/plugin` take their types from here.
 */
export const coreParts = {
  composer: {
    /** The composer that this component belongs to: the one it is shown in, or the one of the thread or page around it. The component renders again when a value it read changes. */
    useCurrent: useComposer,
    /** The composer that the person is using, or null. */
    useActive: useActiveComposer,
    /** Every composer on the page. */
    useAll: useComposers,
    /** The box for a new thread, with its pickers. */
    NewThreadComposer: experimental_NewThreadComposer,
    /** The box for a reply in a thread. */
    FollowUpComposer: experimental_FollowUpComposer,
    /** A picker for a provider and its model. */
    ProviderModelPicker: experimental_ProviderModelPicker,
    /** A picker for what an agent may do. */
    PermissionModePicker: experimental_PermissionModePicker,
    /** A picker for a branch. */
    BranchPicker: experimental_BranchPicker,
    /** A text field that also takes voice input. */
    VoiceInputTextarea: experimental_VoiceInputTextarea,
  },
  "composer/view": {
    /** The draft, sending, voice input and attachments of the composer that you draw. */
    useBox: experimental_useComposerRenderer,
    /** What other plugins add to this composer. */
    useContributions: useComposerContributions,
    /** Suggestions after an @. */
    useMentionSearch: experimental_useComposerMentionSearch,
    /** Suggestions after a slash. */
    useCommandSearch: experimental_useComposerCommandSearch,
    /** The frame of a composer that you draw. */
    ComposerRoot: experimental_ComposerRoot,
    /** The button that starts voice input. */
    VoiceInputButton: experimental_VoiceInputButton,
    /** What shows while a person records. */
    VoiceRecordingBar: experimental_VoiceRecordingBar,
    /** Recordings that could not be turned into text, to try again. */
    FailedVoiceRecordings: experimental_FailedVoiceRecordings,
    /** The icon of a mention. */
    PromptMentionIcon: experimental_PromptMentionIcon,
  },
  workspace: {
    /** Open, close and switch the tabs of the side panel next to this component. */
    usePanel: experimental_useAppPanel,
    /** The tabs of the side panel, with the one that shows. */
    usePanelTabs: experimental_usePanelTabs,
    /** What a fixed tab was asked to show, or null. */
    useTabTarget: useFixedTabTarget,
    /** Whether the tab around this component is showing. */
    useTabVisible: experimental_useTabVisible,
    /** The project, thread and page that this component is shown in. */
    usePlace: useBbContext,
    /** The panes on the screen, with their place and size. */
    useSplitLayout: useSidebarSplitLayout,
    /** The branches of a project on a machine. */
    useBranches: experimental_useBranches,
    /** What is checked out in a project's folder on a machine. */
    useCheckout: experimental_useCheckoutState,
    /** An environment, with the label and the machine that bb shows for it. */
    useEnvironment,
    /** The kinds of environments that a person can pick. */
    useEnvironmentProviders,
    /** The icon of a tab in the side panel. */
    PanelTabIcon: experimental_PanelTabIcon,
  },
  navigate: {
    /** Whether this device can open the file in an app outside bb. */
    useCanOpenFile: useCanOpenFileExternally,
  },
  "threads/view": {
    /** The threads, projects and sections of the sidebar. Renders again when they change. */
    useSidebar: useSidebarThreads,
    /** The outline of a thread: its messages with their place in the timeline. */
    useOutline: experimental_useConversationOutline,
    /** The files in a thread's storage. */
    useStorageFiles: useThreadStorageFiles,
    /** What this plugin's own provider last saved in a thread, by kind. */
    useExtensionState: experimental_useThreadExtensionState,
    /** The entries of a thread's menu, ready to run. */
    useActions: experimental_useThreadActions,
    /** Every thread action with its title and icon, without a thread. */
    useActionList: experimental_useThreadActionRegistrations,
    /** What plugins show as the status of one thread's row. */
    useRowStatus: useSidebarThreadRowStatus,
    /** What plugins show as the status of every row, by thread ID. */
    useRowStatuses: useSidebarThreadRowStatuses,
    /** Whether a thread has text that was not sent. */
    useDraft: useSidebarThreadDraft,
    /** The threads that have text that was not sent. */
    useDraftIds: useSidebarThreadDraftIds,
    /** The key that opens a thread, or null. */
    useShortcut: useSidebarThreadShortcut,
    /** Handlers that let a person drag a thread's row into a split. */
    useSplitDrag: experimental_useSidebarThreadSplit,
    /** A thread's title with its mentions as text. */
    useTitleText: experimental_useThreadTitleDisplayText,
    /** Which messages of the timeline around this component are in view. */
    useViewport: experimental_useTimelineViewport,
    /** The keys and the density of the question card around this component. */
    useQuestionForm: experimental_useQuestionFormHost,
    /** A thread's conversation, with or without its message box. */
    ThreadChat,
    /** What bb shows in the Info tab of a thread. */
    ThreadInfo: experimental_ThreadInfo,
    /** The rows about a thread's environment. */
    ThreadInfoEnvironmentRows: experimental_ThreadInfoEnvironmentRows,
    /** A thread's menu, behind a button. */
    ThreadActionsMenu: experimental_ThreadActionsMenu,
    /** A thread's menu, on a right click of the children or a long press. */
    ThreadActionsContextMenu,
    /** What plugins show on a thread's row in a list. */
    ThreadRowMetadata,
    /** A block in a message that is wider than the text. */
    WideBlock: experimental_WideBlock,
    /** A thread's title, as bb shows it. */
    ThreadTitle,
    /** A title with its mentions drawn. */
    ThreadTitleText: experimental_ThreadTitleText,
    /** The dot or icon that shows a thread's status. */
    ThreadStatusGlyph: experimental_ThreadStatusGlyph,
    /** A row of the card above the composer. */
    ThreadContextCardRow: experimental_ThreadContextCardRow,
  },
  shell: {
    /** The entries of the navigation, for a plugin that draws it. */
    useNavigation: experimental_useSidebarNavigation,
    /** Handlers that let a person drag a navigation entry into a split. */
    useNavigationSplit: experimental_useSidebarNavigationSplit,
    /** The keys of one of this plugin's commands, or null. */
    useShortcut: experimental_useCommandShortcut,
    /** Whether bb is connected to its server. */
    useConnection: useRealtimeConnectionState,
    /** The servers that a person can switch between, in the desktop and mobile apps. */
    useServers: experimental_useServers,
    /** This plugin's own settings. */
    useSettings,
    /** This plugin's ID. */
    usePluginId: experimental_usePluginId,
    /** The icon of a navigation entry. */
    SidebarNavigationIcon: experimental_SidebarNavigationIcon,
    /** The keys of a shortcut, as this device writes them. */
    ShortcutHint: experimental_ShortcutHint,
  },
  ui: {
    /** The name of a provider and its model, for a screen reader. */
    useProviderLabel: experimental_useProviderIconLabel,
    /** The colors for code. */
    useCodeTheme: experimental_useCodeTheme,
    /** Text as bb shows it in a message, with its links, code and typography. */
    Markdown,
    /** A diff, drawn by the diff viewer that the person picked. */
    Diff,
    /** Code, drawn by the code viewer that the person picked. */
    SourceCode: experimental_SourceCode,
    /** A file as bb shows it in a panel. */
    FilePreview,
    /** A link to a file that opens in bb. */
    FileLink,
    /** A link to a web page that opens where the person wants. */
    UrlLink,
    /** A large view of images. */
    ImageLightbox: experimental_ImageLightbox,
    /** One of bb's icons, by name. */
    Icon: experimental_Icon,
    /** The icon of a provider or a model. */
    ProviderIcon: experimental_ProviderIcon,
    /** The icon of a plugin. */
    PluginIcon: experimental_PluginIcon,
    /** A list in the Info tab, with a button for more. */
    InfoList: experimental_InfoList,
    /** One row of that list. */
    InfoListRow: experimental_InfoListRow,
    /** A section of the Info tab, with a heading. */
    InfoSection: experimental_InfoSection,
    /** A label with a value. */
    DetailRow: experimental_DetailRow,
    /** A card above the composer that folds. */
    CollapsibleStackCard: experimental_CollapsibleStackCard,
  },
};
export type CoreParts = typeof coreParts;

/** Calls of bb's app services that ask the device that the app runs on. */
export const coreCalls = {
  device: {
    /** Copy text, rich text or an image. Resolves to false when the device refused. */
    copyToClipboard: experimental_copyToClipboard,
    /** Save a file, as bb's own downloads do. */
    saveFile: experimental_saveFile,
    /** Show an error the way bb does, with its message or with `fallbackMessage`. */
    showErrorToast: experimental_showErrorToast,
  },
  navigate: {
    /** The schemes of apps that a person lets links open on this device. */
    linkApprovals: experimental_getApplicationLinkApprovals,
    /** Take one of them back, or all of them with null. */
    revokeLinkApproval: experimental_revokeApplicationLinkApproval,
  },
  shell: {
    /** Whether a person can switch between servers, so in the desktop and mobile apps. */
    hasServers: experimental_hasServers,
  },
};
export type CoreCalls = typeof coreCalls;
