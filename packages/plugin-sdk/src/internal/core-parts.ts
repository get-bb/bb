import {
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
import { useMemo } from "react";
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
  },
  ui: {
    /** The name of a provider and its model, for a screen reader. */
    useProviderLabel: experimental_useProviderIconLabel,
    /** The colors for code. */
    useCodeTheme: experimental_useCodeTheme,
  },
};
export type CoreParts = typeof coreParts;
