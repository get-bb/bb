import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ComponentProps, CSSProperties } from "react";
import {
  AgentMessageContext,
  nearbyMessage,
  summary,
} from "./AgentMessageFrame.js";
import type { PluginProviderIconSlot } from "@/lib/plugin-slots";
import { useComposedRefs } from "@radix-ui/react-compose-refs";
import {
  compactActivityBody,
  compactActivityTitle,
} from "./compact-activity.js";
import { TimelineImageGallery } from "./TimelineImageGallery";
import type {
  ActiveTurnDisplay,
  PromptInput,
  ThreadRuntimeDisplayStatus,
} from "@bb/domain";
import type {
  TimelineParentChange,
  TimelineRow,
  TimelineSystemOperationKind,
  TimelineUserConversationRow,
} from "@bb/server-contract";
import type { ThreadChatMessageReference } from "@get-bb/plugin-sdk";
import {
  activityIntentTitleGlyph,
  assertNever,
  buildTimelineActivityIntentTitles,
  buildTimelineRowTitle,
  buildTimelineViewRows,
  createTimelineViewRowsCache,
  findActiveLatestBundleId,
  parseSentThreadMessage,
  workRowGlyph,
  workRowPluginGlyph,
  workRowPresentation,
  type BuildTimelineRowTitleOptions,
  type ThreadTellCommand,
  type BuildTimelineViewRowsOptions,
  type ThreadTimelineViewRow,
  type TimelineActivityIntentTitle,
  type TimelineTitle,
  type TimelineViewDelegationWorkRow,
  type TimelineViewTurnRow,
  type TimelineViewWorkRow,
} from "@bb/thread-view";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  collectTimelineAutoExpansionRowIds,
  deferredTimelineContentItemId,
  isNonExpandableSummary,
  isRowExpandable,
  resolveDeferredTimelineContent,
} from "@bb/client-core";
import { isRunningThreadRuntimeDisplayStatus } from "@bb/client-core";
import type {
  ThreadTimelineEditMessageHandler,
  ThreadTimelineInlineMessageEditor,
  ThreadTimelineImageViewSrcResolver,
  ThreadTimelineMessageAction,
  ThreadTimelineUnreadDividerPlacement,
  UserAttachmentImageSrcResolver,
} from "./types.js";
import {
  buildAddToChatAttachments,
  ConversationMessageContent,
} from "./ConversationMessageContent.js";
import { buildAttachmentItems } from "./ConversationAttachments.js";
import { TimelineSelectionMenu } from "./TimelineSelectionMenu.js";
import {
  readSelectedMessageMarkdown,
  type MessageProseSelection,
} from "./SelectableMessageProse.js";
import { TimelineReasoningDetail } from "./TimelineReasoningDetail.js";
import { ExpandableTimelineRow } from "./ExpandableTimelineRow.js";
import { TimelineRowBodyPlaceholder } from "./TimelineRowBodyPlaceholder.js";
import {
  usePreloadTimelineRowBody,
  useTimelineRowBodyRenderersReady,
} from "./timeline-row-body-preload.js";
import {
  TimelineDetailSourceContext,
  useTimelineDetailIdentity,
} from "./timeline-detail-identity.js";
import {
  TimelineActionRowHeader,
  TimelineLeadingIcon,
  TimelineStaticRowHeader,
  timelineRowHorizontalPaddingClassName,
  type TimelineRowHorizontalPadding,
} from "./TimelineRowHeader.js";
import {
  ExpandableTimelineTitle,
  TimelineTitleView,
  type TimelineTitleActionResolver,
} from "./TimelineTitleView.js";
import { WorkRowBody } from "./TimelineRowDetails.js";
import { PeopleNoteRow } from "./PeopleNoteRow.js";
import { useOtherPerson } from "@/hooks/queries/people-queries";
import { ToolCallDetailBlock } from "./ToolCallDetailBlock.js";
import { TimelineDetailScroll } from "./TimelineDetailScroll.js";
import { Button } from "@bb/shared-ui/button";
import { Icon, type IconName } from "@bb/shared-ui/icon";
import { presentationTintStyle } from "./presentation-display.js";
import { usePluginIconUrl } from "@/lib/plugin-logos";
import {
  PluginTimelineRendererBody,
  isPluginRenderableWorkRow,
  usePluginTimelineRenderer,
} from "./PluginTimelineRendererBody.js";
import type { PromptMentionLinkResolver } from "@bb/client-core";
import {
  TimelineScrollRestoreContext,
  useBottomAnchoredScroll,
} from "@/components/ui/bottom-anchored-scroll-body.js";
import type { ScrollPositionKeeper } from "@/components/ui/scroll-position-keeper.js";
import {
  collectSearchedMessageAncestorRowIds,
  SearchMessageLocationProvider,
  useScrollToSearchedMessage,
  useSearchMessageLocation,
} from "./useScrollToSearchedMessage.js";
import {
  isOptimisticTimelineRowId,
  timelineRowRenderSignature,
} from "@bb/client-core";
import {
  timelineRowContainmentStyle,
  topLevelTimelineRowClassName,
  useArmTopLevelTimelineRowContainment,
} from "./timeline-row-containment.js";
import { NESTED_TIMELINE_GROUP_LINE_CLASS_NAME } from "./timeline-nested-group-line.js";
import { GeneratedConversationMessage } from "./GeneratedConversationMessage.js";
import { McpSignInNoticeActions } from "./McpSignInNoticeActions.js";
import { useThreadTimelineTurnSummaryDetails } from "@/hooks/queries/thread-detail-queries";
import { useThreadTimelineNavigation } from "./ThreadTimelineNavigationContext.js";
import { type ThreadTimelineTurnSummaryDetailsQueryIdentity } from "@/hooks/queries/query-keys";
import { useSenderThreadMetadata } from "@/hooks/useSenderThreadMetadataById";
import {
  usePluginSlotKind,
  type PluginMessageActionSlot,
  type PluginMessageMetadataSlot,
} from "@/lib/plugin-slots.js";
import {
  MessageMetadata,
  type MessageMetadataProps,
} from "./MessageMetadata.js";
import {
  buildMessageActions,
  messageActionComposerHost,
  MessageActionDataContext,
  type MessageActionData,
  type MessageActionTarget,
} from "@/lib/plugin-message-actions.js";
import {
  MessageActionCollectors,
  type MessageActionDataSink,
} from "@/components/plugin/MessageActionCollectors";
import type { ExperimentalPluginActionContext } from "@get-bb/plugin-sdk";
import { useBindPluginActionContext } from "@/lib/plugin-action-context-provider";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { useSurfaceMessageActionSlots } from "@/lib/message-action-surface";
import { usePluginComposerHost } from "@/components/plugin/plugin-composer-host";
import { isPluginSideChatSenderThread } from "@/lib/side-chat-plugin.js";
import { MessageSlotRegistriesProvider } from "@/components/ui/message-markdown-slots.js";
import {
  TimelineWindowedItems,
  TimelineWindowingMeasurementsContext,
  TimelineWindowingScrollRootContext,
  type TimelineWindowedItemRenderState,
} from "./TimelineWindowedItems.js";

export interface ThreadTimelineRowsProps {
  activeTurnDisplay?: ActiveTurnDisplay;
  compactActivity?: boolean;
  messagePresentation?: PluginProviderIconSlot;
  initialExpanded?: ReadonlySet<string>;
  onEditMessage?: ThreadTimelineEditMessageHandler;
  inlineMessageEditor?: ThreadTimelineInlineMessageEditor;
  instanceMessageActions?: readonly PluginMessageActionSlot[];
  onTitleAction?: TimelineTitleActionResolver;
  projectId?: string;
  resolveMentionLink?: PromptMentionLinkResolver;
  resolveImageViewSrc?: ThreadTimelineImageViewSrcResolver;
  resolveUserAttachmentImageSrc?: UserAttachmentImageSrcResolver;
  hasOlderTimelineRows?: boolean;
  isCatchingUpTimeline?: boolean;
  isLoadingOlderTimelineRows?: boolean;
  onLoadOlderRows?: () => Promise<void> | void;
  onPinnedToLatestRows?: () => void;
  rollUpIdleLabel?: string;
  timelineRows: TimelineRow[];
  threadId?: string;
  threadRuntimeDisplayStatus: ThreadRuntimeDisplayStatus;
  unreadDividerAutoScroll?: boolean;
  unreadDividerPlacement?: ThreadTimelineUnreadDividerPlacement | null;
}

interface TimelineRendererStaticContextValue {
  compactActivity: boolean;
  getViewRows: GetTimelineViewRows;
  onEditMessage: ThreadTimelineEditMessageHandler | undefined;
  inlineMessageEditor: ThreadTimelineInlineMessageEditor | undefined;
  messageActionSlots: readonly PluginMessageActionSlot[];
  messageMetadata: readonly PluginMessageMetadataSlot[];
  reportProseSelection:
    | ((
        rowId: string,
        selection: MessageProseSelection | null,
        target: MessageActionTarget,
      ) => void)
    | undefined;
  messageActionContext: (pluginId: string) => ExperimentalPluginActionContext;
  onTitleAction: TimelineTitleActionResolver | undefined;
  projectId: string | undefined;
  resolveImageViewSrc: ThreadTimelineImageViewSrcResolver | undefined;
  resolveMentionLink: PromptMentionLinkResolver | undefined;
  resolveUserAttachmentImageSrc: UserAttachmentImageSrcResolver | undefined;
  threadId: string | undefined;
}

interface TimelineTurnStateContextValue {
  initialAutoExpandedRowIds: ReadonlySet<string>;
  liveAutoExpandedRowIds: ReadonlySet<string>;
  terminalAutoExpandedRowIds: ReadonlySet<string>;
}

interface TimelineRowsListProps {
  messagePresentation?: PluginProviderIconSlot;
  compactActivityIntents: boolean;
  hasOlderTimelineRows?: boolean;
  isCatchingUpTimeline?: boolean;
  isLoadingOlderTimelineRows?: boolean;
  onLoadOlderRows?: () => Promise<void> | void;
  onPinnedToLatestRows?: () => void;
  rows: readonly ThreadTimelineViewRow[];
  scopeActive: boolean;
  showAssistantMessageActions: boolean;
  spacing: TimelineRowsListSpacing;
  className?: string;
  unreadDividerAutoScroll: boolean;
  unreadDividerPlacement: ThreadTimelineUnreadDividerPlacement | null;
}

interface TimelineRowViewProps {
  activeLatestBundleId: string | null;
  compactActivityIntents: boolean;
  continuesRun: boolean;
  isLatestActionableMessage: boolean;
  isStreamingMessage: boolean;
  row: ThreadTimelineViewRow;
  scopeActive: boolean;
  showAssistantMessageActions: boolean;
  spacing: TimelineRowsListSpacing;
}

interface TimelineExpandableRowViewProps {
  activeLatestBundleId: string | null;
  compactActivityIntents: boolean;
  scopeActive: boolean;
  showAssistantMessageActions: boolean;
  title: TimelineTitle;
  horizontalPadding: TimelineRowHorizontalPadding;
  row: Exclude<ThreadTimelineViewRow, { kind: "conversation" }>;
}

interface TimelineExpandableBodyProps {
  activeLatestBundleId: string | null;
  compactActivityIntents: boolean;
  row: ThreadTimelineViewRow;
  showAssistantMessageActions: boolean;
}

interface TurnRowBodyProps {
  compactActivityIntents: boolean;
  row: TimelineViewTurnRow;
  showAssistantMessageActions: boolean;
}

interface TimelineSystemDetailBlockProps {
  detail: string;
  streaming: boolean;
}

interface BuildTimelineRowsListItemsArgs {
  rows: readonly ThreadTimelineViewRow[];
  scopeActive: boolean;
  unreadDividerPlacement: ThreadTimelineUnreadDividerPlacement | null;
}

interface UseLandOnUnreadDividerArgs {
  items: readonly TimelineRowsListItem[];
  positionKeeper: ScrollPositionKeeper | null;
  unreadDividerAutoScroll: boolean;
  unreadDividerPlacement: ThreadTimelineUnreadDividerPlacement | null;
}

interface UseLoadedUnreadDividerPlacementArgs {
  hasOlderRows: boolean;
  rows: readonly ThreadTimelineViewRow[];
  unreadDividerPlacement: ThreadTimelineUnreadDividerPlacement | null;
}

interface IsReadingResumeRowArgs {
  index: number;
  row: ThreadTimelineViewRow;
  settledTurnReplyIndexes: ReadonlyMap<string, number>;
}

interface ActiveSummaryTreatmentArgs {
  activeLatestBundleId: string | null;
  row: ThreadTimelineViewRow;
  scopeActive: boolean;
}

interface TimelineRowTitleRenderStateArgs extends ActiveSummaryTreatmentArgs {
  compactActivity: boolean;
  compactActivityIntents: boolean;
  rollUpIdleLabel: string | undefined;
}

const TimelineRollUpIdleLabelContext = createContext<string | undefined>(
  undefined,
);

type TimelineConversationViewRow = Extract<
  ThreadTimelineViewRow,
  { kind: "conversation" }
>;

type TimelineRowTitleRenderState =
  | {
      kind: "compact-activity-intents";
      titles: readonly TimelineActivityIntentTitle[];
    }
  | {
      kind: "row-title";
      title: TimelineTitle;
    };

type TimelineRowsListSpacing = "top-level" | "nested" | "bundle";
type TimelineRawRows = readonly TimelineRow[];
type GetTimelineViewRows = (
  rows: TimelineRawRows,
  options?: BuildTimelineViewRowsOptions,
) => ThreadTimelineViewRow[];
type TimelineRowsListItem =
  | {
      kind: "row";
      row: ThreadTimelineViewRow;
    }
  | {
      kind: "unread-divider";
      id: "thread-unread-divider";
    };

interface ConversationRowProps {
  continuesRun: boolean;
  row: TimelineConversationViewRow;
  showAssistantMessageActions: boolean;
}

interface ConversationRowStateProps extends ConversationRowProps {
  isLatestActionableMessage: boolean;
  isStreamingMessage: boolean;
}

interface ConversationRowContentProps extends ConversationRowProps {
  mobileActionDisplay: "inline" | "overflow";
  streaming: boolean;
}

const TimelineRendererStaticContext =
  createContext<TimelineRendererStaticContextValue | null>(null);
const TimelineTurnStateContext =
  createContext<TimelineTurnStateContextValue | null>(null);
const NO_MESSAGE_ACTION_DATA: MessageActionData = new Map();
const LatestActionableAssistantMessageIdContext = createContext<string | null>(
  null,
);
const LatestActionableUserMessageIdContext = createContext<string | null>(null);
const StreamingAssistantMessageIdContext = createContext<string | null>(null);
const EMPTY_ROW_ID_SET: ReadonlySet<string> = new Set<string>();
const TimelineSearchExpansionContext =
  createContext<ReadonlySet<string>>(EMPTY_ROW_ID_SET);
const TIMELINE_TERMINAL_EXPANSION_RETENTION = 24;

function useTimelineRendererStaticContext(): TimelineRendererStaticContextValue {
  const context = useContext(TimelineRendererStaticContext);
  if (!context) {
    throw new Error("Thread timeline renderer context is missing");
  }
  return context;
}

function useTimelineTurnStateContext(): TimelineTurnStateContextValue {
  const context = useContext(TimelineTurnStateContext);
  if (!context) {
    throw new Error("Thread timeline turn-state context is missing");
  }
  return context;
}

function buildTimelineRowTitleRenderState({
  activeLatestBundleId,
  compactActivity,
  compactActivityIntents,
  rollUpIdleLabel,
  row,
  scopeActive,
}: TimelineRowTitleRenderStateArgs): TimelineRowTitleRenderState {
  if (compactActivity && row.kind === "turn") {
    return { kind: "row-title", title: compactActivityTitle(row) };
  }
  if (compactActivityIntents && shouldRenderCompactActivityIntentRows(row)) {
    const titles = buildTimelineActivityIntentTitles(row);
    if (titles.length > 0) {
      return {
        kind: "compact-activity-intents",
        titles,
      };
    }
  }

  const title = buildTimelineRowTitle(row, {
    ...timelineRowTitleOptions({
      activeLatestBundleId,
      row,
      scopeActive,
    }),
    rollUpIdleLabel,
  });
  return {
    kind: "row-title",
    title,
  };
}

function areTimelineRowViewPropsEqual(
  previous: TimelineRowViewProps,
  next: TimelineRowViewProps,
): boolean {
  return (
    previous.compactActivityIntents === next.compactActivityIntents &&
    previous.continuesRun === next.continuesRun &&
    previous.isLatestActionableMessage === next.isLatestActionableMessage &&
    previous.isStreamingMessage === next.isStreamingMessage &&
    previous.scopeActive === next.scopeActive &&
    previous.showAssistantMessageActions === next.showAssistantMessageActions &&
    previous.spacing === next.spacing &&
    previous.activeLatestBundleId === next.activeLatestBundleId &&
    (previous.row === next.row ||
      timelineRowRenderSignature(previous.row) ===
        timelineRowRenderSignature(next.row))
  );
}

function areTimelineExpandableRowViewPropsEqual(
  previous: TimelineExpandableRowViewProps,
  next: TimelineExpandableRowViewProps,
): boolean {
  return (
    previous.activeLatestBundleId === next.activeLatestBundleId &&
    previous.compactActivityIntents === next.compactActivityIntents &&
    previous.scopeActive === next.scopeActive &&
    previous.showAssistantMessageActions === next.showAssistantMessageActions &&
    previous.title === next.title &&
    previous.horizontalPadding === next.horizontalPadding &&
    (previous.row === next.row ||
      timelineRowRenderSignature(previous.row) ===
        timelineRowRenderSignature(next.row))
  );
}

function areReadonlySetsEqual(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) {
      return false;
    }
  }
  return true;
}

function useStableReadonlySet(
  values: ReadonlySet<string>,
): ReadonlySet<string> {
  const [stable, setStable] = useState(values);
  if (!areReadonlySetsEqual(stable, values)) {
    setStable(values);
    return values;
  }
  return stable;
}

function accumulateTerminalRowIds(
  previous: ReadonlySet<string>,
  frontierRowIds: Iterable<string>,
): ReadonlySet<string> {
  const accumulated = new Set(previous);
  for (const id of frontierRowIds) {
    accumulated.delete(id);
    accumulated.add(id);
  }
  while (accumulated.size > TIMELINE_TERMINAL_EXPANSION_RETENTION) {
    const oldestId = accumulated.values().next().value;
    if (oldestId === undefined) {
      break;
    }
    accumulated.delete(oldestId);
  }
  return accumulated;
}

function useAccumulatedTerminalRowIds(
  frontierRowIds: Iterable<string>,
): ReadonlySet<string> {
  const [accumulation, setAccumulation] = useState(() => ({
    frontierRowIds,
    accumulated: accumulateTerminalRowIds(EMPTY_ROW_ID_SET, frontierRowIds),
  }));
  if (accumulation.frontierRowIds !== frontierRowIds) {
    const next = {
      frontierRowIds,
      accumulated: accumulateTerminalRowIds(
        accumulation.accumulated,
        frontierRowIds,
      ),
    };
    setAccumulation(next);
    return next.accumulated;
  }
  return accumulation.accumulated;
}

function useTimelineSearchExpansionRowIds(
  rows: readonly ThreadTimelineViewRow[],
): ReadonlySet<string> {
  const inheritedRowIds = useContext(TimelineSearchExpansionContext);
  const { threadId } = useTimelineRendererStaticContext();
  const { target } = useSearchMessageLocation();
  return useMemo(() => {
    if (target === null) {
      return inheritedRowIds;
    }
    if (
      threadId !== undefined &&
      target.threadId !== null &&
      target.threadId !== threadId
    ) {
      return inheritedRowIds;
    }
    const localRowIds = collectSearchedMessageAncestorRowIds(
      rows,
      target.seq,
      target.match,
    );
    if (localRowIds.size === 0) {
      return inheritedRowIds;
    }
    const combinedRowIds = new Set<string>(inheritedRowIds);
    for (const id of localRowIds) {
      combinedRowIds.add(id);
    }
    return combinedRowIds;
  }, [inheritedRowIds, rows, target, threadId]);
}

function useTimelineViewRowsCache(
  rollUpOpenStep: boolean,
): GetTimelineViewRows {
  const cache = useMemo(
    () => ({ rollUpOpenStep, rows: createTimelineViewRowsCache() }),
    [rollUpOpenStep],
  );
  return useCallback<GetTimelineViewRows>(
    (rawRows, options) =>
      buildTimelineViewRows(rawRows, { ...options, cache: cache.rows }),
    [cache],
  );
}

function shouldRenderCompactActivityIntentRows(
  row: ThreadTimelineViewRow,
): row is Extract<TimelineViewWorkRow, { workKind: "command" }> {
  return (
    row.kind === "work" &&
    row.workKind === "command" &&
    row.approvalStatus === null
  );
}

function isActiveLatestBundleSummary({
  activeLatestBundleId,
  row,
  scopeActive,
}: ActiveSummaryTreatmentArgs): boolean {
  return (
    row.kind === "bundle-summary" &&
    scopeActive &&
    row.id === activeLatestBundleId
  );
}

function timelineRowTitleOptions({
  activeLatestBundleId,
  row,
  scopeActive,
}: ActiveSummaryTreatmentArgs): BuildTimelineRowTitleOptions {
  const useActiveBundleLabel = isActiveLatestBundleSummary({
    activeLatestBundleId,
    row,
    scopeActive,
  });
  return {
    summaryStyle: row.kind === "step-summary" ? "background" : "bundle",
    workStyle: row.kind === "work" && row.inClosedStep ? "summary" : "default",
    isActiveLatestBundle: useActiveBundleLabel,
  };
}

function timelineRowHorizontalPadding(
  spacing: TimelineRowsListSpacing,
): TimelineRowHorizontalPadding {
  switch (spacing) {
    case "top-level":
    case "nested":
      return "default";
    case "bundle":
      return "flush";
  }
}

function timelineRowsListGapClassName(
  spacing: TimelineRowsListSpacing,
): string {
  switch (spacing) {
    case "top-level":
    case "nested":
      return "gap-2";
    case "bundle":
      return "gap-0";
  }
}

function findLastActionableAssistantMessageId(
  rows: readonly ThreadTimelineViewRow[],
): string | null {
  let lastMessageId: string | null = null;

  const visitRows = (candidateRows: readonly ThreadTimelineViewRow[]): void => {
    for (const row of candidateRows) {
      if (row.kind === "conversation") {
        if (row.role === "assistant") {
          lastMessageId = row.id;
        }
        continue;
      }

      if (
        row.kind === "turn" &&
        row.status === "pending" &&
        row.children !== null
      ) {
        visitRows(row.children);
      }
    }
  };

  visitRows(rows);
  return lastMessageId;
}

export function findStreamingAssistantMessageId(
  rows: readonly ThreadTimelineViewRow[],
): string | null {
  let candidateRows: readonly ThreadTimelineViewRow[] = rows;
  for (;;) {
    const lastRow = candidateRows[candidateRows.length - 1];
    if (lastRow === undefined) {
      return null;
    }
    if (lastRow.kind === "conversation") {
      return lastRow.role === "assistant" ? lastRow.id : null;
    }
    if (
      lastRow.kind === "turn" &&
      lastRow.status === "pending" &&
      lastRow.children !== null
    ) {
      candidateRows = lastRow.children;
      continue;
    }
    if (
      lastRow.kind === "work" &&
      lastRow.workKind === "delegation" &&
      lastRow.status === "pending" &&
      lastRow.childRows !== null
    ) {
      candidateRows = lastRow.childRows;
      continue;
    }
    return null;
  }
}

function findLastActionableUserMessageId(
  rows: readonly ThreadTimelineViewRow[],
  canAddAttachments: boolean,
): string | null {
  let lastMessageId: string | null = null;

  const visitRows = (candidateRows: readonly ThreadTimelineViewRow[]): void => {
    for (const row of candidateRows) {
      if (row.kind === "conversation") {
        const hasReusableAttachment =
          row.role === "user" &&
          ((row.attachments?.localFilePaths.length ?? 0) > 0 ||
            (row.attachments?.localImagePaths.length ?? 0) > 0);
        if (
          row.role === "user" &&
          row.initiator === "user" &&
          (row.text.trim().length > 0 ||
            (canAddAttachments && hasReusableAttachment))
        ) {
          lastMessageId = row.id;
        }
        continue;
      }

      if (
        row.kind === "turn" &&
        row.status === "pending" &&
        row.children !== null
      ) {
        visitRows(row.children);
      }
    }
  };

  visitRows(rows);
  return lastMessageId;
}

function ConversationRow({
  continuesRun,
  isLatestActionableMessage,
  isStreamingMessage,
  row,
  showAssistantMessageActions,
}: ConversationRowStateProps) {
  return (
    <ConversationRowContent
      continuesRun={continuesRun}
      row={row}
      showAssistantMessageActions={showAssistantMessageActions}
      mobileActionDisplay={isLatestActionableMessage ? "inline" : "overflow"}
      streaming={isStreamingMessage}
    />
  );
}

interface ConversationMessageIds {
  latestActionableAssistantMessageId: string | null;
  latestActionableUserMessageId: string | null;
  streamingAssistantMessageId: string | null;
}

function useConversationMessageIds(): ConversationMessageIds {
  const latestActionableAssistantMessageId = useContext(
    LatestActionableAssistantMessageIdContext,
  );
  const latestActionableUserMessageId = useContext(
    LatestActionableUserMessageIdContext,
  );
  const streamingAssistantMessageId = useContext(
    StreamingAssistantMessageIdContext,
  );
  return {
    latestActionableAssistantMessageId,
    latestActionableUserMessageId,
    streamingAssistantMessageId,
  };
}

function conversationRowState(
  row: ThreadTimelineViewRow,
  ids: ConversationMessageIds,
): Pick<
  TimelineRowViewProps,
  "isLatestActionableMessage" | "isStreamingMessage"
> {
  if (row.kind !== "conversation") {
    return { isLatestActionableMessage: false, isStreamingMessage: false };
  }
  const latestActionableMessageId =
    row.role === "user"
      ? ids.latestActionableUserMessageId
      : ids.latestActionableAssistantMessageId;
  return {
    isLatestActionableMessage: row.id === latestActionableMessageId,
    isStreamingMessage:
      row.role === "assistant" && row.id === ids.streamingAssistantMessageId,
  };
}

function InlineMessageEditorHost({
  editor,
}: {
  editor: ThreadTimelineInlineMessageEditor;
}) {
  const { onHostElementChange } = editor;
  return (
    <div className="ml-auto w-full max-w-[70%] max-md:max-w-full">
      <div ref={onHostElementChange} data-sent-message-inline-editor-host="" />
    </div>
  );
}

function buildEditInput(row: TimelineUserConversationRow): PromptInput[] {
  const input: PromptInput[] = [];
  if (row.text.trim().length > 0) {
    input.push({
      type: "text",
      text: row.text,
      mentions: [...row.mentions],
    });
  }
  for (const path of row.attachments?.localImagePaths ?? []) {
    input.push({ type: "localImage", path });
  }
  for (const path of row.attachments?.localFilePaths ?? []) {
    const detail = row.attachments?.localFileDetails.find(
      (file) => file.path === path,
    );
    input.push({
      type: "localFile",
      path,
      ...(detail ? { name: detail.name } : {}),
      ...(detail?.sizeBytes == null ? {} : { sizeBytes: detail.sizeBytes }),
    });
  }
  return input;
}

function isEditableUserMessage(row: TimelineUserConversationRow): boolean {
  return (
    row.initiator === "user" &&
    !row.turnRequest.isGrouped &&
    row.turnRequest.kind === "message" &&
    row.turnRequest.status === "accepted" &&
    (row.attachments?.imageUrls.length ?? 0) === 0
  );
}

const ConversationRowContent = memo(function ConversationRowContent({
  continuesRun,
  row,
  showAssistantMessageActions,
  mobileActionDisplay,
  streaming,
}: ConversationRowContentProps) {
  const composerHost = usePluginComposerHost();
  const {
    inlineMessageEditor,
    onEditMessage,
    messageActionSlots,
    messageMetadata,
    reportProseSelection,
    messageActionContext,
    onTitleAction,
    projectId,
    resolveMentionLink,
    resolveUserAttachmentImageSrc,
  } = useTimelineRendererStaticContext();
  const senderThreadMetadata = useSenderThreadMetadata(
    row.role === "user" ? row.senderThreadId : null,
  );
  const isFromOther =
    useOtherPerson(row.role === "user" ? row.senderUserId : undefined) !== null;
  const attachments = row.attachments;
  const messageImageUrls = useMemo(
    () =>
      buildAttachmentItems({
        attachments,
        projectId,
        resolveUserAttachmentImageSrc,
      })
        .imageItems.filter((item) => item.mediaType !== "video")
        .map((item) => item.src),
    [attachments, projectId, resolveUserAttachmentImageSrc],
  );
  const messageAttachments = useMemo(
    () => buildAddToChatAttachments(attachments),
    [attachments],
  );
  if (
    row.role === "user" &&
    inlineMessageEditor !== undefined &&
    inlineMessageEditor.messageId === row.id
  ) {
    return <InlineMessageEditorHost editor={inlineMessageEditor} />;
  }
  const messageReference: ThreadChatMessageReference = {
    id: row.id,
    threadId: row.threadId,
    role: row.role,
    text: row.text,
    sourceSeqEnd: row.sourceSeqEnd,
    experimental_messageSeq: row.messageSeq,
    experimental_settled:
      row.role === "user" ? row.turnRequest.status !== "pending" : !streaming,
    experimental_attachments: messageAttachments,
    experimental_imageUrls: messageImageUrls,
  };
  const actionTarget: MessageActionTarget = {
    message: messageReference,
    requestEdit:
      row.role === "user" &&
      onEditMessage !== undefined &&
      isEditableUserMessage(row)
        ? () =>
            onEditMessage({
              messageId: row.id,
              expectedRequestSequence: row.sourceSeqStart,
              input: buildEditInput(row),
            })
        : null,
  };
  const actions = {
    slots: messageActionSlots,
    target: actionTarget,
    composerHost,
    actionContext: messageActionContext,
  };
  const metadata: MessageMetadataProps = {
    slots: messageMetadata,
    id: row.id,
    threadId: row.threadId,
    messageSeq: row.messageSeq,
    createdAt: row.startedAt,
    turnId: row.turnId,
    ...(row.role === "user"
      ? { role: "user", initiator: row.initiator }
      : { role: "assistant" }),
  };
  if (row.role === "user") {
    return (
      <>
        <MessageMetadata
          placement="above"
          isFromOther={isFromOther}
          {...metadata}
        />
        <ConversationMessageContent
          attachments={row.attachments}
          initiator={row.initiator}
          mentions={row.mentions}
          mobileActionDisplay={mobileActionDisplay}
          projectId={projectId}
          resolveMentionLink={resolveMentionLink}
          resolveUserAttachmentImageSrc={resolveUserAttachmentImageSrc}
          role="user"
          onTitleAction={onTitleAction}
          senderThreadId={row.senderThreadId}
          senderUserId={row.senderUserId}
          continuesRun={continuesRun}
          senderThreadProjectId={senderThreadMetadata?.projectId}
          senderThreadTitle={senderThreadMetadata?.title ?? null}
          senderIsPluginSideChat={isPluginSideChatSenderThread(
            senderThreadMetadata,
          )}
          systemMessageKind={row.systemMessageKind}
          systemMessageSubject={row.systemMessageSubject}
          actions={actions}
          actionMetadata={
            <MessageMetadata placement="actionRow" {...metadata} />
          }
          text={row.text}
          timestamp={row.startedAt}
          threadId={row.threadId}
          turnRequest={row.turnRequest}
        />
      </>
    );
  }
  const onSelectProse =
    reportProseSelection === undefined
      ? undefined
      : (selection: MessageProseSelection | null) =>
          reportProseSelection(
            row.id,
            selection === null
              ? null
              : { ...selection, sourceSeqEnd: row.sourceSeqEnd },
            actionTarget,
          );
  return (
    <>
      <MessageMetadata placement="above" {...metadata} />
      <ConversationMessageContent
        attachments={row.attachments}
        id={row.id}
        onSelectProse={onSelectProse}
        actions={actions}
        actionMetadata={<MessageMetadata placement="actionRow" {...metadata} />}
        projectId={projectId}
        resolveUserAttachmentImageSrc={resolveUserAttachmentImageSrc}
        role="assistant"
        showActions={showAssistantMessageActions}
        mobileActionDisplay={mobileActionDisplay}
        streaming={streaming}
        text={row.text}
        timestamp={row.startedAt}
        threadId={row.threadId}
        turnId={row.turnId}
      />
    </>
  );
});

function TimelineUnreadDivider() {
  return (
    <div
      role="separator"
      aria-label="New messages"
      className={cn(
        "flex items-center gap-2 px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-timeline-accent",
      )}
      data-testid="thread-unread-divider"
    >
      <span className="shrink-0">New</span>
      <span className="h-px min-w-0 flex-1 bg-timeline-accent" aria-hidden />
    </div>
  );
}

function TimelineSystemDetailBlock({
  detail,
  streaming,
}: TimelineSystemDetailBlockProps) {
  return (
    <TimelineDetailScroll
      size="base"
      streaming={streaming}
      className="overflow-hidden rounded-lg border border-border bg-card"
    >
      <pre className="whitespace-pre-wrap break-words px-4 py-3 font-mono text-xs leading-tight text-subtle-foreground opacity-70">
        {detail}
      </pre>
    </TimelineDetailScroll>
  );
}

function TimelineExpandableBody(props: TimelineExpandableBodyProps) {
  const { row } = props;
  const { threadId } = useTimelineRendererStaticContext();
  const itemId = deferredTimelineContentItemId(row);
  const [lastInlineRow, setLastInlineRow] = useState(
    itemId === null ? row : null,
  );
  if (itemId === null && row !== lastInlineRow) {
    setLastInlineRow(row);
  }
  const preloadBody = usePreloadTimelineRowBody(row, threadId);
  useEffect(() => {
    preloadBody();
  }, [preloadBody]);
  const deferred = useTimelineDetailRows(
    useTimelineDetailIdentity(row, threadId, itemId ?? ""),
    itemId !== null,
  );
  const resolved =
    itemId !== null && deferred.rows !== undefined
      ? resolveDeferredTimelineContent(row, deferred.rows)
      : null;
  const displayRow =
    itemId === null
      ? row
      : (resolved ??
        (lastInlineRow !== null && lastInlineRow.id === row.id
          ? lastInlineRow
          : null));
  const renderersReady = useTimelineRowBodyRenderersReady(row);

  if (displayRow !== null && renderersReady) {
    return <TimelineExpandableBodyContent {...props} row={displayRow} />;
  }
  if (
    displayRow === null &&
    (deferred.isError || deferred.rows !== undefined)
  ) {
    return (
      <TimelineDetailLoadError
        horizontalPadding="flush"
        label="Failed to load details."
        onRetry={deferred.retry}
      />
    );
  }
  return <TimelineRowBodyPlaceholder />;
}

function TimelineExpandableBodyContent({
  activeLatestBundleId,
  compactActivityIntents,
  row,
  showAssistantMessageActions,
}: TimelineExpandableBodyProps) {
  const { projectId, resolveImageViewSrc } = useTimelineRendererStaticContext();
  const workspaceRootPath = useThreadTimelineNavigation()?.workspaceRootPath;

  switch (row.kind) {
    case "bundle-summary":
    case "step-summary": {
      const list = (
        <TimelineRowsList
          rows={row.children}
          scopeActive={false}
          showAssistantMessageActions={showAssistantMessageActions}
          compactActivityIntents={true}
          spacing="bundle"
          unreadDividerAutoScroll={false}
          unreadDividerPlacement={null}
        />
      );
      if (!isNonExpandableSummary(row.children)) {
        return list;
      }
      const isFrontier =
        row.kind === "bundle-summary" && row.id === activeLatestBundleId;
      return (
        <TimelineDetailScroll size="summary" streaming={isFrontier}>
          {list}
        </TimelineDetailScroll>
      );
    }
    case "turn":
      return (
        <TurnRowBody
          row={row}
          compactActivityIntents={compactActivityIntents}
          showAssistantMessageActions={
            showAssistantMessageActions && row.status === "pending"
          }
        />
      );
    case "work":
      if (row.workKind === "delegation") {
        return <DelegationRowBody row={row} />;
      }
      return (
        <WorkRowBodyWithPluginRenderer
          projectId={projectId}
          row={row}
          resolveImageViewSrc={resolveImageViewSrc}
          workspaceRootPath={workspaceRootPath}
        />
      );
    case "system":
      if (row.systemKind === "operation" && row.operationKind === "reasoning") {
        return row.detail ? (
          <TimelineReasoningDetail
            text={row.detail}
            streaming={row.status === "pending"}
          />
        ) : null;
      }
      return row.detail ? (
        <TimelineSystemDetailBlock
          detail={row.detail}
          streaming={row.status === "pending"}
        />
      ) : null;
    case "conversation":
      return null;
    default:
      return assertNever(row);
  }
}

function WorkRowBodyWithPluginRenderer({
  projectId,
  row,
  resolveImageViewSrc,
  workspaceRootPath,
}: {
  projectId: string | undefined;
  row: TimelineViewWorkRow;
  resolveImageViewSrc: ThreadTimelineImageViewSrcResolver | undefined;
  workspaceRootPath: string | undefined;
}) {
  const slot = usePluginTimelineRenderer(row);
  const original = useCallback(
    () => (
      <WorkRowBody
        projectId={projectId}
        row={row}
        resolveImageViewSrc={resolveImageViewSrc}
        workspaceRootPath={workspaceRootPath}
      />
    ),
    [projectId, resolveImageViewSrc, row, workspaceRootPath],
  );
  if (slot !== null && isPluginRenderableWorkRow(row)) {
    return (
      <PluginTimelineRendererBody row={row} slot={slot} original={original} />
    );
  }
  return original();
}

function TurnRowBody({
  compactActivityIntents,
  row,
  showAssistantMessageActions,
}: TurnRowBodyProps) {
  if (row.children === null) {
    return (
      <LazyTurnRowBody
        compactActivityIntents={compactActivityIntents}
        row={row}
        showAssistantMessageActions={showAssistantMessageActions}
      />
    );
  }

  return (
    <TimelineRowsList
      rows={row.children}
      scopeActive={false}
      showAssistantMessageActions={showAssistantMessageActions}
      compactActivityIntents={compactActivityIntents}
      spacing="nested"
      className={NESTED_TIMELINE_GROUP_LINE_CLASS_NAME}
      unreadDividerAutoScroll={false}
      unreadDividerPlacement={null}
    />
  );
}

function useTimelineDetailRows(
  identity: ThreadTimelineTurnSummaryDetailsQueryIdentity,
  enabled: boolean,
) {
  const {
    data,
    fetchNextPage,
    hasNextPage,
    isError,
    isFetchingNextPage,
    refetch,
  } = useThreadTimelineTurnSummaryDetails(identity, { enabled });
  const retry = useCallback((): void => {
    void refetch();
  }, [refetch]);
  const loadEarlier = useCallback((): void => {
    void fetchNextPage();
  }, [fetchNextPage]);
  return {
    hasEarlierRows: hasNextPage,
    isError,
    isLoadingEarlierRows: isFetchingNextPage,
    loadEarlier,
    retry,
    rows: data,
  };
}

function TimelineDetailLoadError({
  horizontalPadding,
  label,
  onRetry,
}: {
  horizontalPadding: TimelineRowHorizontalPadding;
  label: string;
  onRetry: () => void;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 text-sm text-destructive-text",
        timelineRowHorizontalPaddingClassName(horizontalPadding),
      )}
    >
      <span>{label}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onRetry}
        className="h-7 cursor-pointer border-destructive px-2 text-destructive hover:text-destructive"
      >
        <Icon name="RotateCcw" />
        Retry
      </Button>
    </div>
  );
}

function LoadEarlierTimelineDetailRow({
  isLoading,
  onClick,
}: {
  isLoading: boolean;
  onClick: () => void;
}) {
  return (
    <TimelineActionRowHeader
      disabled={isLoading}
      onClick={onClick}
      summaryClassName={PAST_ROW_DIM_CLASS_NAME}
    >
      {isLoading ? "Loading earlier activity..." : "Load earlier activity"}
    </TimelineActionRowHeader>
  );
}

function LazyTurnRowBody({
  compactActivityIntents,
  row,
  showAssistantMessageActions,
}: TurnRowBodyProps) {
  const { getViewRows, threadId } = useTimelineRendererStaticContext();
  const detail = useTimelineDetailRows(
    useTimelineDetailIdentity(row, threadId, null),
    true,
  );
  const rows = detail.rows
    ? getViewRows(detail.rows, { closedScope: true })
    : null;

  return (
    <div
      className={cn(
        NESTED_TIMELINE_GROUP_LINE_CLASS_NAME,
        "flex flex-col gap-2",
      )}
    >
      {rows ? (
        <>
          {detail.hasEarlierRows ? (
            <LoadEarlierTimelineDetailRow
              isLoading={detail.isLoadingEarlierRows}
              onClick={detail.loadEarlier}
            />
          ) : null}
          <TimelineRowsList
            rows={rows}
            scopeActive={false}
            showAssistantMessageActions={showAssistantMessageActions}
            compactActivityIntents={compactActivityIntents}
            spacing="nested"
            unreadDividerAutoScroll={false}
            unreadDividerPlacement={null}
          />
        </>
      ) : detail.isError ? (
        <TimelineDetailLoadError
          horizontalPadding="default"
          label="Failed to load turn details."
          onRetry={detail.retry}
        />
      ) : (
        <TimelineStaticRowHeader>
          <span className={PAST_ROW_DIM_CLASS_NAME}>
            Loading turn details...
          </span>
        </TimelineStaticRowHeader>
      )}
    </div>
  );
}

function findDelegationViewRow(
  rows: readonly ThreadTimelineViewRow[],
  callId: string,
): TimelineViewDelegationWorkRow | null {
  for (const row of rows) {
    if (
      row.kind === "work" &&
      row.workKind === "delegation" &&
      row.callId === callId
    ) {
      return row;
    }
  }
  return null;
}

function DeferredDelegationChildRows({
  fallbackRows,
  row,
}: {
  fallbackRows: readonly ThreadTimelineViewRow[] | null;
  row: TimelineViewDelegationWorkRow;
}) {
  const { getViewRows, threadId } = useTimelineRendererStaticContext();
  const detail = useTimelineDetailRows(
    useTimelineDetailIdentity(row, threadId, row.callId),
    true,
  );
  const loadedRows = detail.rows
    ? (findDelegationViewRow(
        getViewRows(detail.rows, { closedScope: true }),
        row.callId,
      )?.childRows ?? [])
    : null;
  const rows = loadedRows ?? fallbackRows;

  if (rows === null && detail.isError) {
    return (
      <TimelineDetailLoadError
        horizontalPadding="default"
        label="Failed to load subagent activity."
        onRetry={detail.retry}
      />
    );
  }
  if (rows === null) {
    return (
      <TimelineStaticRowHeader>
        <span className={PAST_ROW_DIM_CLASS_NAME}>
          Loading subagent activity...
        </span>
      </TimelineStaticRowHeader>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {loadedRows !== null && detail.hasEarlierRows ? (
        <LoadEarlierTimelineDetailRow
          isLoading={detail.isLoadingEarlierRows}
          onClick={detail.loadEarlier}
        />
      ) : null}
      {rows.length > 0 ? (
        <TimelineRowsList
          rows={rows}
          scopeActive={false}
          showAssistantMessageActions={false}
          compactActivityIntents={false}
          spacing="nested"
          unreadDividerAutoScroll={false}
          unreadDividerPlacement={null}
        />
      ) : null}
    </div>
  );
}

function DelegationRowBody({ row }: { row: TimelineViewDelegationWorkRow }) {
  const { projectId, resolveUserAttachmentImageSrc } =
    useTimelineRendererStaticContext();
  const detailIdentity = useTimelineDetailIdentity(row, row.threadId, null);
  const delegationActive = row.status === "pending";
  const [lastInlineChildRows, setLastInlineChildRows] = useState(row.childRows);
  if (row.childRows !== null && row.childRows !== lastInlineChildRows) {
    setLastInlineChildRows(row.childRows);
  }

  return (
    <TimelineDetailScroll
      size="delegation"
      streaming={delegationActive}
      className={NESTED_TIMELINE_GROUP_LINE_CLASS_NAME}
    >
      <TimelineDetailSourceContext.Provider value={detailIdentity}>
        <div className="flex flex-col gap-3">
          {row.toolArgs === undefined ? null : (
            <ToolCallDetailBlock
              toolName={row.toolName}
              args={row.toolArgs}
              output=""
            />
          )}
          {row.childRows === null ? (
            <DeferredDelegationChildRows
              fallbackRows={lastInlineChildRows}
              row={row}
            />
          ) : row.childRows.length > 0 ? (
            <TimelineRowsList
              rows={row.childRows}
              scopeActive={delegationActive}
              showAssistantMessageActions={false}
              compactActivityIntents={false}
              spacing="nested"
              unreadDividerAutoScroll={false}
              unreadDividerPlacement={null}
            />
          ) : null}
          {row.output.trim().length > 0 ? (
            <ConversationMessageContent
              attachments={null}
              id={row.id}
              projectId={projectId}
              resolveUserAttachmentImageSrc={resolveUserAttachmentImageSrc}
              role="assistant"
              showActions={false}
              mobileActionDisplay="overflow"
              streaming={delegationActive}
              text={row.output}
              timestamp={row.startedAt}
              threadId={row.threadId}
              turnId={row.turnId}
            />
          ) : null}
        </div>
      </TimelineDetailSourceContext.Provider>
    </TimelineDetailScroll>
  );
}

export const PAST_ROW_DIM_CLASS_NAME = "opacity-40";

const WARNING_ROW_ICON_STYLE: CSSProperties = { color: "var(--warning-text)" };

function isWarningRow(row: ThreadTimelineViewRow): boolean {
  return (
    row.kind === "system" &&
    row.systemKind === "operation" &&
    (row.operationKind === "warning" || row.operationKind === "deprecation")
  );
}

export function pastRowDimClassName({
  activeLatestBundleId,
  row,
  scopeActive,
}: ActiveSummaryTreatmentArgs): string | undefined {
  if (isActiveLatestBundleSummary({ activeLatestBundleId, row, scopeActive })) {
    return undefined;
  }
  switch (row.kind) {
    case "system":
      if (isWarningRow(row)) return undefined;
      return row.status === "completed" ? PAST_ROW_DIM_CLASS_NAME : undefined;
    case "work":
      return row.status === "completed" || row.status === "error"
        ? PAST_ROW_DIM_CLASS_NAME
        : undefined;
    case "turn":
    case "bundle-summary":
    case "step-summary":
      return row.status === "completed" ? PAST_ROW_DIM_CLASS_NAME : undefined;
    case "conversation":
      return undefined;
  }
}

function leadingIconForWorkRow(
  row: ThreadTimelineViewRow,
): IconName | undefined {
  if (row.kind !== "work") {
    return undefined;
  }
  return workRowGlyph(row, (glyph): glyph is string => glyph.length > 0);
}

function systemOperationLeadingIcon(
  operationKind: TimelineSystemOperationKind,
  parentChangeAction: TimelineParentChange["action"] | null,
): IconName | undefined {
  switch (operationKind) {
    case "reasoning":
      return "AiBrain01";
    case "parent-change":
      return parentChangeAction === "release" ? "UserRound" : "ChildThread";
    case "thread-provisioning":
      return "Terminal";
    case "thread-interrupted":
      return "AlertCircle";
    case "compaction":
      return "CircleArrowShrink";
    case "context-clear":
      return "Clean";
    case "warning":
    case "deprecation":
      return "AlertTriangle";
    case "generic":
    case "provider-unhandled":
      return undefined;
    default:
      return assertNever(operationKind);
  }
}

function leadingIconForSystemRow(
  row: ThreadTimelineViewRow,
): IconName | undefined {
  if (row.kind !== "system" || row.systemKind !== "operation") {
    return undefined;
  }
  return systemOperationLeadingIcon(
    row.operationKind,
    row.operationKind === "parent-change" ? row.parentChange.action : null,
  );
}

function leadingIconForRow(row: ThreadTimelineViewRow): IconName | undefined {
  return leadingIconForWorkRow(row) ?? leadingIconForSystemRow(row);
}

function leadingIconStyleForRow(
  row: ThreadTimelineViewRow,
): CSSProperties | undefined {
  if (isWarningRow(row)) {
    return WARNING_ROW_ICON_STYLE;
  }
  if (row.kind !== "work") {
    return undefined;
  }
  return presentationTintStyle(workRowPresentation(row));
}

function useLeadingIconUrlForRow(
  row: ThreadTimelineViewRow,
): string | undefined {
  return usePluginIconUrl(
    row.kind === "work" ? workRowPluginGlyph(row) : undefined,
  );
}

type GeneratedMessageProps = ComponentProps<
  typeof GeneratedConversationMessage
>;
const NO_ATTACHMENTS: GeneratedMessageProps["attachmentItems"] = {
  filePaths: [],
  fileDetails: [],
  imageItems: [],
};
const NO_MENTIONS: GeneratedMessageProps["mentions"] = [];
const ACCEPTED_MESSAGE: GeneratedMessageProps["turnRequest"] = {
  isGrouped: false,
  kind: "message",
  status: "accepted",
};

function SentThreadMessageRow({
  message,
  sentAt,
}: {
  message: ThreadTellCommand;
  sentAt: number;
}) {
  const context = useTimelineRendererStaticContext();
  const recipient = useSenderThreadMetadata(message.threadId);
  return (
    <GeneratedConversationMessage
      attachmentItems={NO_ATTACHMENTS}
      automationLink={null}
      mentions={NO_MENTIONS}
      onTitleAction={context.onTitleAction}
      projectId={context.projectId}
      resolveMentionLink={context.resolveMentionLink}
      sourceIsPluginSideChat={false}
      sourceKind="agent-recipient"
      sourceName={recipient?.title ?? "Agent"}
      sourceProjectId={recipient?.projectId ?? null}
      sourceThreadId={message.threadId}
      systemMessageKind="unlabeled"
      systemMessageSubject={null}
      text={message.message}
      threadId={context.threadId}
      timestamp={sentAt}
      turnRequest={ACCEPTED_MESSAGE}
    />
  );
}

function TimelineRowView({
  activeLatestBundleId,
  compactActivityIntents,
  continuesRun,
  isLatestActionableMessage,
  isStreamingMessage,
  row,
  scopeActive,
  showAssistantMessageActions,
  spacing,
}: TimelineRowViewProps) {
  const horizontalPadding = timelineRowHorizontalPadding(spacing);
  const { onTitleAction, compactActivity } = useTimelineRendererStaticContext();
  const rollUpIdleLabel = useContext(TimelineRollUpIdleLabelContext);
  const titleState = buildTimelineRowTitleRenderState({
    activeLatestBundleId,
    compactActivity,
    compactActivityIntents,
    rollUpIdleLabel,
    row,
    scopeActive,
  });
  const pluginRendererSlot = usePluginTimelineRenderer(
    row.kind === "work" ? row : null,
  );
  const staticLeadingIconUrl = useLeadingIconUrlForRow(row);

  if (row.kind === "conversation") {
    return (
      <ConversationRow
        continuesRun={continuesRun}
        isLatestActionableMessage={isLatestActionableMessage}
        isStreamingMessage={isStreamingMessage}
        row={row}
        showAssistantMessageActions={showAssistantMessageActions}
      />
    );
  }

  if (
    row.kind === "system" &&
    row.systemKind === "operation" &&
    row.operationKind === "generic" &&
    row.senderUserId !== undefined
  ) {
    return (
      <PeopleNoteRow
        continuesRun={continuesRun}
        senderUserId={row.senderUserId}
        text={row.detail ?? ""}
        timestamp={row.startedAt}
      />
    );
  }

  const sentThreadMessage =
    row.kind === "work" && row.workKind === "command"
      ? parseSentThreadMessage(row)
      : null;
  if (sentThreadMessage !== null) {
    return (
      <SentThreadMessageRow
        message={sentThreadMessage}
        sentAt={row.startedAt}
      />
    );
  }

  if (titleState.kind === "compact-activity-intents") {
    return (
      <>
        {titleState.titles.map((entry) => (
          <TimelineStaticRowHeader
            key={entry.id}
            horizontalPadding={horizontalPadding}
            className={pastRowDimClassName({
              activeLatestBundleId,
              row,
              scopeActive,
            })}
          >
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
              <Icon
                name={activityIntentTitleGlyph(entry)}
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <TimelineTitleView
                title={entry.title}
                onTitleAction={onTitleAction}
              />
            </span>
          </TimelineStaticRowHeader>
        ))}
      </>
    );
  }

  if (!isRowExpandable(row) && pluginRendererSlot === null) {
    const staticLeadingIcon = leadingIconForRow(row);
    const staticLeadingIconStyle = leadingIconStyleForRow(row);
    const TitleView =
      row.kind === "system" ? ExpandableTimelineTitle : TimelineTitleView;
    return (
      <TimelineStaticRowHeader
        horizontalPadding={horizontalPadding}
        className={pastRowDimClassName({
          activeLatestBundleId,
          row,
          scopeActive,
        })}
      >
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
          <TimelineLeadingIcon
            icon={staticLeadingIcon}
            iconUrl={staticLeadingIconUrl}
            style={staticLeadingIconStyle}
          />
          <TitleView title={titleState.title} onTitleAction={onTitleAction} />
        </span>
      </TimelineStaticRowHeader>
    );
  }

  const expandableRow = (
    <MemoizedTimelineExpandableRowView
      activeLatestBundleId={activeLatestBundleId}
      row={row}
      scopeActive={scopeActive}
      showAssistantMessageActions={showAssistantMessageActions}
      title={titleState.title}
      horizontalPadding={horizontalPadding}
      compactActivityIntents={compactActivityIntents}
    />
  );
  if (
    row.kind === "system" &&
    row.systemKind === "operation" &&
    row.operationKind === "warning" &&
    row.mcpSignIn !== undefined
  ) {
    return (
      <>
        {expandableRow}
        <McpSignInNoticeActions
          server={row.mcpSignIn.server}
          threadId={row.threadId}
        />
      </>
    );
  }
  return expandableRow;
}

const MemoizedTimelineRowView = memo(
  TimelineRowView,
  areTimelineRowViewPropsEqual,
);

function TimelineExpandableRowView({
  activeLatestBundleId,
  compactActivityIntents,
  scopeActive,
  showAssistantMessageActions,
  title,
  horizontalPadding,
  row,
}: TimelineExpandableRowViewProps) {
  const { onTitleAction, threadId, compactActivity } =
    useTimelineRendererStaticContext();
  const isActivity = compactActivity && row.kind === "turn";
  const bodyRow = isActivity ? compactActivityBody(row) : row;
  const preloadBody = usePreloadTimelineRowBody(bodyRow, threadId);
  const {
    initialAutoExpandedRowIds,
    liveAutoExpandedRowIds,
    terminalAutoExpandedRowIds,
  } = useTimelineTurnStateContext();
  const searchExpandedRowIds = useContext(TimelineSearchExpansionContext);
  const renderBody = useCallback(
    () => (
      <TimelineExpandableBody
        activeLatestBundleId={activeLatestBundleId}
        row={bodyRow}
        compactActivityIntents={compactActivityIntents}
        showAssistantMessageActions={showAssistantMessageActions}
      />
    ),
    [
      activeLatestBundleId,
      compactActivityIntents,
      bodyRow,
      showAssistantMessageActions,
    ],
  );

  const leadingIcon = leadingIconForRow(row);
  const leadingIconUrl = useLeadingIconUrlForRow(row);
  const leadingIconStyle = leadingIconStyleForRow(row);

  return (
    <ExpandableTimelineRow
      showChevron={isActivity}
      headerClassName={isActivity ? "min-h-7" : undefined}
      reasoningExpansionKey={
        isActivity
          ? row.id
          : row.kind === "system" &&
              row.systemKind === "operation" &&
              row.operationKind === "reasoning"
            ? (row.reasoningId ?? row.id)
            : undefined
      }
      title={title}
      summaryClassName={
        isActivity || (compactActivity && row.status === "error")
          ? undefined
          : pastRowDimClassName({
              activeLatestBundleId,
              row,
              scopeActive,
            })
      }
      horizontalPadding={horizontalPadding}
      leadingIcon={leadingIcon}
      leadingIconFallback={
        row.kind === "work"
          ? workRowGlyph(row, (glyph): glyph is never => false)
          : undefined
      }
      leadingIconUrl={leadingIconUrl}
      leadingIconStyle={leadingIconStyle}
      autoExpanded={
        liveAutoExpandedRowIds.has(row.id) ||
        initialAutoExpandedRowIds.has(row.id)
      }
      forceExpanded={searchExpandedRowIds.has(row.id)}
      terminalAutoExpanded={terminalAutoExpandedRowIds.has(row.id)}
      onTitleAction={onTitleAction}
      onIntent={preloadBody}
      renderBody={renderBody}
    />
  );
}

const MemoizedTimelineExpandableRowView = memo(
  TimelineExpandableRowView,
  areTimelineExpandableRowViewPropsEqual,
);

export function useLoadedUnreadDividerPlacement({
  hasOlderRows,
  rows,
  unreadDividerPlacement,
}: UseLoadedUnreadDividerPlacementArgs): ThreadTimelineUnreadDividerPlacement | null {
  const [unplaceablePlacement, setUnplaceablePlacement] =
    useState<ThreadTimelineUnreadDividerPlacement | null>(null);
  const firstRow = rows[0];
  const isUnplaceable =
    unreadDividerPlacement !== null &&
    (unreadDividerPlacement === unplaceablePlacement ||
      (hasOlderRows &&
        firstRow !== undefined &&
        firstRow.startedAt > unreadDividerPlacement.cutoffAt));
  if (isUnplaceable && unreadDividerPlacement !== unplaceablePlacement) {
    setUnplaceablePlacement(unreadDividerPlacement);
  }
  return isUnplaceable ? null : unreadDividerPlacement;
}

function useLandOnUnreadDivider({
  items,
  positionKeeper,
  unreadDividerAutoScroll,
  unreadDividerPlacement,
}: UseLandOnUnreadDividerArgs): void {
  const landedPlacementRef =
    useRef<ThreadTimelineUnreadDividerPlacement | null>(null);
  const divider = items.find((item) => item.kind === "unread-divider");
  const dividerId = divider?.id ?? null;

  useLayoutEffect(() => {
    if (
      !unreadDividerAutoScroll ||
      unreadDividerPlacement === null ||
      dividerId === null ||
      positionKeeper === null ||
      landedPlacementRef.current === unreadDividerPlacement
    ) {
      return;
    }
    landedPlacementRef.current = unreadDividerPlacement;
    if (positionKeeper.hasUserScrolled()) return;
    positionKeeper.restore({
      rowId: dividerId,
      offsetWithinRow: 0,
      atBottom: false,
    });
  }, [
    dividerId,
    positionKeeper,
    unreadDividerAutoScroll,
    unreadDividerPlacement,
  ]);
}

function findUnreadDividerIndex({
  rows,
  scopeActive,
  unreadDividerPlacement,
}: BuildTimelineRowsListItemsArgs): number {
  if (unreadDividerPlacement === null) {
    return -1;
  }

  const { cutoffAt } = unreadDividerPlacement;
  const firstNewIndex = rows.findIndex((row) =>
    isNewRowAfterCutoff(row, cutoffAt),
  );
  if (firstNewIndex === -1) {
    return firstNewIndex;
  }
  const settledTurnReplyIndexes = findSettledTurnReplyIndexes(
    rows,
    scopeActive,
  );
  const resumeIndex = rows.findIndex(
    (row, index) =>
      index >= firstNewIndex &&
      isNewRowAfterCutoff(row, cutoffAt) &&
      isReadingResumeRow({ index, row, settledTurnReplyIndexes }),
  );
  return resumeIndex === -1 ? firstNewIndex : resumeIndex;
}

function isUserAuthoredConversationRow(row: ThreadTimelineViewRow): boolean {
  return (
    row.kind === "conversation" &&
    row.role === "user" &&
    row.initiator === "user"
  );
}

function isNewRowAfterCutoff(
  row: ThreadTimelineViewRow,
  cutoffAt: number,
): boolean {
  return row.startedAt > cutoffAt && !isUserAuthoredConversationRow(row);
}

interface TimelineRowKeys {
  keyByRowId: ReadonlyMap<string, string>;
  rows: readonly ThreadTimelineViewRow[];
}

const NO_TIMELINE_ROW_KEY_ALIASES: ReadonlyMap<string, string> = new Map();

function timelineRowText(row: ThreadTimelineViewRow): string | null {
  return row.kind === "conversation" ? row.text : null;
}

function carryOptimisticTimelineRowKeys(
  previous: TimelineRowKeys,
  rows: readonly ThreadTimelineViewRow[],
): ReadonlyMap<string, string> {
  const rowIds = new Set(rows.map((row) => row.id));
  const previousRowIds = new Set(previous.rows.map((row) => row.id));
  const vanishedOptimisticRows = previous.rows.filter(
    (row) => isOptimisticTimelineRowId(row.id) && !rowIds.has(row.id),
  );
  const keyByRowId = new Map<string, string>();
  const unmatchedRows: ThreadTimelineViewRow[] = [];
  for (const row of rows) {
    const carried = previous.keyByRowId.get(row.id);
    if (carried !== undefined) {
      keyByRowId.set(row.id, carried);
    } else if (
      !previousRowIds.has(row.id) &&
      isUserAuthoredConversationRow(row)
    ) {
      unmatchedRows.push(row);
    }
  }
  const takeKey = (row: ThreadTimelineViewRow, optimisticIndex: number) => {
    const [optimistic] = vanishedOptimisticRows.splice(optimisticIndex, 1);
    if (optimistic !== undefined) {
      keyByRowId.set(
        row.id,
        previous.keyByRowId.get(optimistic.id) ?? optimistic.id,
      );
    }
  };
  const stillUnmatched = unmatchedRows.filter((row) => {
    const index = vanishedOptimisticRows.findIndex(
      (optimistic) => timelineRowText(optimistic) === timelineRowText(row),
    );
    if (index === -1) {
      return true;
    }
    takeKey(row, index);
    return false;
  });
  if (stillUnmatched.length === 1 && vanishedOptimisticRows.length === 1) {
    takeKey(stillUnmatched[0]!, 0);
  }
  return keyByRowId.size === 0 ? NO_TIMELINE_ROW_KEY_ALIASES : keyByRowId;
}

function useTimelineRowKeys(
  rows: readonly ThreadTimelineViewRow[],
): ReadonlyMap<string, string> {
  const [rowKeys, setRowKeys] = useState<TimelineRowKeys>(() => ({
    keyByRowId: NO_TIMELINE_ROW_KEY_ALIASES,
    rows,
  }));
  if (rowKeys.rows === rows) {
    return rowKeys.keyByRowId;
  }
  if (
    rowKeys.keyByRowId.size === 0 &&
    !rowKeys.rows.some((row) => isOptimisticTimelineRowId(row.id)) &&
    !rows.some((row) => isOptimisticTimelineRowId(row.id))
  ) {
    return NO_TIMELINE_ROW_KEY_ALIASES;
  }
  const next = {
    keyByRowId: carryOptimisticTimelineRowKeys(rowKeys, rows),
    rows,
  };
  setRowKeys(next);
  return next.keyByRowId;
}

function isTurnReplyRow(row: ThreadTimelineViewRow): boolean {
  if (row.kind === "conversation") {
    return row.role === "assistant";
  }
  return row.kind === "system" && row.systemKind === "error";
}

function findSettledTurnReplyIndexes(
  rows: readonly ThreadTimelineViewRow[],
  scopeActive: boolean,
): Map<string, number> {
  const runningTurnId = scopeActive ? (rows.at(-1)?.turnId ?? null) : null;
  const replyIndexes = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    if (row.turnId === null || row.turnId === runningTurnId) {
      continue;
    }
    if (isTurnReplyRow(row)) {
      replyIndexes.set(row.turnId, index);
    }
  }
  return replyIndexes;
}

function isReadingResumeRow({
  index,
  row,
  settledTurnReplyIndexes,
}: IsReadingResumeRowArgs): boolean {
  if (row.kind === "system") {
    return row.systemKind === "error";
  }
  const replyIndex =
    row.turnId === null ? undefined : settledTurnReplyIndexes.get(row.turnId);
  if (replyIndex === undefined || index >= replyIndex) {
    return true;
  }
  return (
    row.kind === "conversation" &&
    row.role === "user" &&
    row.turnRequest.kind !== "steer"
  );
}

export function buildTimelineRowsListItems({
  rows,
  scopeActive,
  unreadDividerPlacement,
}: BuildTimelineRowsListItemsArgs): TimelineRowsListItem[] {
  const items: TimelineRowsListItem[] = [];
  const dividerIndex = findUnreadDividerIndex({
    rows,
    scopeActive,
    unreadDividerPlacement,
  });

  for (const [index, row] of rows.entries()) {
    if (index === dividerIndex) {
      items.push({ kind: "unread-divider", id: "thread-unread-divider" });
    }
    items.push({ kind: "row", row });
  }

  return items;
}

function writerOf(item: TimelineRowsListItem | undefined): string | undefined {
  if (item?.kind !== "row") return undefined;
  const { row } = item;
  if (row.kind === "conversation") {
    return row.role === "user" && row.initiator === "user"
      ? row.senderUserId
      : undefined;
  }
  return row.kind === "system" &&
    row.systemKind === "operation" &&
    row.operationKind === "generic" &&
    row.senderUserId !== undefined
    ? `note:${row.senderUserId}`
    : undefined;
}

function continuesRunOfWriter(
  items: readonly TimelineRowsListItem[],
  index: number,
): boolean {
  const writer = writerOf(items[index]);
  return writer !== undefined && writer === writerOf(items[index - 1]);
}

interface TimelineRowItemProps extends TimelineRowViewProps {
  messagePresentation?: PluginProviderIconSlot;
  previousMessage?: TimelineConversationViewRow;
  nextMessage?: TimelineConversationViewRow;
  itemRef: TimelineWindowedItemRenderState["itemRef"];
  live: boolean;
  windowKey: string;
  windowingEnabled: boolean;
}

function TimelineRowItem({
  messagePresentation,
  previousMessage,
  nextMessage,
  itemRef,
  live,
  windowKey,
  windowingEnabled,
  ...rowViewProps
}: TimelineRowItemProps) {
  const { row, spacing } = rowViewProps;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const composedRef = useComposedRefs(wrapperRef, itemRef);
  const isTopLevel = spacing === "top-level";
  const view = <MemoizedTimelineRowView {...rowViewProps} />;
  useArmTopLevelTimelineRowContainment(
    wrapperRef,
    isTopLevel && !windowingEnabled && !live,
  );
  return (
    <div
      ref={composedRef}
      data-timeline-row-id={row.id}
      data-timeline-window-key={windowKey}
      className={
        isTopLevel && !windowingEnabled
          ? topLevelTimelineRowClassName(live)
          : undefined
      }
      style={
        isTopLevel && !windowingEnabled
          ? timelineRowContainmentStyle(row)
          : undefined
      }
    >
      {messagePresentation && row.kind === "conversation" ? (
        <AgentMessageContext.Provider
          value={{
            slot: messagePresentation,
            threadId: row.threadId,
            message: summary(row),
            previousMessage: previousMessage ? summary(previousMessage) : null,
            nextMessage: nextMessage ? summary(nextMessage) : null,
          }}
        >
          {view}
        </AgentMessageContext.Provider>
      ) : (
        view
      )}
    </div>
  );
}

const MemoizedTimelineRowItem = memo(
  TimelineRowItem,
  (previous, next) =>
    previous.messagePresentation === next.messagePresentation &&
    previous.previousMessage === next.previousMessage &&
    previous.nextMessage === next.nextMessage &&
    previous.itemRef === next.itemRef &&
    previous.live === next.live &&
    previous.windowKey === next.windowKey &&
    previous.windowingEnabled === next.windowingEnabled &&
    areTimelineRowViewPropsEqual(previous, next),
);

function estimateTimelineWindowedRowHeight(
  row: ThreadTimelineViewRow,
  spacing: TimelineRowsListSpacing,
): number {
  if (row.kind !== "conversation") {
    return spacing === "top-level" ? 20 : spacing === "bundle" ? 24 : 28;
  }
  const charsPerLine =
    spacing === "top-level" ? (row.role === "user" ? 76 : 95) : 64;
  let lineCount = Math.max(1, Math.ceil(row.text.length / charsPerLine));
  if (row.role === "user") {
    lineCount = Math.min(lineCount, 15);
    return 50 + lineCount * 23;
  }
  return 20 + lineCount * 23;
}

function TimelineRowsList({
  messagePresentation,
  compactActivityIntents,
  hasOlderTimelineRows,
  isCatchingUpTimeline,
  isLoadingOlderTimelineRows,
  onLoadOlderRows,
  onPinnedToLatestRows,
  rows,
  scopeActive,
  showAssistantMessageActions,
  spacing,
  className,
  unreadDividerAutoScroll,
  unreadDividerPlacement,
}: TimelineRowsListProps) {
  const { threadId } = useTimelineRendererStaticContext();
  const conversationMessageIds = useConversationMessageIds();
  const bottomAnchor = useBottomAnchoredScroll();
  const scrollRestore = useContext(TimelineScrollRestoreContext);
  const detailScrollRoot = useContext(TimelineWindowingScrollRootContext);
  const inheritedMeasurements = useContext(
    TimelineWindowingMeasurementsContext,
  );
  const [standaloneMeasurements] = useState(() => new Map<string, number>());
  const measurements = inheritedMeasurements ?? standaloneMeasurements;
  const rowKeyAliases = useTimelineRowKeys(rows);
  const searchExpandedRowIds = useTimelineSearchExpansionRowIds(rows);
  const stableSearchExpandedRowIds = useStableReadonlySet(searchExpandedRowIds);
  const isInitialRevealPending = useScrollToSearchedMessage(rows, threadId, {
    hasOlderRows: hasOlderTimelineRows,
    isCatchingUpRows: isCatchingUpTimeline,
    isLoadingOlderRows: isLoadingOlderTimelineRows,
    onLoadOlderRows,
    reportsMissingTarget: spacing === "top-level",
  });
  const activeLatestBundleId = useMemo(
    () => findActiveLatestBundleId(rows),
    [rows],
  );
  const loadedUnreadDividerPlacement = useLoadedUnreadDividerPlacement({
    hasOlderRows: hasOlderTimelineRows ?? false,
    rows,
    unreadDividerPlacement,
  });
  const items = useMemo(
    () =>
      buildTimelineRowsListItems({
        rows,
        scopeActive,
        unreadDividerPlacement: loadedUnreadDividerPlacement,
      }),
    [rows, scopeActive, loadedUnreadDividerPlacement],
  );
  useLandOnUnreadDivider({
    items,
    positionKeeper: bottomAnchor?.positionKeeper ?? null,
    unreadDividerAutoScroll,
    unreadDividerPlacement: loadedUnreadDividerPlacement,
  });
  const itemKeys = useMemo(
    () =>
      items.map((item) =>
        item.kind === "row"
          ? (rowKeyAliases.get(item.row.id) ?? item.row.id)
          : `divider:${item.id}`,
      ),
    [items, rowKeyAliases],
  );
  const alwaysMountedKeys = useMemo(() => {
    const keys = new Set<string>();
    const lastRow = rows.at(-1);
    if (lastRow !== undefined) {
      keys.add(rowKeyAliases.get(lastRow.id) ?? lastRow.id);
    }
    for (const item of items) {
      if (item.kind === "unread-divider") {
        keys.add(`divider:${item.id}`);
      }
    }
    for (const rowId of stableSearchExpandedRowIds) {
      keys.add(rowKeyAliases.get(rowId) ?? rowId);
    }
    return keys;
  }, [items, rowKeyAliases, rows, stableSearchExpandedRowIds]);
  const isTopLevelList = spacing === "top-level";
  const searchTarget = useSearchMessageLocation().target;
  const canReleaseRowsAboveLatest =
    isTopLevelList &&
    detailScrollRoot === null &&
    searchTarget === null &&
    !isInitialRevealPending &&
    isLoadingOlderTimelineRows !== true;
  const isAtBottom = bottomAnchor?.isAtBottom === true;
  useEffect(() => {
    if (
      !canReleaseRowsAboveLatest ||
      !isAtBottom ||
      bottomAnchor?.positionKeeper.isAttached() !== true
    ) {
      return;
    }
    onPinnedToLatestRows?.();
  }, [
    bottomAnchor,
    canReleaseRowsAboveLatest,
    isAtBottom,
    onPinnedToLatestRows,
    rows,
  ]);
  return (
    <TimelineSearchExpansionContext.Provider value={stableSearchExpandedRowIds}>
      <div
        className={cn(
          "flex min-w-0 flex-col [&_button:not(:disabled)]:cursor-pointer",
          timelineRowsListGapClassName(spacing),
          className,
        )}
        data-timeline-row-list={spacing}
        style={isInitialRevealPending ? { visibility: "hidden" } : undefined}
        aria-busy={isInitialRevealPending || undefined}
      >
        <TimelineWindowedItems
          alwaysMountedKeys={alwaysMountedKeys}
          estimateItemHeight={(index) => {
            const item = items[index];
            return item?.kind === "row"
              ? estimateTimelineWindowedRowHeight(item.row, spacing)
              : 28;
          }}
          gap={spacing === "bundle" ? 0 : 8}
          initialWindowAnchor={
            isTopLevelList && detailScrollRoot === null ? scrollRestore : null
          }
          itemKeys={itemKeys}
          measurements={measurements}
          positionKeeper={
            detailScrollRoot?.positionKeeper ??
            bottomAnchor?.positionKeeper ??
            null
          }
          pinnedToEnd={
            isTopLevelList &&
            detailScrollRoot === null &&
            bottomAnchor?.isAtBottom === true
          }
          renderItem={(index, windowedState) => {
            const item = items[index];
            if (item === undefined) {
              return null;
            }
            if (item.kind === "unread-divider") {
              return (
                <div
                  key={item.id}
                  ref={windowedState.itemRef}
                  data-scroll-landmark-id={item.id}
                  data-timeline-window-key={`divider:${item.id}`}
                >
                  <TimelineUnreadDivider />
                </div>
              );
            }
            const frame =
              item.row.kind === "conversation" && item.row.role === "assistant"
                ? messagePresentation
                : undefined;
            return (
              <MemoizedTimelineRowItem
                key={itemKeys[index]}
                windowKey={itemKeys[index] ?? item.row.id}
                itemRef={windowedState.itemRef}
                live={index === items.length - 1}
                windowingEnabled={windowedState.windowingEnabled}
                activeLatestBundleId={activeLatestBundleId}
                continuesRun={continuesRunOfWriter(items, index)}
                messagePresentation={frame}
                previousMessage={frame && nearbyMessage(items, index, -1)}
                nextMessage={frame && nearbyMessage(items, index, 1)}
                row={item.row}
                scopeActive={scopeActive}
                showAssistantMessageActions={showAssistantMessageActions}
                spacing={spacing}
                compactActivityIntents={compactActivityIntents}
                {...conversationRowState(item.row, conversationMessageIds)}
              />
            );
          }}
        />
      </div>
    </TimelineSearchExpansionContext.Provider>
  );
}

function ThreadTimelineRowsComponent(props: ThreadTimelineRowsProps) {
  const ownerKey = props.threadId ?? props.timelineRows[0]?.threadId ?? "";
  return (
    <TimelineImageGallery key={ownerKey}>
      <ThreadTimelineRowsForTimelineView {...props} />
    </TimelineImageGallery>
  );
}

function ThreadTimelineRowsForTimelineView(props: ThreadTimelineRowsProps) {
  const scopeActive = isRunningThreadRuntimeDisplayStatus(
    props.threadRuntimeDisplayStatus,
  );
  const rollUpOpenStep = scopeActive && props.activeTurnDisplay === "rollup";
  const getViewRows = useTimelineViewRowsCache(rollUpOpenStep);
  const [windowingMeasurements] = useState(() => new Map<string, number>());
  const rows = useMemo(
    () =>
      props.compactActivity
        ? props.timelineRows
        : getViewRows(props.timelineRows, { rollUpOpenStep }),
    [getViewRows, props.compactActivity, props.timelineRows, rollUpOpenStep],
  );
  const latestActionableAssistantMessageId = useMemo(
    () => findLastActionableAssistantMessageId(rows),
    [rows],
  );
  const composerHost = usePluginComposerHost();
  const hasMessageComposer =
    props.threadId === undefined
      ? composerHost !== null
      : messageActionComposerHost(composerHost, props.threadId) !== null;
  const latestActionableUserMessageId = useMemo(
    () =>
      findLastActionableUserMessageId(
        rows,
        hasMessageComposer || props.onEditMessage !== undefined,
      ),
    [hasMessageComposer, props.onEditMessage, rows],
  );
  const streamingAssistantMessageId = useMemo(
    () => (scopeActive ? findStreamingAssistantMessageId(rows) : null),
    [rows, scopeActive],
  );
  const computedAutoExpansionRowIds = useMemo(
    () =>
      collectTimelineAutoExpansionRowIds({
        rows,
        scopeActive: scopeActive && !props.compactActivity,
      }),
    [rows, scopeActive, props.compactActivity],
  );
  const liveAutoExpandedRowIds = useStableReadonlySet(
    computedAutoExpansionRowIds.liveExpandedRowIds,
  );
  const terminalAutoExpandedRowIds = useStableReadonlySet(
    useAccumulatedTerminalRowIds(
      computedAutoExpansionRowIds.terminalFrontierRowIds,
    ),
  );
  const initialAutoExpandedRowIds = useStableReadonlySet(
    props.initialExpanded ?? EMPTY_ROW_ID_SET,
  );
  const projectId = props.projectId;
  const surfaceMessageActionSlots = useSurfaceMessageActionSlots();
  const instanceMessageActions = props.instanceMessageActions;
  const messageActionSlots = useMemo(
    () =>
      instanceMessageActions === undefined ||
      instanceMessageActions.length === 0
        ? surfaceMessageActionSlots
        : [...surfaceMessageActionSlots, ...instanceMessageActions],
    [instanceMessageActions, surfaceMessageActionSlots],
  );
  const messageMetadataSlots = usePluginSlotKind("messageMetadata");
  const hasSelectionActions = messageActionSlots.some(
    (slot) =>
      slot.experimental_selectionItem !== undefined || slot.run !== undefined,
  );
  const [messageActionData, setMessageActionData] = useState<MessageActionData>(
    NO_MESSAGE_ACTION_DATA,
  );
  const messageActionDataSink = useCallback<MessageActionDataSink>(
    (key, collected) =>
      setMessageActionData((current) => {
        const existing = current.get(key);
        if (collected === null) {
          if (existing === undefined) return current;
          const next = new Map(current);
          next.delete(key);
          return next;
        }
        if (
          existing !== undefined &&
          Object.is(existing.data, collected.data)
        ) {
          return current;
        }
        return new Map(current).set(key, collected);
      }),
    [],
  );
  const messageActionThreadId =
    props.threadId ?? props.timelineRows[0]?.threadId;
  const [activeSelection, setActiveSelection] = useState<{
    rowId: string;
    selection: MessageProseSelection;
    markdown: string;
    target: MessageActionTarget;
  } | null>(null);
  const reportProseSelection = useMemo<
    | ((
        rowId: string,
        selection: MessageProseSelection | null,
        target: MessageActionTarget,
      ) => void)
    | undefined
  >(
    () =>
      hasSelectionActions
        ? (rowId, selection, target) => {
            setActiveSelection((current) => {
              if (selection !== null) {
                return {
                  rowId,
                  selection,
                  markdown: readSelectedMessageMarkdown() ?? selection.text,
                  target,
                };
              }
              return current?.rowId === rowId ? null : current;
            });
          }
        : undefined,
    [hasSelectionActions],
  );
  const dismissSelection = useCallback(() => {
    setActiveSelection(null);
  }, []);
  const [selectionMenuLayer, setSelectionMenuLayer] =
    useState<HTMLDivElement | null>(null);
  const navigationHost = useAppNavigationHost();
  const latestNavigationHost = useRef(navigationHost);
  useLayoutEffect(() => {
    latestNavigationHost.current = navigationHost;
  });
  const bindPluginActionContext = useBindPluginActionContext();
  const [messageActionContext] = useState(() => {
    const bound = new Map<string, ExperimentalPluginActionContext>();
    return (pluginId: string) => {
      const existing = bound.get(pluginId);
      if (existing !== undefined) return existing;
      const context = bindPluginActionContext(
        pluginId,
        () => latestNavigationHost.current,
      );
      bound.set(pluginId, context);
      return context;
    };
  });
  const selectionActions = useMemo<
    readonly ThreadTimelineMessageAction[]
  >(() => {
    if (activeSelection === null) {
      return [];
    }
    return buildMessageActions({
      slots: messageActionSlots,
      data: messageActionData,
      target: activeSelection.target,
      selection: {
        text: activeSelection.selection.text,
        markdown: activeSelection.markdown,
      },
      composerHost,
      actionContext: messageActionContext,
    });
  }, [
    activeSelection,
    composerHost,
    messageActionContext,
    messageActionData,
    messageActionSlots,
  ]);
  const staticContextValue = useMemo<TimelineRendererStaticContextValue>(
    () => ({
      getViewRows,
      compactActivity: props.compactActivity ?? false,
      onEditMessage: props.onEditMessage,
      inlineMessageEditor: props.inlineMessageEditor,
      messageActionSlots,
      messageMetadata: messageMetadataSlots,
      reportProseSelection,
      messageActionContext,
      onTitleAction: props.onTitleAction,
      projectId,
      resolveImageViewSrc: props.resolveImageViewSrc,
      resolveMentionLink: props.resolveMentionLink,
      resolveUserAttachmentImageSrc: props.resolveUserAttachmentImageSrc,
      threadId: props.threadId,
    }),
    [
      getViewRows,
      props.compactActivity,
      props.onEditMessage,
      props.inlineMessageEditor,
      messageActionSlots,
      messageMetadataSlots,
      reportProseSelection,
      messageActionContext,
      props.onTitleAction,
      projectId,
      props.resolveImageViewSrc,
      props.resolveMentionLink,
      props.resolveUserAttachmentImageSrc,
      props.threadId,
    ],
  );
  const turnStateContextValue = useMemo<TimelineTurnStateContextValue>(
    () => ({
      initialAutoExpandedRowIds,
      liveAutoExpandedRowIds,
      terminalAutoExpandedRowIds,
    }),
    [
      initialAutoExpandedRowIds,
      liveAutoExpandedRowIds,
      terminalAutoExpandedRowIds,
    ],
  );

  return (
    <MessageSlotRegistriesProvider>
      <SearchMessageLocationProvider threadId={props.threadId}>
        <TimelineRendererStaticContext.Provider value={staticContextValue}>
          <MessageActionDataContext.Provider value={messageActionData}>
            {messageActionThreadId === undefined ? null : (
              <MessageActionCollectors
                slots={messageActionSlots}
                threadId={messageActionThreadId}
                sink={messageActionDataSink}
              />
            )}
            <LatestActionableAssistantMessageIdContext.Provider
              value={latestActionableAssistantMessageId}
            >
              <LatestActionableUserMessageIdContext.Provider
                value={latestActionableUserMessageId}
              >
                <StreamingAssistantMessageIdContext.Provider
                  value={streamingAssistantMessageId}
                >
                  <TimelineTurnStateContext.Provider
                    value={turnStateContextValue}
                  >
                    <TimelineWindowingMeasurementsContext.Provider
                      value={windowingMeasurements}
                    >
                      <TimelineRollUpIdleLabelContext.Provider
                        value={
                          rollUpOpenStep ? props.rollUpIdleLabel : undefined
                        }
                      >
                        <div className="relative">
                          <TimelineRowsList
                            messagePresentation={props.messagePresentation}
                            hasOlderTimelineRows={props.hasOlderTimelineRows}
                            isCatchingUpTimeline={props.isCatchingUpTimeline}
                            isLoadingOlderTimelineRows={
                              props.isLoadingOlderTimelineRows
                            }
                            onLoadOlderRows={props.onLoadOlderRows}
                            onPinnedToLatestRows={props.onPinnedToLatestRows}
                            rows={rows}
                            scopeActive={scopeActive}
                            showAssistantMessageActions={true}
                            compactActivityIntents={false}
                            spacing="top-level"
                            unreadDividerAutoScroll={
                              props.unreadDividerAutoScroll ?? true
                            }
                            unreadDividerPlacement={
                              props.unreadDividerPlacement ?? null
                            }
                          />
                          {hasSelectionActions ? (
                            <div
                              ref={setSelectionMenuLayer}
                              className="pointer-events-none absolute inset-0 z-10 [contain:layout]"
                            />
                          ) : null}
                        </div>
                      </TimelineRollUpIdleLabelContext.Provider>
                    </TimelineWindowingMeasurementsContext.Provider>
                    {hasSelectionActions ? (
                      <TimelineSelectionMenu
                        selection={activeSelection?.selection ?? null}
                        actions={selectionActions}
                        onDismiss={dismissSelection}
                        container={selectionMenuLayer}
                      />
                    ) : null}
                  </TimelineTurnStateContext.Provider>
                </StreamingAssistantMessageIdContext.Provider>
              </LatestActionableUserMessageIdContext.Provider>
            </LatestActionableAssistantMessageIdContext.Provider>
          </MessageActionDataContext.Provider>
        </TimelineRendererStaticContext.Provider>
      </SearchMessageLocationProvider>
    </MessageSlotRegistriesProvider>
  );
}

export const ThreadTimelineRows = memo(ThreadTimelineRowsComponent);
ThreadTimelineRows.displayName = "ThreadTimelineRows";
