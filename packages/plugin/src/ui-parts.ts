import {
  Markdown as NativeMarkdown,
  ThreadChat as NativeThreadChat,
  experimental_Diff,
  experimental_FileLink,
  experimental_FilePreview,
  experimental_ThreadActionsContextMenu,
  experimental_ThreadRowMetadata,
} from "@get-bb/plugin-sdk/app";
import {
  nativeChatActions,
  nativeContextMenu,
  nativeDiff,
  nativeFileLink,
  nativeMarkdown,
  nativeTarget,
  type DiffProps,
  type FileLinkProps,
  type FilePreviewProps,
  type MarkdownProps,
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
