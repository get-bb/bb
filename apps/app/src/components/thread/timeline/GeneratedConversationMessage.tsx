import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { generatePath } from "react-router-dom";
import type { TimelineUserConversationRow } from "@bb/server-contract";
import type {
  PromptTextMention,
  SystemMessageKind,
  SystemMessageSubject,
} from "@bb/domain";
import type { TimelineTitle, TimelineTitleSegment } from "@bb/thread-view";
import { type IconName } from "@bb/shared-ui/icon";
import { MarkdownPreview } from "@/components/ui/markdown-preview.js";
import { RouteAnchor } from "@/components/ui/app-route-anchor.js";
import { AUTOMATION_DETAIL_ROUTE_PATH } from "@/lib/route-paths";
import { useMessageLinkRouting } from "./ThreadTimelineNavigationContext";
import { cn } from "@bb/shared-ui/lib/utils";
import type { PromptMentionLinkResolver } from "@bb/client-core";
import {
  ConversationAttachments,
  type ConversationAttachmentItems,
} from "./ConversationAttachments.js";
import { computeMutedPrefixLength } from "@bb/client-core";
import {
  clipMentionTextToVisibleRange,
  shiftMentionsToTextRange,
} from "./ConversationMessageMentions.js";
import { ExpandableTimelineRow } from "./ExpandableTimelineRow.js";
import { NESTED_TIMELINE_GROUP_LINE_CLASS_NAME } from "./timeline-nested-group-line.js";
import type { TimelineTitleActionResolver } from "./TimelineTitleView.js";
import type {} from "./types.js";
import { turnRequestLabel } from "@bb/client-core";
import { TurnRequestLabel } from "./TurnRequestLabel.js";
import {
  formatShortMessageTime,
  MessageTime,
} from "@bb/shared-ui/message-time";
import { useIsOverflowing } from "./conversation-message-overflow.js";
import {
  compactLineStart,
  compactLineText,
  lineStartsWithSenderTaskKey,
} from "./compact-line-text.js";
import { PromptMentionPill } from "./ConversationMessageMentions.js";
import { useThreadTitleDisplayText } from "@/components/thread/ThreadTitleMentions.js";
import {
  boundedMarkdownPreview,
  closeUnterminatedMarkdownCodeSpan,
  endsInsideExactRawThreadIdCodeSpan,
  GENERATED_MESSAGE_COLLAPSED_PREVIEW_CHAR_CAP,
} from "@bb/client-core";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";
import { OverflowFade } from "@bb/shared-ui/overflow-fade";
import { sliceUtf16Head } from "@bb/text-utils";

interface AutomationLink {
  automationId: string;
  projectId: string;
}

export interface GeneratedConversationMessageProps {
  attachmentItems: ConversationAttachmentItems;
  automationLink: AutomationLink | null;
  compact: boolean;
  mentions: readonly PromptTextMention[];
  projectId?: string;
  resolveMentionLink?: PromptMentionLinkResolver;
  onTitleAction?: TimelineTitleActionResolver;
  sourceKind: GeneratedConversationSourceKind;
  sourceName: string;
  sourceProjectId: string | null;
  sourceThreadId: string | null;
  sourceIsPluginSideChat: boolean;
  systemMessageKind: SystemMessageKind;
  systemMessageSubject: SystemMessageSubject | null;
  text: string;
  threadId?: string;
  timestamp: number;
  turnRequest: TimelineUserConversationRow["turnRequest"];
}

type GeneratedConversationSourceKind =
  | "agent"
  | "agent-recipient"
  | "automation"
  | "plugin"
  | "system";

interface GeneratedConversationBodyTextArgs {
  initiator: TimelineUserConversationRow["initiator"];
  text: string;
}

interface GeneratedConversationBodySlice {
  startOffset: number;
  text: string;
}

interface GeneratedConversationCollapsedPreview {
  hasAdditionalBodyLines: boolean;
  parseAsMarkdown: boolean;
  text: string;
  wasCapped: boolean;
}

interface TimelineTitleSegmentArgs {
  em: boolean;
  link: TimelineTitleSegment["link"] | null;
  shimmer: boolean;
  text: string;
  truncate: boolean;
}

interface GeneratedConversationTitleArgs {
  sourceKind: GeneratedConversationSourceKind;
  sourceName: string;
  sourceThreadId: string | null;
  sourceIsPluginSideChat: boolean;
  systemMessageKind: SystemMessageKind;
  systemMessageSubject: SystemMessageSubject | null;
}

export function generatedConversationBodySlice({
  initiator,
  text,
}: GeneratedConversationBodyTextArgs): GeneratedConversationBodySlice {
  const prefixLength = computeMutedPrefixLength(initiator, text);
  if (prefixLength <= 0) {
    return { startOffset: 0, text };
  }

  const textAfterPrefix = text.slice(prefixLength);
  const trimStartLength =
    textAfterPrefix.length - textAfterPrefix.trimStart().length;
  return {
    startOffset: prefixLength + trimStartLength,
    text: textAfterPrefix.slice(trimStartLength),
  };
}

export function generatedConversationCollapsedPreview(
  text: string,
): GeneratedConversationCollapsedPreview {
  const previewWindow = sliceUtf16Head(
    text,
    GENERATED_MESSAGE_COLLAPSED_PREVIEW_CHAR_CAP + 1,
  );
  const lineBreakMatch = /\r\n|\r|\n/u.exec(previewWindow);
  if (lineBreakMatch !== null) {
    const text = previewWindow.slice(0, lineBreakMatch.index);
    return {
      hasAdditionalBodyLines: true,
      parseAsMarkdown: !endsInsideExactRawThreadIdCodeSpan(text),
      text,
      wasCapped: false,
    };
  }

  const bounded = boundedMarkdownPreview(
    text,
    GENERATED_MESSAGE_COLLAPSED_PREVIEW_CHAR_CAP,
  );
  return {
    hasAdditionalBodyLines: false,
    ...bounded,
  };
}

function timelineTitleSegment({
  em,
  link,
  shimmer,
  text,
  truncate,
}: TimelineTitleSegmentArgs): TimelineTitleSegment {
  const segment: TimelineTitleSegment = {
    em,
    shimmer,
    text,
    truncate,
  };
  if (link !== null) {
    segment.link = link;
  }
  return segment;
}

function verbSegment(text: string): TimelineTitleSegment {
  return timelineTitleSegment({
    em: false,
    link: null,
    shimmer: false,
    text,
    truncate: false,
  });
}

function subjectSegment(
  text: string,
  threadId: string | null,
): TimelineTitleSegment {
  return timelineTitleSegment({
    em: true,
    link: threadId === null ? null : { kind: "thread", threadId },
    shimmer: false,
    text,
    truncate: true,
  });
}

const SYSTEM_MESSAGE_FALLBACK_SEGMENTS: TimelineTitleSegment[] = [
  timelineTitleSegment({
    em: false,
    link: null,
    shimmer: false,
    text: "System Message",
    truncate: true,
  }),
];

function threadSubjectTitleSegments(
  subject: SystemMessageSubject | null,
  verb: string,
): TimelineTitleSegment[] {
  if (subject === null || subject.kind !== "thread") {
    return SYSTEM_MESSAGE_FALLBACK_SEGMENTS;
  }
  return [
    subjectSegment(subject.threadName, subject.threadId),
    verbSegment(verb),
  ];
}

export function systemMessageTitleSegments(
  systemMessageKind: SystemMessageKind,
  subject: SystemMessageSubject | null,
): TimelineTitleSegment[] {
  switch (systemMessageKind) {
    case "ownership-assigned":
      return threadSubjectTitleSegments(subject, "assigned to you");
    case "ownership-removed":
      return threadSubjectTitleSegments(subject, "unassigned");
    case "ownership-batch":
      return subject !== null && subject.kind === "thread-batch"
        ? [verbSegment(`Ownership changed for ${subject.count} threads`)]
        : SYSTEM_MESSAGE_FALLBACK_SEGMENTS;
    case "child-needs-attention":
      return threadSubjectTitleSegments(subject, "needs attention");
    case "child-completed":
      return threadSubjectTitleSegments(subject, "finished");
    case "child-failed":
      return threadSubjectTitleSegments(subject, "failed");
    case "child-interrupted":
      return threadSubjectTitleSegments(subject, "was interrupted");
    case "child-outcome-batch":
      return subject !== null && subject.kind === "thread-batch"
        ? [verbSegment(`${subject.count} threads updated`)]
        : SYSTEM_MESSAGE_FALLBACK_SEGMENTS;
    case "tool-result-delivered":
      return subject !== null && subject.kind === "tool-call"
        ? [
            verbSegment("Delivered"),
            subjectSegment(subject.toolName, null),
            verbSegment("result"),
          ]
        : SYSTEM_MESSAGE_FALLBACK_SEGMENTS;
    case "environment-directory-updated":
      return subject !== null && subject.kind === "directory"
        ? [verbSegment("Continued in"), subjectSegment(subject.path, null)]
        : SYSTEM_MESSAGE_FALLBACK_SEGMENTS;
    case "unlabeled":
      return SYSTEM_MESSAGE_FALLBACK_SEGMENTS;
  }
}

export function generatedConversationTitle({
  sourceKind,
  sourceName,
  sourceThreadId,
  sourceIsPluginSideChat,
  systemMessageKind,
  systemMessageSubject,
}: GeneratedConversationTitleArgs): TimelineTitle {
  const agentLeadIn =
    sourceKind === "agent-recipient" ? "Sent to" : "Message from";
  const sideChatAction =
    sourceIsPluginSideChat && sourceThreadId !== null
      ? ({ kind: "open-plugin-side-chat", threadId: sourceThreadId } as const)
      : null;
  const sourceLink =
    sourceThreadId === null || sideChatAction !== null
      ? null
      : ({ kind: "thread", threadId: sourceThreadId } as const);
  const segments: TimelineTitleSegment[] =
    sourceKind === "agent" ||
    sourceKind === "agent-recipient" ||
    (sourceKind === "plugin" && sourceName !== "")
      ? [
          timelineTitleSegment({
            em: false,
            link: null,
            shimmer: false,
            text: agentLeadIn,
            truncate: false,
          }),
          timelineTitleSegment({
            em: true,
            link: sourceLink,
            shimmer: false,
            text: sourceName,
            truncate: true,
          }),
        ]
      : sourceKind === "automation"
        ? [verbSegment("Automation")]
        : sourceKind === "plugin" && sourceName === ""
          ? [verbSegment("Notification")]
          : systemMessageTitleSegments(systemMessageKind, systemMessageSubject);

  return {
    action: sideChatAction,
    decorations: [],
    plain: segments
      .map((segment) => segment.plainText ?? segment.text)
      .join(" "),
    segments,
    tone: "default",
  };
}

function generatedConversationEmptyText(
  sourceKind: GeneratedConversationSourceKind,
): string {
  switch (sourceKind) {
    case "agent":
    case "agent-recipient":
      return "Sent an agent message";
    case "automation":
      return "Ran an automation";
    case "plugin":
      return "Sent a plugin message";
    case "system":
      return "Sent a BB system message";
  }
}

export function systemMessageIconName(
  systemMessageKind: SystemMessageKind,
): IconName {
  switch (systemMessageKind) {
    case "ownership-assigned":
      return "ChildThread";
    case "ownership-removed":
      return "UserRound";
    case "ownership-batch":
      return "ChildThread";
    case "child-needs-attention":
      return "AlertTriangle";
    case "child-completed":
      return "CircleCheck";
    case "child-failed":
      return "CircleX";
    case "child-interrupted":
      return "AlertCircle";
    case "child-outcome-batch":
      return "ListTodo";
    case "tool-result-delivered":
      return "Toolbox";
    case "environment-directory-updated":
      return "FolderOpen";
    case "unlabeled":
      return "Info";
  }
}

function generatedConversationIconName(
  sourceKind: GeneratedConversationSourceKind,
  systemMessageKind: SystemMessageKind,
): IconName {
  switch (sourceKind) {
    case "agent":
      return "MessageSquare";
    case "agent-recipient":
      return "Sent";
    case "automation":
      return "Repeat";
    case "plugin":
      return "Plug02";
    case "system":
      return systemMessageIconName(systemMessageKind);
  }
}

interface GeneratedAgentSourceTitleProps {
  onTitleAction?: TimelineTitleActionResolver;
  sourceIsPluginSideChat: boolean;
  sourceName: string;
  sourceProjectId: string | null;
  sourceThreadId: string | null;
  title: TimelineTitle;
}

function GeneratedAgentSourceTitle({
  onTitleAction,
  sourceIsPluginSideChat,
  sourceName,
  sourceProjectId,
  sourceThreadId,
  title,
}: GeneratedAgentSourceTitleProps) {
  const sourceDisplayName = useThreadTitleDisplayText(sourceName);
  const sourceTitleAction =
    title.action && onTitleAction ? onTitleAction(title.action) : null;
  const leadIn = title.segments[0]?.text ?? "Message from";

  return (
    <span
      className="inline-flex min-w-0 max-w-full items-center gap-1 overflow-hidden whitespace-nowrap text-sm leading-5"
      title={`${leadIn} ${sourceDisplayName}`}
    >
      <span className="shrink-0 whitespace-pre text-muted-foreground">
        {leadIn}
      </span>{" "}
      {sourceThreadId === null ? (
        <span className="min-w-0 truncate font-medium text-foreground opacity-70">
          {sourceDisplayName}
        </span>
      ) : (
        <PromptMentionPill
          resource={{
            kind: "thread",
            threadId: sourceThreadId,
            ...(sourceProjectId === null ? {} : { projectId: sourceProjectId }),
            label: sourceDisplayName,
          }}
          serializedText={`@thread:${sourceThreadId}`}
          interactive={!sourceIsPluginSideChat || sourceTitleAction !== null}
          onActivate={sourceTitleAction ?? undefined}
        />
      )}
    </span>
  );
}

interface GeneratedAutomationTitleProps {
  automationLink: AutomationLink | null;
  requestLabel: string | null;
  timestamp: number;
}

function stopRowToggle(event: MouseEvent<HTMLAnchorElement>): void {
  event.stopPropagation();
}

function stopRowToggleKey(event: KeyboardEvent<HTMLAnchorElement>): void {
  if (isNonImeKey(event, "Enter") || event.key === " ") {
    event.stopPropagation();
  }
}

function GeneratedAutomationTitle({
  automationLink,
  requestLabel,
  timestamp,
}: GeneratedAutomationTitleProps) {
  const [now] = useState(() => new Date());
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 whitespace-nowrap text-sm leading-5">
      {automationLink === null ? (
        <span className="shrink-0">Automation</span>
      ) : (
        <RouteAnchor
          href={generatePath(AUTOMATION_DETAIL_ROUTE_PATH, {
            automationId: automationLink.automationId,
            projectId: automationLink.projectId,
          })}
          className="shrink-0 underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
          onClick={stopRowToggle}
          onKeyDown={stopRowToggleKey}
        >
          Automation
        </RouteAnchor>
      )}
      <span aria-hidden="true" className="shrink-0 text-subtle-foreground">
        ·
      </span>
      <MessageTime
        timestamp={timestamp}
        label={formatShortMessageTime(timestamp, now)}
        className="shrink-0 text-subtle-foreground"
      />
      {requestLabel === null ? null : (
        <span className="shrink-0">{requestLabel}</span>
      )}
    </span>
  );
}

function systemMessageIsTitleOnly(
  sourceKind: GeneratedConversationSourceKind,
  systemMessageKind: SystemMessageKind,
): boolean {
  if (sourceKind !== "system") {
    return false;
  }
  return (
    systemMessageKind === "ownership-assigned" ||
    systemMessageKind === "ownership-removed" ||
    systemMessageKind === "environment-directory-updated"
  );
}

const COMPACT_ROW_HEADER_CLASS =
  "@container/incoming max-md:pointer-coarse:min-h-11";
const COMPACT_LINE_CLASS =
  "block min-w-0 flex-1 overflow-hidden whitespace-nowrap";

const COLLAPSED_MARKDOWN_PREVIEW_CLASS = cn(
  "[&_p]:!m-0 [&_p]:inline",
  "[&_ul]:!m-0 [&_ol]:!m-0 [&_ul]:!pl-0 [&_ol]:!pl-0 [&_li]:!m-0 [&_li]:inline",
  "[&_h1]:!m-0 [&_h2]:!m-0 [&_h3]:!m-0 [&_h4]:!m-0",
  "[&_h1]:inline [&_h2]:inline [&_h3]:inline [&_h4]:inline",
  "[&_h1]:!text-sm [&_h2]:!text-sm [&_h3]:!text-sm [&_h4]:!text-sm",
  "[&_pre]:!m-0 [&_pre]:!inline [&_pre]:!bg-transparent [&_pre]:!p-0 [&_pre]:!border-0",
  "[&_blockquote]:!m-0 [&_blockquote]:inline [&_blockquote]:!border-0 [&_blockquote]:!pl-0",
);

interface CompactLine {
  sender: string;
  text: string;
}

function compactLineSource(
  text: string,
  mentions: readonly PromptTextMention[],
): string {
  const trimStartLength = text.length - text.trimStart().length;
  const messageText = text.trim();
  const lineStart = compactLineStart(messageText);
  const preview = generatedConversationCollapsedPreview(
    messageText.slice(lineStart),
  );
  const visible = clipMentionTextToVisibleRange({
    mentions: shiftMentionsToTextRange({
      mentions,
      rangeStart: trimStartLength + lineStart,
      rangeEnd: trimStartLength + messageText.length,
    }),
    rangeStart: 0,
    text: preview.text,
  });
  return compactLineText(visible.text, visible.mentions);
}

function compactSenderSource({
  sourceKind,
  sourceName,
}: Pick<GeneratedConversationMessageProps, "sourceKind" | "sourceName">) {
  return sourceKind === "agent" ||
    sourceKind === "agent-recipient" ||
    sourceKind === "plugin"
    ? sourceName
    : "";
}

function CompactGeneratedConversationMessage(
  props: GeneratedConversationMessageProps,
) {
  const lineSource = useMemo(
    () => compactLineSource(props.text, props.mentions),
    [props.mentions, props.text],
  );
  const line =
    useThreadTitleDisplayText(lineSource) ||
    generatedConversationEmptyText(props.sourceKind);
  const senderName = useThreadTitleDisplayText(compactSenderSource(props));
  const compactLine = useMemo(
    () => ({
      sender: lineStartsWithSenderTaskKey(props.text, props.sourceName)
        ? ""
        : senderName,
      text: line,
    }),
    [line, props.sourceName, props.text, senderName],
  );
  return (
    <GeneratedConversationMessageView {...props} compactLine={compactLine} />
  );
}

export const GeneratedConversationMessage = memo(
  function GeneratedConversationMessage(
    props: GeneratedConversationMessageProps,
  ) {
    return props.compact ? (
      <CompactGeneratedConversationMessage {...props} />
    ) : (
      <GeneratedConversationMessageView {...props} compactLine={null} />
    );
  },
);

interface GeneratedConversationMessageViewProps extends GeneratedConversationMessageProps {
  compactLine: CompactLine | null;
}

const GeneratedConversationMessageView = memo(
  function GeneratedConversationMessageView({
    attachmentItems,
    automationLink,
    compactLine,
    mentions,
    projectId,
    resolveMentionLink,
    onTitleAction,
    sourceKind,
    sourceName,
    sourceProjectId,
    sourceThreadId,
    sourceIsPluginSideChat,
    systemMessageKind,
    systemMessageSubject,
    text,
    threadId,
    timestamp,
    turnRequest,
  }: GeneratedConversationMessageViewProps) {
    const trimStartLength = text.length - text.trimStart().length;
    const messageText = text.trim();
    const messageMentions = useMemo(
      () =>
        shiftMentionsToTextRange({
          mentions,
          rangeStart: trimStartLength,
          rangeEnd: trimStartLength + messageText.length,
        }),
      [mentions, messageText.length, trimStartLength],
    );
    const requestLabel = turnRequestLabel(turnRequest);
    const titleRequestLabel =
      sourceKind === "automation" && turnRequest.status !== "accepted"
        ? requestLabel
        : null;
    const bodyRequestLabel = titleRequestLabel === null ? requestLabel : null;
    const linkRouting = useMessageLinkRouting(threadId);
    const title = useMemo(
      () =>
        generatedConversationTitle({
          sourceKind,
          sourceName,
          sourceThreadId,
          sourceIsPluginSideChat,
          systemMessageKind,
          systemMessageSubject,
        }),
      [
        sourceKind,
        sourceName,
        sourceThreadId,
        sourceIsPluginSideChat,
        systemMessageKind,
        systemMessageSubject,
      ],
    );
    const sourceTitleContent = useMemo(
      () =>
        sourceKind === "agent" ||
        sourceKind === "agent-recipient" ||
        (sourceKind === "plugin" && sourceName !== "") ? (
          <GeneratedAgentSourceTitle
            onTitleAction={onTitleAction}
            sourceIsPluginSideChat={sourceIsPluginSideChat}
            sourceName={sourceName}
            sourceProjectId={sourceProjectId}
            sourceThreadId={sourceThreadId}
            title={title}
          />
        ) : sourceKind === "automation" ? (
          <GeneratedAutomationTitle
            automationLink={automationLink}
            requestLabel={titleRequestLabel}
            timestamp={timestamp}
          />
        ) : sourceKind === "plugin" ? (
          <span className="text-sm leading-5 text-muted-foreground">
            {title.plain}
          </span>
        ) : undefined,
      [
        automationLink,
        onTitleAction,
        sourceIsPluginSideChat,
        sourceKind,
        sourceName,
        sourceProjectId,
        sourceThreadId,
        timestamp,
        title,
        titleRequestLabel,
      ],
    );
    const leadingIcon = generatedConversationIconName(
      sourceKind,
      systemMessageKind,
    );
    const titleOnly = systemMessageIsTitleOnly(sourceKind, systemMessageKind);
    const isCompact = compactLine !== null;
    const hasExpandedOnlyContent =
      attachmentItems.filePaths.length > 0 ||
      attachmentItems.imageItems.length > 0 ||
      bodyRequestLabel !== null;
    const collapsedPreviewSource =
      generatedConversationCollapsedPreview(messageText);
    const collapsedPreviewTextRef = useRef<HTMLElement | null>(null);
    const setCollapsedPreviewTextRef = useCallback(
      (element: HTMLElement | null) => {
        collapsedPreviewTextRef.current = element;
      },
      [],
    );
    const compactSenderTextRef = useRef<HTMLElement | null>(null);
    const setCompactSenderTextRef = useCallback(
      (element: HTMLElement | null) => {
        compactSenderTextRef.current = element;
      },
      [],
    );
    const compactSenderOverflows = useIsOverflowing({
      axis: "horizontal",
      elementRef: compactSenderTextRef,
      enabled: compactLine !== null && compactLine.sender !== "",
      measurementKey: compactLine?.sender ?? "",
    });
    const collapsedPreviewOverflows = useIsOverflowing({
      axis: "horizontal",
      elementRef: collapsedPreviewTextRef,
      enabled: !titleOnly && messageText.length > 0,
      measurementKey: compactLine?.text ?? messageText,
    });
    const compactLineIsWholeMessage =
      compactLine !== null &&
      sourceKind === "plugin" &&
      sourceName === "" &&
      compactLine.text === messageText &&
      !hasExpandedOnlyContent &&
      !collapsedPreviewOverflows;
    const expandable =
      (isCompact && !compactLineIsWholeMessage) ||
      (!isCompact &&
        !titleOnly &&
        (hasExpandedOnlyContent ||
          collapsedPreviewSource.hasAdditionalBodyLines ||
          collapsedPreviewSource.wasCapped ||
          collapsedPreviewOverflows));
    const hideManualContinuation = collapsedPreviewOverflows;
    const collapsedPreviewBody = clipMentionTextToVisibleRange({
      mentions: messageMentions,
      rangeStart: 0,
      text: collapsedPreviewSource.text,
    });
    const collapsedPreviewMarkdown =
      collapsedPreviewSource.wasCapped ||
      collapsedPreviewSource.hasAdditionalBodyLines
        ? closeUnterminatedMarkdownCodeSpan(collapsedPreviewBody.text)
        : collapsedPreviewBody.text;
    const suppressGeneratedAgentImages =
      (sourceKind === "agent" || sourceKind === "agent-recipient") &&
      !sourceIsPluginSideChat;
    const firstLineContent = collapsedPreviewSource.parseAsMarkdown ? (
      <MarkdownPreview
        allowHtml
        content={collapsedPreviewMarkdown}
        imagePolicy={suppressGeneratedAgentImages ? "alt-text" : "render"}
        linkRouting={linkRouting}
        promptMentions={{
          mentions: collapsedPreviewBody.mentions,
          resolveMentionLink,
        }}
        threadMentions={{
          mentions: collapsedPreviewBody.mentions,
          preserveSoftBreaks: true,
        }}
        className={COLLAPSED_MARKDOWN_PREVIEW_CLASS}
      />
    ) : (
      <span>{collapsedPreviewBody.text}</span>
    );
    const collapsedPreview =
      !isCompact && !titleOnly && collapsedPreviewBody.text ? (
        <div
          className={`${NESTED_TIMELINE_GROUP_LINE_CLASS_NAME} max-w-full min-w-0`}
        >
          <div className="flex min-w-0 items-baseline truncate pl-2 text-sm leading-relaxed text-foreground">
            <div ref={setCollapsedPreviewTextRef} className="min-w-0 truncate">
              {firstLineContent}
            </div>
            {expandable ? (
              <span
                className={cn(
                  "shrink-0 text-muted-foreground",
                  hideManualContinuation && "invisible",
                )}
              >
                ...
              </span>
            ) : null}
          </div>
        </div>
      ) : null;
    const compactTitle =
      compactLine === null
        ? null
        : compactLine.sender === ""
          ? compactLine.text
          : `${compactLine.sender}: ${compactLine.text}`;
    const compactTitleContent =
      compactLine === null ? null : (
        <span
          className="relative flex min-w-0 items-baseline gap-1 text-sm leading-5"
          title={compactTitle ?? undefined}
        >
          {compactLine.sender === "" ? null : (
            <span className="flex min-w-0 max-w-[40cqw] shrink-0">
              <span className="relative min-w-0">
                <span
                  ref={setCompactSenderTextRef}
                  className="block overflow-hidden whitespace-nowrap"
                >
                  {compactLine.sender}
                </span>
                {compactSenderOverflows ? (
                  <OverflowFade placement="right" tone="background" />
                ) : null}
              </span>
              <span className="shrink-0">:</span>
            </span>
          )}
          <span ref={setCollapsedPreviewTextRef} className={COMPACT_LINE_CLASS}>
            {compactLine.text}
          </span>
          {collapsedPreviewOverflows ? (
            <OverflowFade placement="right" tone="background" />
          ) : null}
        </span>
      );
    const renderBody = useCallback(
      () => (
        <div className={NESTED_TIMELINE_GROUP_LINE_CLASS_NAME}>
          <div className="pl-2 text-sm leading-relaxed text-foreground">
            {isCompact ? (
              <div className="mb-1 flex min-w-0">{sourceTitleContent}</div>
            ) : null}
            {messageText ? (
              <MarkdownPreview
                allowHtml
                content={messageText}
                imagePolicy={
                  suppressGeneratedAgentImages ? "alt-text" : "render"
                }
                linkRouting={linkRouting}
                promptMentions={{
                  mentions: messageMentions,
                  resolveMentionLink,
                }}
                threadMentions={{
                  mentions: messageMentions,
                  preserveSoftBreaks: true,
                }}
              />
            ) : (
              <p className="text-muted-foreground">
                {generatedConversationEmptyText(sourceKind)}
              </p>
            )}
            <ConversationAttachments
              align="start"
              filePaths={attachmentItems.filePaths}
              fileDetails={attachmentItems.fileDetails}
              imageItems={attachmentItems.imageItems}
              projectId={projectId}
            />
            {bodyRequestLabel ? (
              <div className="mt-1 flex items-center justify-start gap-2">
                <TurnRequestLabel turnRequest={turnRequest} />
              </div>
            ) : null}
          </div>
        </div>
      ),
      [
        attachmentItems.filePaths,
        attachmentItems.fileDetails,
        attachmentItems.imageItems,
        isCompact,
        messageMentions,
        messageText,
        linkRouting,
        projectId,
        resolveMentionLink,
        sourceKind,
        sourceTitleContent,
        suppressGeneratedAgentImages,
        bodyRequestLabel,
        turnRequest,
      ],
    );

    return (
      <ExpandableTimelineRow
        title={title}
        titleContent={compactTitleContent ?? sourceTitleContent}
        collapsedPreview={collapsedPreview}
        expandable={expandable}
        headerAriaLabel={
          compactLine === null
            ? undefined
            : `${title.plain}: ${compactLine.text}`
        }
        headerClassName={isCompact ? COMPACT_ROW_HEADER_CLASS : undefined}
        leadingIcon={leadingIcon}
        onTitleAction={onTitleAction}
        renderBody={renderBody}
      />
    );
  },
);
