import type {
  ExperimentalMessageActionInvocation,
  ExperimentalMessageActionPlacement,
} from "@get-bb/plugin-sdk";
import type { PromptInput } from "@bb/domain";
import type {
  MarkdownPreviewLocalFileLink,
  MarkdownPreviewLocalFileLinkHandler,
} from "../../ui/markdown-local-file-link.js";
import type { MarkdownPreviewLinkHandler } from "../../ui/markdown-link.js";
import type { PromptDraftAttachment } from "@bb/client-core";

export type ThreadTimelineLocalFileLink = MarkdownPreviewLocalFileLink;

export type ThreadTimelineLocalFileLinkHandler =
  MarkdownPreviewLocalFileLinkHandler;

export type ThreadTimelineLinkHandler = MarkdownPreviewLinkHandler;

export interface ThreadTimelineEditMessageTarget {
  messageId: string;
  expectedRequestSequence: number;
  input: PromptInput[];
}

export type ThreadTimelineEditMessageHandler = (
  target: ThreadTimelineEditMessageTarget,
) => void;

export interface ThreadTimelineInlineMessageEditor {
  messageId: string;
  onHostElementChange: (element: HTMLDivElement | null) => void;
}

export interface ThreadTimelinePendingSteerActions {
  onForce: (requestSequence: number) => void;
  onEdit?: (target: ThreadTimelineEditMessageTarget) => void;
  onCancel: (requestSequence: number) => void;
  busyRequestSequence: number | null;
}

export type ThreadTimelineAddToChatHandler = (
  text: string,
  attachments?: readonly PromptDraftAttachment[],
) => void;

export interface ThreadTimelineMessageAction {
  key: string;
  pluginId: string;
  icon: string | null;
  label: string;
  placement: ExperimentalMessageActionPlacement | "selection";
  disabled: boolean;
  run(
    invokedFrom: ExperimentalMessageActionInvocation,
    confirm?: () => void,
  ): Promise<void>;
}

export interface ThreadTimelineUnreadDividerPlacement {
  cutoffAt: number;
}

export type UserAttachmentImageSrcResolver = (
  pathOrUrl: string,
  projectId?: string,
) => string;

export interface ThreadTimelineImageViewSrcTarget {
  path: string;
  threadId: string;
}

export type ThreadTimelineImageViewSrcResolver = (
  target: ThreadTimelineImageViewSrcTarget,
) => string;
