import { useConversationOutline } from "@/lib/conversation-outline";
import { lazyComponent } from "./lazy-component";
import { useTimelineViewport } from "@/lib/timeline-viewport";
import { applicationLinkApprovals } from "./application-url";
import { appendQuoteToComposerDraft } from "@get-bb/plugin-sdk/internal/composer-handle";
import { isMacKeyboardPlatform, matchesAppShortcutKey } from "@bb/domain";
import { browserPlatform } from "./app-keybindings";
import { sliceUtf16Head } from "@bb/text-utils";
import { searchPickerOptions } from "@bb/fuzzy-match";
import {
  LazyPluginMarkdown,
  LazyPluginDiff,
  LazyPluginSourceCode,
} from "@/components/plugin/lazy-plugin-renderers";
import {
  ProviderIcon,
  useProviderIconLabel,
} from "@/components/plugin/ProviderIcon";
import { Icon } from "@bb/shared-ui/icon";
import type {
  ExperimentalInfoListRowProps,
  ExperimentalPanelTabIconProps,
  PluginSdkApp,
} from "@get-bb/plugin-sdk";
import { useSyncExternalStore } from "react";
import {
  usePluginBranches,
  usePluginCheckoutState,
} from "@/components/plugin/usePluginBranchPickerState";
import { useComposerRendererApi } from "@/components/promptbox/ComposerBox";
import {
  ComposerRoot,
  useComposerContributions,
} from "@/components/promptbox/composer-root";
import {
  useComposerCommandSearch,
  useComposerMentionSearch,
} from "@/components/promptbox/composer-search";
import { VoiceInputButton } from "@/components/promptbox/VoiceInputButton";
import { VoiceRecordingBar } from "@/components/promptbox/VoiceRecordingBar";
import { FailedVoiceRecordings } from "@/components/promptbox/FailedVoiceRecordings";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";
import { WideBlock } from "@/components/ui/wide-block";
import { ComposerMentionIcon } from "@/components/promptbox/mentions/PromptMentionIcon";
import {
  describePromptMention,
  promptMentionClipboardAttributes,
  readPromptMentionClipboard,
} from "@/components/promptbox/mentions/prompt-mention-pill";
import { PluginIcon } from "@/components/plugin/PluginIcon";
import {
  ThreadTitle as ThreadTitleText,
  useThreadTitleDisplayText,
} from "@/components/thread/ThreadTitleMentions";
import { LazyPluginThreadChat } from "@/components/plugin/LazyPluginThreadChat";
import {
  LazyImageLightbox,
  LazyPluginBranchPicker,
  LazyPluginFollowUpComposer,
  LazyPluginNewThreadComposer,
  LazyPluginPermissionModePicker,
  LazyPluginProviderModelPicker,
  LazyVoiceInputTextarea,
} from "@/components/plugin/lazy-sdk-components";
import { PluginThreadTitle } from "@/components/plugin/PluginThreadTitle";
import { ThreadStatusGlyph } from "@/components/thread/ThreadStatusGlyph";
import { PluginUrlLink } from "@/components/plugin/PluginUrlLink";
import { ExperimentalFileLink } from "@/components/plugin/ExperimentalFileLink";
import { ExperimentalFilePreview } from "@/components/plugin/ExperimentalFilePreview";
import { usePluginId } from "@/components/plugin/plugin-context";
import { useExperimentalCommandShortcut } from "@/lib/plugin-command-shortcut";
import { CollapsibleStackCard } from "@/components/promptbox/banner/CollapsibleStackCard";
import { usePluginThreadExtensionState } from "@/components/plugin/usePluginThreadExtensionState";
import { useQuestionFormHost } from "@/components/thread/user-questions/question-form-host-context";
import { definePluginApp } from "./plugin-app-definition";
import { useBbContext } from "./plugin-bb-context";
import {
  useBbNavigate,
  usePluginCanOpenFileExternally,
  useComposer,
  useComposers,
  useActiveComposer,
  useComposerView,
  useEnvironmentProviders,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  experimental_useRpcQuery,
  experimental_useRpcKeyedQuery,
  experimental_useRpcMutation,
  experimental_useRpcRefresh,
  useSdk,
  useSettings,
  experimental_useAppPanel,
  experimental_useFixedTabTarget,
  experimental_usePanelTabs,
} from "./plugin-sdk-hooks";
import { useProviders } from "./provider-directory-state";
import { useAppNavigationHost } from "./app-navigation-host";
import { useThreadRequests } from "./thread-requests";
import {
  useSidebarThreadActions,
  useSidebarThreadDraft,
  useSidebarThreadDraftIds,
  useSidebarThreadPullRequest,
  useSidebarThreadRowStatus,
  useSidebarThreadRowStatuses,
  useSidebarThreadShortcut,
  useSidebarThreads,
} from "./plugin-sidebar-hooks";
import { useSidebarSplitLayout } from "./plugin-split-layout";
import { useSidebarThreadSplit } from "./plugin-sidebar-split";
import { useThreadState } from "./thread-state";
import { useEnvironmentState } from "./environment-state";
import { useThreadStorageFilesState } from "./thread-storage-files-state";
import { useExperiment } from "./plugin-experiments";
import {
  experimental_PluginRpcCallError,
  experimental_THREAD_ACTION_GROUPS,
  experimental_MESSAGE_ACTION_GROUPS,
  experimental_THREAD_CONTEXT_SEGMENT_GROUPS,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
  experimental_threadDisplayTitle,
  experimental_machineIconName,
  experimental_matchFileName,
} from "@get-bb/plugin-sdk";
import { experimental_resolveThreadStatus } from "@get-bb/plugin-sdk/internal/thread-status";
import {
  parseMcpElicitation,
  validateMcpFormContent,
} from "@get-bb/plugin-sdk/internal/mcp-elicitation";
import {
  ThreadActionsContextMenu,
  ThreadActionsMenu,
} from "@/components/thread/ThreadActionsMenu";
import { useThreadActions } from "@/components/thread/ThreadActionsProvider";
import {
  useThreadActionEntries,
  useThreadActionRegistrationInfos,
} from "./thread-actions/thread-action-registry";
import { useCodeTheme } from "./plugin-code-theme";
import { copyToClipboard } from "./clipboard";
import { showMutationErrorToast } from "./mutation-errors";
import { saveFile } from "./save-file";
import {
  useSidebarNavigation,
  useSidebarNavigationSplit,
} from "./plugin-sidebar-navigation";
import { SidebarNavigationIcon } from "@/components/sidebar/SidebarNavigationModel";
import { InfoList } from "@/components/secondary-panel/info/info-list";
import { InfoListRow } from "@bb/shared-ui/info-list-row";
import { DetailRow } from "@/components/ui/detail-card";
import { ThreadContextCardRow } from "@/components/plugin/ThreadContextCardRow";
import { SurfaceInfoSection } from "@/components/plugin/ThreadContextCardSection";
import { ThreadInfo } from "@/components/secondary-panel/info/ThreadInfo";
import { ThreadInfoEnvironmentRows } from "@/components/secondary-panel/info/ThreadInfoSlots";
import { useThreadContextKind } from "@/components/plugin/thread-context-card-pane";
import { useTabVisible } from "@/components/secondary-panel/tab-visibility";
import { useServerChoices } from "@/hooks/useServerChoices";
import { getServerChoices } from "@/lib/server-choices";
import { ThreadRowMetadata } from "@/components/plugin/ThreadRowMetadata";

function PluginInfoListRow({
  onSelect,
  ...props
}: ExperimentalInfoListRowProps) {
  return (
    <InfoListRow
      {...props}
      target={onSelect === undefined ? null : { kind: "button", onSelect }}
    />
  );
}

function useArchiveEnvironmentThreads(): (
  environmentId: string,
) => Promise<void> {
  return useThreadActions().archiveEnvironmentThreads;
}

function PanelTabIcon({ tabKey }: ExperimentalPanelTabIconProps) {
  const { panel } = useAppNavigationHost();
  useSyncExternalStore(panel.subscribeTabs, panel.getTabs, panel.getTabs);
  return <>{panel.renderTabIcon(tabKey)}</>;
}

export const pluginSdkAppImplementation = {
  experimental_getApplicationLinkApprovals: applicationLinkApprovals.list,
  experimental_revokeApplicationLinkApproval: applicationLinkApprovals.revoke,
  definePluginApp,
  experimental_Icon: Icon,
  experimental_ProviderIcon: ProviderIcon,
  useBbContext,
  experimental_usePluginId: usePluginId,
  experimental_useQuestionFormHost: useQuestionFormHost,
  useBbNavigate,
  experimental_useThreadRequests: useThreadRequests,
  experimental_useCanOpenFileExternally: usePluginCanOpenFileExternally,
  experimental_useTabVisible: useTabVisible,
  experimental_useServers: useServerChoices,
  experimental_hasServers: () => getServerChoices() !== null,
  experimental_useAppPanel,
  experimental_useFixedTabTarget,
  experimental_usePanelTabs,
  experimental_PanelTabIcon: PanelTabIcon,
  useComposer,
  useComposers,
  experimental_useActiveComposer: useActiveComposer,
  experimental_useComposerRenderer: useComposerRendererApi,
  experimental_useThreadTitleDisplayText: useThreadTitleDisplayText,
  experimental_useComposerContributions: useComposerContributions,
  experimental_useComposerMentionSearch: useComposerMentionSearch,
  experimental_useComposerCommandSearch: useComposerCommandSearch,
  experimental_ComposerRoot: ComposerRoot,
  experimental_VoiceInputButton: VoiceInputButton,
  experimental_VoiceRecordingBar: VoiceRecordingBar,
  experimental_FailedVoiceRecordings: FailedVoiceRecordings,
  experimental_ShortcutHint: AppCommandShortcutHint,
  experimental_useCommandShortcut: useExperimentalCommandShortcut,
  experimental_matchesShortcutKey: (event, key) =>
    matchesAppShortcutKey(event, key, isMacKeyboardPlatform(browserPlatform())),
  experimental_sliceUtf16Head: sliceUtf16Head,
  experimental_searchPickerOptions: searchPickerOptions,
  experimental_ImageLightbox: LazyImageLightbox,
  experimental_PromptMentionIcon: ComposerMentionIcon,
  experimental_describePromptMention: describePromptMention,
  experimental_promptMentionClipboardAttributes:
    promptMentionClipboardAttributes,
  experimental_readPromptMentionClipboard: readPromptMentionClipboard,
  experimental_PluginIcon: PluginIcon,
  experimental_WideBlock: WideBlock,
  experimental_ThreadTitleText: ThreadTitleText,
  useComposerView,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  experimental_useRpcQuery,
  experimental_useRpcKeyedQuery,
  experimental_useRpcMutation,
  experimental_useRpcRefresh,
  useSettings,
  ThreadChat: LazyPluginThreadChat,
  Markdown: LazyPluginMarkdown,
  experimental_FileLink: ExperimentalFileLink,
  UrlLink: PluginUrlLink,
  experimental_NewThreadComposer: LazyPluginNewThreadComposer,
  experimental_FollowUpComposer: LazyPluginFollowUpComposer,
  experimental_VoiceInputTextarea: LazyVoiceInputTextarea,
  experimental_ProviderModelPicker: LazyPluginProviderModelPicker,
  experimental_PermissionModePicker: LazyPluginPermissionModePicker,
  experimental_BranchPicker: LazyPluginBranchPicker,
  experimental_useBranches: usePluginBranches,
  experimental_useCheckoutState: usePluginCheckoutState,
  experimental_SourceCode: LazyPluginSourceCode,
  experimental_FilePreview: ExperimentalFilePreview,
  experimental_Diff: LazyPluginDiff,
  experimental_InfoSection: SurfaceInfoSection,
  experimental_ThreadInfo: ThreadInfo,
  experimental_ThreadInfoEnvironmentRows: ThreadInfoEnvironmentRows,
  experimental_CollapsibleStackCard: CollapsibleStackCard,
  experimental_ThreadRowMetadata: ThreadRowMetadata,
  experimental_DetailRow: DetailRow,
  experimental_ThreadContextCardRow: ThreadContextCardRow,
  experimental_InfoList: InfoList,
  experimental_lazy: lazyComponent,
  experimental_InfoListRow: PluginInfoListRow,
  experimental_useSidebarThreads: useSidebarThreads,
  experimental_useThread: useThreadState,
  experimental_useConversationOutline: useConversationOutline,
  experimental_useTimelineViewport: useTimelineViewport,
  experimental_useEnvironment: useEnvironmentState,
  experimental_useThreadStorageFiles: useThreadStorageFilesState,
  experimental_useSidebarThreadActions: useSidebarThreadActions,
  experimental_useThreadActions: useThreadActionEntries,
  experimental_useArchiveEnvironmentThreads: useArchiveEnvironmentThreads,
  experimental_useThreadActionRegistrations: useThreadActionRegistrationInfos,
  experimental_ThreadActionsMenu: ThreadActionsMenu,
  experimental_ThreadActionsContextMenu: ThreadActionsContextMenu,
  experimental_PluginRpcCallError,
  experimental_THREAD_ACTION_GROUPS,
  experimental_MESSAGE_ACTION_GROUPS,
  experimental_THREAD_CONTEXT_SEGMENT_GROUPS,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
  experimental_useSidebarThreadSplit: useSidebarThreadSplit,
  experimental_useExperiment: useExperiment,
  experimental_useProviderIconLabel: useProviderIconLabel,
  experimental_useThreadExtensionState: usePluginThreadExtensionState,
  experimental_useSidebarNavigation: useSidebarNavigation,
  experimental_useSidebarNavigationSplit: useSidebarNavigationSplit,
  experimental_SidebarNavigationIcon: SidebarNavigationIcon,
  useSidebarThreadDraft,
  useSidebarThreadDraftIds,
  useSidebarThreadRowStatus,
  useSidebarThreadRowStatuses,
  useSidebarSplitLayout,
  useSidebarThreadShortcut,
  ThreadTitle: PluginThreadTitle,
  experimental_ThreadStatusGlyph: ThreadStatusGlyph,
  experimental_resolveThreadStatus,
  experimental_parseMcpElicitation: parseMcpElicitation,
  experimental_validateMcpFormContent: validateMcpFormContent,
  experimental_threadDisplayTitle,
  experimental_machineIconName,
  experimental_matchFileName,
  useEnvironmentProviders,
  useSdk,
  experimental_useProviders: useProviders,
  experimental_useCodeTheme: useCodeTheme,
  experimental_copyToClipboard: copyToClipboard,
  experimental_appendQuoteToDraft: appendQuoteToComposerDraft,
  experimental_showErrorToast: showMutationErrorToast,
  experimental_saveFile: saveFile,
} satisfies PluginSdkApp;

export const retiredPluginSdkAppMembers = {
  experimental_useSidebarThreadPullRequest: useSidebarThreadPullRequest,
  experimental_useThreadContextKind: useThreadContextKind,
};
