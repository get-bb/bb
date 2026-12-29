import {
  Markdown as NativeMarkdown,
  ThreadChat as NativeThreadChat,
  experimental_Diff,
  experimental_FileLink,
  experimental_FilePreview,
  experimental_ThreadActionsContextMenu,
  experimental_ThreadRowMetadata,
  experimental_useCanOpenFileExternally,
  experimental_useComposerContributions,
  experimental_useEnvironment,
  experimental_useFixedTabTarget,
  experimental_useSidebarThreads,
  experimental_useThreadStorageFiles,
  useBbContext as useNativeContext,
  type ExperimentalEnvironment,
  type ExperimentalFixedTabTargetState,
  type ExperimentalThreadStorageFile,
  type ExperimentalThreadStorageFilesOptions,
  type JsonValue,
} from "@get-bb/plugin-sdk/app";
import {
  nativeChatActions,
  nativeContextMenu,
  nativeDiff,
  nativeFileLink,
  nativeMarkdown,
  nativeSidebarOptions,
  nativeTab,
  nativeTarget,
  snapshotOf,
  type BbContext,
  type ComposerContributions,
  type DiffProps,
  type FileLinkProps,
  type FilePreviewProps,
  type FixedTabReference,
  type LiveFileTarget,
  type MarkdownProps,
  type SidebarThreadsOptions,
  type SidebarThreadsState,
  type Snapshot,
  type TabTargetReference,
  type ThreadActionsContextMenuProps,
  type ThreadChatProps,
  type ThreadRowMetadataLineProps,
} from "@get-bb/plugin-sdk/internal/plain-names";
import {
  createElement,
  useMemo,
  type ComponentType,
  type ReactElement,
} from "react";

/** Text as bb shows it in a message, with its links, code and typography. */
export function Markdown(props: MarkdownProps): ReactElement {
  return createElement(NativeMarkdown, nativeMarkdown(props));
}
/** A diff, drawn by the diff viewer that the person picked. */
export function Diff(props: DiffProps): ReactElement {
  return createElement(experimental_Diff, nativeDiff(props));
}
/** A link to a file that opens in bb. */
export function FileLink(props: FileLinkProps): ReactElement {
  return createElement(experimental_FileLink, nativeFileLink(props));
}
/** A file as bb shows it in a panel. */
export function FilePreview({
  target,
  ...props
}: FilePreviewProps): ReactElement {
  return createElement(experimental_FilePreview, {
    ...props,
    target: nativeTarget(target),
  });
}
/** bb's thread menu, on a right click of the children or a long press. */
export function ThreadActionsContextMenu(
  props: ThreadActionsContextMenuProps,
): ReactElement {
  return createElement(
    experimental_ThreadActionsContextMenu,
    nativeContextMenu(props),
  );
}
/** A thread's conversation, with or without its message box. */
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
/** What plugins show on a thread's row in a list. */
export function ThreadRowMetadata(
  props: ThreadRowMetadataLineProps,
): ReactElement {
  return createElement(
    experimental_ThreadRowMetadata as unknown as ComponentType<ThreadRowMetadataLineProps>,
    props,
  );
}

/** The project, thread and page that this component is shown in. */
export function useBbContext(): BbContext {
  return useNativeContext() as unknown as BbContext;
}
/** Whether this device can open the file in an app outside bb. */
export function useCanOpenFileExternally(target: LiveFileTarget): boolean {
  return experimental_useCanOpenFileExternally(nativeTarget(target));
}
/** What other plugins add to this composer. */
export function useComposerContributions(): ComposerContributions {
  return experimental_useComposerContributions() as unknown as ComposerContributions;
}
/** An environment, with the label and the machine that bb shows for it. */
export function useEnvironment(
  environmentId: string,
): Snapshot<ExperimentalEnvironment> {
  return snapshotOf(experimental_useEnvironment(environmentId), "environment");
}
/** The files in a thread's storage. */
export function useThreadStorageFiles(
  threadId: string,
  options?: ExperimentalThreadStorageFilesOptions,
): Snapshot<readonly ExperimentalThreadStorageFile[]> {
  return snapshotOf(
    experimental_useThreadStorageFiles(threadId, options),
    "files",
  );
}
/** The threads, projects and sections of the sidebar. Renders again when they change. */
export function useSidebarThreads(
  options?: SidebarThreadsOptions,
): SidebarThreadsState {
  return experimental_useSidebarThreads(
    options && nativeSidebarOptions(options),
  ) as unknown as SidebarThreadsState;
}
/** What a fixed tab was asked to show, or null. */
export function useFixedTabTarget<Target extends JsonValue>(
  tab: TabTargetReference<Target> | FixedTabReference<Target>,
): ExperimentalFixedTabTargetState<Target> | null {
  return experimental_useFixedTabTarget<Target>(nativeTab(tab));
}
