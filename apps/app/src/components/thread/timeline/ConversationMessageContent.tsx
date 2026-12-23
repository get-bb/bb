import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type {
  TimelineConversationAttachments,
  TimelineRowBase,
  TimelineUserConversationRow,
} from "@bb/server-contract";
import type { PromptTextMention } from "@bb/domain";
import { fileNameFromPath } from "@bb/thread-view";
import { cn } from "@bb/shared-ui/lib/utils";
import { Icon } from "@bb/shared-ui/icon";
import {
  AUTHORED_MARKDOWN_THREAD_MENTIONS,
  MarkdownPreview,
  StreamingMarkdownContext,
  type MarkdownThreadMentions,
} from "../../ui/markdown-preview.js";
import type { MarkdownLinkRouting } from "@/components/ui/markdown-link-routing.js";
import {
  parseLocalFileHref,
  resolveRelativeLocalFileHref,
} from "@/components/ui/markdown-local-file-link.js";
import type { PromptMentionLinkResolver } from "@bb/client-core";
import {
  computeMutedPrefixLength,
  parseAutomationDueMessage,
} from "@bb/client-core";
import type { TimelineTitleActionResolver } from "./TimelineTitleView.js";
import type { UserAttachmentImageSrcResolver } from "./types.js";
import {
  ConversationAttachments,
  buildAttachmentItems,
  type ConversationAttachmentItems,
} from "./ConversationAttachments.js";
import {
  GeneratedConversationMessage,
  generatedConversationBodySlice,
} from "./GeneratedConversationMessage.js";
import {
  clipMentionTextToVisibleRange,
  shiftMentionsToTextRange,
} from "./ConversationMessageMentions.js";
import type { MarkdownPromptMentions } from "@/components/ui/markdown-prompt-mentions.js";
import type { MarkdownMessageDirectives } from "@/components/ui/markdown-message-directives.js";
import {
  MessageCodeFences,
  useMessageDirectives,
} from "@/components/ui/message-markdown-slots.js";
import {
  boundedMarkdownPreview,
  closeUnterminatedMarkdownCodeSpan,
  USER_MESSAGE_CHAR_CAP,
} from "@bb/client-core";
import { turnRequestLabel } from "@bb/client-core";
import { resolveStreamingMarkdown } from "./streaming-markdown-split.js";
import { TurnRequestLabel } from "./TurnRequestLabel.js";
import {
  MessageActionBar,
  PROSE_COLUMN_INSET_CLASS,
} from "./MessageActionBar.js";
import {
  ConversationMessageOverflowToggle,
  useIsOverflowing,
} from "./conversation-message-overflow.js";
import {
  SelectableMessageProse,
  type MessageProseSelection,
} from "./SelectableMessageProse.js";
import type { ThreadTimelineMessageAction } from "./types.js";
import type { MessageActions } from "@/lib/plugin-message-actions";
import type { PromptDraftAttachment } from "@bb/client-core";
import {
  useMessageLinkRouting,
  useThreadTimelineNavigation,
} from "./ThreadTimelineNavigationContext";
import { markStreamTrace } from "@/lib/stream-trace";

interface ConversationMessageContentBaseProps {
  actionMetadata?: ReactNode;
  attachments: TimelineConversationAttachments | null;
  actions?: MessageActions;
  projectId?: string;
  resolveUserAttachmentImageSrc?: UserAttachmentImageSrcResolver;
  text: string;
  timestamp: number;
}

interface PendingSteerRowActions {
  onForce: () => void;
  onEdit: () => void;
  onCancel: () => void;
  busy: boolean;
}

interface ConversationMessageContentUserProps extends ConversationMessageContentBaseProps {
  role: "user";
  mobileActionDisplay?: "inline" | "overflow";
  initiator: TimelineUserConversationRow["initiator"];
  mentions: readonly PromptTextMention[];
  pendingSteerActions?: PendingSteerRowActions;
  resolveMentionLink?: PromptMentionLinkResolver;
  onTitleAction?: TimelineTitleActionResolver;
  senderThreadId: TimelineUserConversationRow["senderThreadId"];
  senderThreadProjectId?: string;
  senderThreadTitle: string | null;
  senderIsPluginSideChat: boolean;
  systemMessageKind: TimelineUserConversationRow["systemMessageKind"];
  systemMessageSubject: TimelineUserConversationRow["systemMessageSubject"];
  threadId?: string;
  turnRequest: TimelineUserConversationRow["turnRequest"];
}

type AssistantMessageRowIdentity = Pick<
  TimelineRowBase,
  "id" | "threadId" | "turnId"
>;

const COLLAPSED_MESSAGE_FADE_STYLE: CSSProperties = {
  maskImage:
    "linear-gradient(to bottom, black calc(100% - 2.5rem), transparent)",
  WebkitMaskImage:
    "linear-gradient(to bottom, black calc(100% - 2.5rem), transparent)",
};

interface ConversationMessageContentAssistantProps
  extends ConversationMessageContentBaseProps, AssistantMessageRowIdentity {
  role: "assistant";
  onSelectProse?: (selection: MessageProseSelection | null) => void;
  showActions: boolean;
  mobileActionDisplay: "inline" | "overflow";
  streaming: boolean;
}

type ConversationMessageContentProps =
  | ConversationMessageContentUserProps
  | ConversationMessageContentAssistantProps;

interface UserConversationMessageProps {
  actionMetadata?: ReactNode;
  attachmentItems: ConversationAttachmentItems;
  actions: MessageActions;
  initiator: TimelineUserConversationRow["initiator"];
  mentions: readonly PromptTextMention[];
  mobileActionDisplay: "inline" | "overflow";
  pendingSteerActions?: PendingSteerRowActions;
  projectId?: string;
  resolveMentionLink?: PromptMentionLinkResolver;
  onTitleAction?: TimelineTitleActionResolver;
  senderThreadId: TimelineUserConversationRow["senderThreadId"];
  senderThreadProjectId: string | null;
  senderThreadTitle: string | null;
  senderIsPluginSideChat: boolean;
  systemMessageKind: TimelineUserConversationRow["systemMessageKind"];
  systemMessageSubject: TimelineUserConversationRow["systemMessageSubject"];
  text: string;
  timestamp: number;
  threadId?: string;
  turnRequest: TimelineUserConversationRow["turnRequest"];
}

interface AssistantConversationMessageProps extends AssistantMessageRowIdentity {
  actionMetadata?: ReactNode;
  attachmentItems: ConversationAttachmentItems;
  actions: MessageActions;
  onSelectProse?: (selection: MessageProseSelection | null) => void;
  projectId?: string;
  showActions: boolean;
  mobileActionDisplay: "inline" | "overflow";
  streaming: boolean;
  text: string;
  timestamp: number;
}

interface CollapsibleMessageTextProps {
  linkRouting?: MarkdownLinkRouting;
  mentions: readonly PromptTextMention[];
  resolveMentionLink?: PromptMentionLinkResolver;
  text: string;
  mutePrefixLength?: number;
}

function CollapsibleMessageText({
  linkRouting,
  mentions,
  resolveMentionLink,
  text,
  mutePrefixLength,
}: CollapsibleMessageTextProps) {
  const showMutedPrefix =
    typeof mutePrefixLength === "number" &&
    mutePrefixLength > 0 &&
    mutePrefixLength < text.length;
  const prefixText = showMutedPrefix ? text.slice(0, mutePrefixLength) : null;
  const bodyText = showMutedPrefix ? text.slice(mutePrefixLength) : text;
  const bodyOffset = showMutedPrefix ? mutePrefixLength : 0;

  const [isExpanded, setIsExpanded] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const exceedsCollapsedRenderCap = bodyText.length > USER_MESSAGE_CHAR_CAP;
  const collapsedPreview =
    !isExpanded && exceedsCollapsedRenderCap
      ? boundedMarkdownPreview(bodyText, USER_MESSAGE_CHAR_CAP)
      : null;
  const renderedBodyText = collapsedPreview?.text ?? bodyText;
  const body = useMemo(
    () =>
      clipMentionTextToVisibleRange({
        mentions,
        rangeStart: bodyOffset,
        text: renderedBodyText,
      }),
    [mentions, bodyOffset, renderedBodyText],
  );
  const promptMentions = useMemo<MarkdownPromptMentions>(
    () => ({
      mentions: body.mentions,
      resolveMentionLink,
    }),
    [body.mentions, resolveMentionLink],
  );
  const rawThreadMentions = useMemo<MarkdownThreadMentions>(
    () => ({
      mentions: body.mentions,
      preserveSoftBreaks: true,
    }),
    [body.mentions],
  );
  const isOverflowing = useIsOverflowing({
    axis: "vertical",
    elementRef: bodyRef,
    enabled: !isExpanded,
    measurementKey: body.text,
  });
  const showToggle = isExpanded || exceedsCollapsedRenderCap || isOverflowing;

  return (
    <>
      {prefixText !== null ? (
        <span
          className="line-clamp-1 text-muted-foreground"
          title={prefixText.trimEnd()}
        >
          {prefixText}
        </span>
      ) : null}
      <div
        ref={bodyRef}
        data-image-gallery-clipped={!isExpanded ? "" : undefined}
        className={cn(
          "break-words overflow-x-auto",
          !isExpanded && "max-h-[15lh] overflow-y-hidden",
        )}
        style={
          !isExpanded && showToggle ? COLLAPSED_MESSAGE_FADE_STYLE : undefined
        }
      >
        {collapsedPreview?.parseAsMarkdown === false ? (
          <span>{body.text}</span>
        ) : (
          <MarkdownPreview
            wideBlockLayout="contained"
            content={
              collapsedPreview?.wasCapped === true
                ? closeUnterminatedMarkdownCodeSpan(body.text)
                : body.text
            }
            promptMentions={promptMentions}
            threadMentions={rawThreadMentions}
            linkRouting={linkRouting}
          />
        )}
      </div>
      {showToggle ? (
        <ConversationMessageOverflowToggle
          expanded={isExpanded}
          onToggle={() => setIsExpanded((prev) => !prev)}
        />
      ) : null}
    </>
  );
}

const NO_MESSAGE_ACTIONS: readonly ThreadTimelineMessageAction[] = [];

export function buildAddToChatAttachments(
  attachments: TimelineConversationAttachments | null,
): PromptDraftAttachment[] {
  if (!attachments) {
    return [];
  }

  return [
    ...attachments.localImagePaths.map((path) => ({
      type: "localImage" as const,
      path,
      name: fileNameFromPath(path),
    })),
    ...attachments.localFilePaths.map((path) => {
      const detail = attachments.localFileDetails.find(
        (file) => file.path === path,
      );
      return {
        type: "localFile" as const,
        path,
        name: detail?.name ?? fileNameFromPath(path),
        ...(detail?.sizeBytes == null ? {} : { sizeBytes: detail.sizeBytes }),
      };
    }),
  ];
}

function UserConversationMessage({
  actionMetadata,
  attachmentItems,
  actions,
  initiator,
  mentions,
  mobileActionDisplay,
  pendingSteerActions,
  projectId,
  resolveMentionLink,
  onTitleAction,
  senderThreadId,
  senderThreadProjectId,
  senderThreadTitle,
  senderIsPluginSideChat,
  systemMessageKind,
  systemMessageSubject,
  text,
  timestamp,
  threadId,
  turnRequest,
}: UserConversationMessageProps) {
  const linkRouting = useMessageLinkRouting(threadId);
  const automationDue =
    initiator === "user" ? parseAutomationDueMessage(text) : null;
  const generatedSource =
    initiator === "agent" && senderThreadId !== null
      ? {
          sourceKind: "agent" as const,
          sourceName: senderIsPluginSideChat
            ? "side chat"
            : (senderThreadTitle ?? "Agent"),
          sourceProjectId: senderThreadProjectId,
          sourceThreadId: senderThreadId,
          sourceIsPluginSideChat: senderIsPluginSideChat,
        }
      : initiator === "system"
        ? {
            sourceKind: "system" as const,
            sourceName: "BB",
            sourceProjectId: null,
            sourceThreadId: null,
            sourceIsPluginSideChat: false,
          }
        : automationDue !== null
          ? {
              sourceKind: "automation" as const,
              sourceName: "Automation",
              sourceProjectId: null,
              sourceThreadId: null,
              sourceIsPluginSideChat: false,
            }
          : null;
  if (generatedSource !== null) {
    const body =
      automationDue === null
        ? generatedConversationBodySlice({ initiator, text })
        : {
            startOffset: automationDue.bodyOffset,
            text: text.slice(automationDue.bodyOffset),
          };
    const bodyMentions = shiftMentionsToTextRange({
      mentions,
      rangeStart: body.startOffset,
      rangeEnd: body.startOffset + body.text.length,
    });
    return (
      <GeneratedConversationMessage
        {...generatedSource}
        attachmentItems={attachmentItems}
        automationLink={
          automationDue === null || projectId === undefined
            ? null
            : { projectId, automationId: automationDue.automationId }
        }
        mentions={bodyMentions}
        projectId={projectId}
        resolveMentionLink={resolveMentionLink}
        onTitleAction={onTitleAction}
        systemMessageKind={systemMessageKind}
        systemMessageSubject={systemMessageSubject}
        text={body.text}
        threadId={threadId}
        timestamp={timestamp}
        turnRequest={turnRequest}
      />
    );
  }

  const mutePrefixLength = computeMutedPrefixLength(initiator, text);
  const messageText = text.trim();
  const requestLabel = turnRequestLabel(turnRequest);

  return (
    <div className="w-full" data-message-column="">
      <div className="group/message ml-auto flex w-fit max-w-[70%] flex-col items-end">
        {requestLabel ? (
          <div className="mb-1 flex items-center justify-end gap-2">
            <TurnRequestLabel
              turnRequest={turnRequest}
              icon="ArrowTurnForward"
            />
            {turnRequest.kind === "steer" &&
            turnRequest.status === "pending" &&
            pendingSteerActions !== undefined ? (
              <div
                className="flex items-center gap-1"
                data-pending-steer-actions=""
              >
                <button
                  type="button"
                  disabled={pendingSteerActions.busy}
                  onClick={pendingSteerActions.onForce}
                  title="Interrupt current work and send now"
                  aria-label="Force steer"
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                >
                  <Icon name="Zap" className="size-3" aria-hidden="true" />
                  <span>Force</span>
                </button>
                <button
                  type="button"
                  disabled={pendingSteerActions.busy}
                  onClick={pendingSteerActions.onEdit}
                  title="Edit pending steer"
                  aria-label="Edit pending steer"
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                >
                  <Icon name="Edit" className="size-3" aria-hidden="true" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  disabled={pendingSteerActions.busy}
                  onClick={pendingSteerActions.onCancel}
                  title="Cancel steer and return to input"
                  aria-label="Cancel pending steer"
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                >
                  <Icon name="X" className="size-3" aria-hidden="true" />
                  <span>Cancel</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="flex w-fit max-w-full flex-col items-end">
          <div className="max-w-full rounded-xl border border-border-seam bg-surface-recessed px-4 py-2.5 text-sm leading-relaxed text-foreground">
            {messageText ? (
              <CollapsibleMessageText
                mentions={mentions}
                resolveMentionLink={resolveMentionLink}
                linkRouting={linkRouting}
                text={text}
                mutePrefixLength={mutePrefixLength || undefined}
              />
            ) : (
              <p className="text-muted-foreground">Sent attachments</p>
            )}
            <ConversationAttachments
              align="end"
              filePaths={attachmentItems.filePaths}
              fileDetails={attachmentItems.fileDetails}
              imageItems={attachmentItems.imageItems}
              projectId={projectId}
            />
          </div>
          <MessageActionBar
            timestamp={timestamp}
            alignment="end"
            mobileActionDisplay={mobileActionDisplay}
            actions={actions}
            metadata={actionMetadata}
          />
        </div>
      </div>
    </div>
  );
}

function AssistantConversationMessage({
  actionMetadata,
  attachmentItems,
  actions,
  id,
  onSelectProse,
  projectId,
  showActions,
  mobileActionDisplay,
  streaming,
  text,
  timestamp,
  threadId,
  turnId,
}: AssistantConversationMessageProps) {
  useLayoutEffect(() => {
    if (streaming) {
      markStreamTrace("bb:stream-row-commit", {
        rowId: id,
        threadId: threadId ?? null,
        textLength: text.length,
      });
    }
  }, [id, streaming, text, threadId]);
  const liveMarkdown = useMemo(
    () => resolveStreamingMarkdown(text, streaming),
    [streaming, text],
  );
  const linkRouting = useMessageLinkRouting(threadId);
  const navigation = useThreadTimelineNavigation();
  const onOpenLocalFileLink = navigation?.onOpenLocalFileLink;
  const workspaceRootPath = navigation?.workspaceRootPath;

  const openDirectiveWorkspaceFile = useMemo<
    MarkdownMessageDirectives["openWorkspaceFile"]
  >(() => {
    if (onOpenLocalFileLink === undefined || workspaceRootPath === undefined) {
      return null;
    }

    return (path) => {
      const href = resolveRelativeLocalFileHref({
        baseDir: workspaceRootPath,
        href: path,
        rootPath: workspaceRootPath,
      });
      if (href === null) {
        return false;
      }
      const link = parseLocalFileHref({
        absoluteLinks: { kind: "contained", rootPath: workspaceRootPath },
        href,
      });
      return link === null ? false : onOpenLocalFileLink(link);
    };
  }, [onOpenLocalFileLink, workspaceRootPath]);
  const slotMessage = useMemo(
    () => ({ id, threadId, turnId, projectId: projectId ?? null }),
    [id, threadId, turnId, projectId],
  );
  const messageDirectives = useMessageDirectives(
    slotMessage,
    openDirectiveWorkspaceFile,
  );
  const markdown = (
    <MarkdownPreview
      allowHtml
      content={liveMarkdown}
      incrementalBlocks
      linkRouting={linkRouting}
      messageDirectives={messageDirectives}
      threadMentions={AUTHORED_MARKDOWN_THREAD_MENTIONS}
    />
  );

  return (
    <div
      className={cn(
        "group/message w-full text-sm font-normal leading-relaxed",
        PROSE_COLUMN_INSET_CLASS,
      )}
      data-message-column="assistant"
    >
      <SelectableMessageProse onSelect={onSelectProse}>
        <StreamingMarkdownContext.Provider value={streaming}>
          <MessageCodeFences message={slotMessage} streaming={streaming}>
            {markdown}
          </MessageCodeFences>
        </StreamingMarkdownContext.Provider>
      </SelectableMessageProse>
      <ConversationAttachments
        filePaths={attachmentItems.filePaths}
        fileDetails={attachmentItems.fileDetails}
        imageItems={attachmentItems.imageItems}
        projectId={projectId}
      />
      {showActions ? (
        <MessageActionBar
          timestamp={timestamp}
          alignment="start"
          mobileActionDisplay={mobileActionDisplay}
          actions={actions}
          metadata={actionMetadata}
        />
      ) : null}
    </div>
  );
}

export function ConversationMessageContent(
  props: ConversationMessageContentProps,
) {
  const { attachments, projectId, resolveUserAttachmentImageSrc, text } = props;
  const attachmentItems = useMemo(
    () =>
      buildAttachmentItems({
        attachments,
        projectId,
        resolveUserAttachmentImageSrc,
      }),
    [attachments, projectId, resolveUserAttachmentImageSrc],
  );
  if (props.role === "user") {
    return (
      <UserConversationMessage
        actionMetadata={props.actionMetadata}
        attachmentItems={attachmentItems}
        actions={props.actions ?? NO_MESSAGE_ACTIONS}
        initiator={props.initiator}
        mentions={props.mentions}
        mobileActionDisplay={props.mobileActionDisplay ?? "overflow"}
        pendingSteerActions={props.pendingSteerActions}
        projectId={projectId}
        resolveMentionLink={props.resolveMentionLink}
        onTitleAction={props.onTitleAction}
        senderThreadId={props.senderThreadId}
        senderThreadProjectId={props.senderThreadProjectId ?? null}
        senderThreadTitle={props.senderThreadTitle}
        senderIsPluginSideChat={props.senderIsPluginSideChat}
        systemMessageKind={props.systemMessageKind}
        systemMessageSubject={props.systemMessageSubject}
        text={text}
        timestamp={props.timestamp}
        threadId={props.threadId}
        turnRequest={props.turnRequest}
      />
    );
  }

  return (
    <AssistantConversationMessage
      actionMetadata={props.actionMetadata}
      attachmentItems={attachmentItems}
      actions={props.actions ?? NO_MESSAGE_ACTIONS}
      id={props.id}
      onSelectProse={props.onSelectProse}
      projectId={projectId}
      showActions={props.showActions}
      mobileActionDisplay={props.mobileActionDisplay}
      streaming={props.streaming}
      text={text}
      timestamp={props.timestamp}
      threadId={props.threadId}
      turnId={props.turnId}
    />
  );
}
