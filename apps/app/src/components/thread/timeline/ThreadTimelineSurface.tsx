import { useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  ActiveThinking,
  ActiveTurnDisplay,
  ThreadRuntimeDisplayStatus,
} from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import {
  endsInRollUpStep,
  extractThinkingStatusLine,
  trailingRollUpReasoningRow,
} from "@bb/thread-view";
import {
  isRunningThreadRuntimeDisplayStatus,
  type PromptMentionLinkResolver,
} from "@bb/client-core";
import { Button } from "@bb/shared-ui/button";
import { ConversationTimeline } from "@/components/ui/conversation.js";
import { HeightTransition } from "@/components/ui/height-transition.js";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon } from "@bb/shared-ui/icon";
import { isRouteLoadingSkeletonMounted } from "@/components/ui/route-loading-skeleton";
import { toUserAttachmentImageSrc } from "@/lib/user-attachment-images";
import {
  SHORT_LIVED_STATUS_DELAY_MS,
  useSustainedFlag,
} from "@/hooks/useSustainedFlag";
import { ThreadTimelineLoadingSkeleton } from "./ThreadTimelineLoadingSkeleton.js";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { useAgentPresentation } from "@/components/plugin/ProviderIcon";
import { useThreadProvider } from "../thread-provider-context.js";
import {
  compactTimeline,
  currentAction,
  hiddenTimeline,
} from "./compact-activity.js";
import { ThreadTimelineRows } from "./ThreadTimelineRows.js";
import { useAutoLoadOlderRows } from "./useAutoLoadOlderRows.js";
import type { PluginMessageActionSlot } from "@/lib/plugin-slots";
import { TimelineStatusIndicator } from "./TimelineStatusIndicator.js";
import type { TimelineTitleActionResolver } from "./TimelineTitleView.js";
import { TimelineReasoningExpansionProvider } from "./TimelineReasoningExpansion.js";
import {
  TimelineWorkingIndicator,
  workingIndicatorLabel,
} from "./TimelineWorkingIndicator.js";
import type {
  ThreadTimelineEditMessageHandler,
  ThreadTimelineInlineMessageEditor,
  ThreadTimelineUnreadDividerPlacement,
} from "./types.js";

export interface HostConnectionNotice {
  label: string;
}

export interface ThreadTimelineSurfaceProps {
  activeThinking: ActiveThinking | null;
  activeTurnDisplay?: ActiveTurnDisplay;
  contextBoundarySeq: number | null;
  hasOlderTimelineRows?: boolean;
  hostConnectionNotice?: HostConnectionNotice | null;
  isCatchingUpTimeline?: boolean;
  isLoadingOlderTimelineRows?: boolean;
  isThreadTimelinePending: boolean;
  timelineError: boolean;
  loadingContent?: ReactNode;
  leadingContent?: ReactNode;
  onEditMessage?: ThreadTimelineEditMessageHandler;
  inlineMessageEditor?: ThreadTimelineInlineMessageEditor;
  instanceMessageActions?: readonly PluginMessageActionSlot[];
  onLoadOlderRows?: () => Promise<void> | void;
  onPinnedToLatestRows?: () => void;
  onTitleAction?: TimelineTitleActionResolver;
  projectId?: string;
  resolveMentionLink?: PromptMentionLinkResolver;
  showOngoingIndicator: boolean;
  ongoingIndicatorLabel?: string;
  isStopping?: boolean;
  stoppingAnchorAt?: number;
  timelineErrorClassName?: string;
  timelineRows: TimelineRow[];
  threadId: string;
  threadRuntimeDisplayStatus: ThreadRuntimeDisplayStatus;
  unreadDividerAutoScroll?: boolean;
  unreadDividerPlacement?: ThreadTimelineUnreadDividerPlacement | null;
}

interface BuildStopRequestedTimelineRowArgs {
  stoppingAnchorAt: number;
  threadId: string;
}

interface UseTimelineRowsWithPendingStopArgs {
  rows: TimelineRow[];
  isStopping: boolean;
  stoppingAnchorAt: number;
  threadId: string;
}

function buildStopRequestedTimelineRow({
  stoppingAnchorAt,
  threadId,
}: BuildStopRequestedTimelineRowArgs): TimelineRow {
  return {
    id: `${threadId}:pending-stop`,
    threadId,
    turnId: null,
    sourceSeqStart: 0,
    sourceSeqEnd: 0,
    startedAt: stoppingAnchorAt,
    createdAt: stoppingAnchorAt,
    kind: "system",
    systemKind: "operation",
    operationKind: "thread-interrupted",
    title: "Stop requested",
    detail: null,
    status: "pending",
    completedAt: null,
  };
}

function hasConfirmedStopRow(rows: readonly TimelineRow[]): boolean {
  return rows.some(
    (row) =>
      row.kind === "system" &&
      row.systemKind === "operation" &&
      row.operationKind === "thread-interrupted",
  );
}

function useTimelineRowsWithPendingStop({
  rows,
  isStopping,
  stoppingAnchorAt,
  threadId,
}: UseTimelineRowsWithPendingStopArgs): TimelineRow[] {
  return useMemo(() => {
    if (!isStopping || hasConfirmedStopRow(rows)) {
      return rows;
    }

    return [
      ...rows,
      buildStopRequestedTimelineRow({ stoppingAnchorAt, threadId }),
    ];
  }, [rows, isStopping, stoppingAnchorAt, threadId]);
}

export function ThreadTimelineSurface({
  activeThinking,
  activeTurnDisplay,
  contextBoundarySeq,
  hasOlderTimelineRows = false,
  hostConnectionNotice,
  isCatchingUpTimeline = false,
  isLoadingOlderTimelineRows = false,
  isThreadTimelinePending,
  timelineError,
  loadingContent,
  leadingContent,
  onEditMessage,
  inlineMessageEditor,
  instanceMessageActions,
  onLoadOlderRows,
  onPinnedToLatestRows,
  onTitleAction,
  projectId,
  resolveMentionLink,
  showOngoingIndicator,
  ongoingIndicatorLabel,
  isStopping = false,
  stoppingAnchorAt = 0,
  timelineErrorClassName = "mt-6 text-destructive",
  timelineRows,
  threadId,
  threadRuntimeDisplayStatus,
  unreadDividerAutoScroll,
  unreadDividerPlacement,
}: ThreadTimelineSurfaceProps) {
  const showCatchUpIndicator =
    isCatchingUpTimeline &&
    !isThreadTimelinePending &&
    !timelineError &&
    !showOngoingIndicator;
  const provider = useThreadProvider();
  const presentation = useAgentPresentation(
    provider.providerId,
    provider.pluginId,
  );
  const compact = presentation?.activity === "compact";
  const hidden = presentation?.activity === "hidden";
  const showActiveThinking =
    !compact &&
    !hidden &&
    activeThinking !== null &&
    ongoingIndicatorLabel === undefined;
  const activeThinkingText = activeThinking?.text.trim() ?? "";
  const activeThinkingDetails =
    showActiveThinking && activeThinkingText.length > 0
      ? activeThinking?.text
      : undefined;
  const liveThinkingLabel = showActiveThinking
    ? extractThinkingStatusLine(activeThinkingDetails)
    : null;
  const [lastThinkingLabel, setLastThinkingLabel] = useState<{
    id: string;
    label: string;
  } | null>(null);
  if (
    activeThinking !== null &&
    liveThinkingLabel !== null &&
    (lastThinkingLabel?.id !== activeThinking.id ||
      lastThinkingLabel.label !== liveThinkingLabel)
  ) {
    setLastThinkingLabel({ id: activeThinking.id, label: liveThinkingLabel });
  }
  const ongoingIndicatorKey =
    showActiveThinking && activeThinking
      ? activeThinking.id
      : (ongoingIndicatorLabel ?? "working");
  const timelineRowsWithPendingStop = useTimelineRowsWithPendingStop({
    rows: timelineRows,
    isStopping,
    stoppingAnchorAt,
    threadId,
  });
  const isOngoingIndicatorSustained = useSustainedFlag(
    showOngoingIndicator,
    SHORT_LIVED_STATUS_DELAY_MS,
  );
  const working =
    showOngoingIndicator && !isStopping && ongoingIndicatorLabel === undefined;
  const activity = useMemo(
    () =>
      compact
        ? compactTimeline({
            rows: timelineRowsWithPendingStop,
            threadId,
            activeThinking,
            working,
          })
        : null,
    [compact, timelineRowsWithPendingStop, threadId, activeThinking, working],
  );
  const filtered = useMemo(
    () => (hidden ? hiddenTimeline(timelineRowsWithPendingStop) : null),
    [hidden, timelineRowsWithPendingStop],
  );
  const action = useMemo(
    () =>
      hidden && working ? currentAction(timelineRowsWithPendingStop) : null,
    [hidden, working, timelineRowsWithPendingStop],
  );
  const displayRows =
    filtered?.rows ?? activity?.rows ?? timelineRowsWithPendingStop;
  const workingLineInRollUp =
    !compact &&
    !hidden &&
    activeTurnDisplay === "rollup" &&
    isRunningThreadRuntimeDisplayStatus(threadRuntimeDisplayStatus) &&
    endsInRollUpStep(timelineRowsWithPendingStop);
  const trailingReasoning =
    workingLineInRollUp &&
    ongoingIndicatorLabel === undefined &&
    !showActiveThinking
      ? trailingRollUpReasoningRow(timelineRowsWithPendingStop)
      : null;
  const trailingReasoningLabel =
    trailingReasoning === null
      ? null
      : (extractThinkingStatusLine(trailingReasoning.detail) ??
        (lastThinkingLabel !== null &&
        (trailingReasoning.reasoningId ?? trailingReasoning.id) ===
          lastThinkingLabel.id
          ? lastThinkingLabel.label
          : null));
  const ongoingIndicatorText = workingIndicatorLabel({
    label: ongoingIndicatorLabel ?? trailingReasoningLabel ?? undefined,
    isThinking: showActiveThinking,
    details: activeThinkingDetails,
  });
  const isOngoingIndicatorVisible =
    showOngoingIndicator &&
    !(hidden && working) &&
    !workingLineInRollUp &&
    !activity?.showsWorking &&
    (timelineRowsWithPendingStop.length > 0 || isOngoingIndicatorSustained);
  const showLoadOlderRows =
    hasOlderTimelineRows &&
    onLoadOlderRows !== undefined &&
    !isThreadTimelinePending &&
    !timelineError;

  return (
    <TimelineReasoningExpansionProvider key={threadId}>
      <ConversationTimeline className="flex-1">
        {leadingContent}
        {showLoadOlderRows ? (
          <LoadOlderMessages
            key={`context-boundary:${contextBoundarySeq}`}
            hasOlderTimelineRows={hasOlderTimelineRows}
            isLoadingOlderTimelineRows={isLoadingOlderTimelineRows}
            onLoadOlderRows={onLoadOlderRows}
          />
        ) : null}
        {isThreadTimelinePending ? (
          (loadingContent ?? <DelayedThreadLoadingIndicator />)
        ) : timelineError ? (
          <TimelineStatusIndicator
            label="Failed to load timeline"
            className={timelineErrorClassName}
          />
        ) : displayRows.length > 0 ? (
          <ThreadTimelineRows
            activeTurnDisplay={compact || hidden ? "rows" : activeTurnDisplay}
            compactActivity={compact}
            messagePresentation={
              presentation?.message ? presentation : undefined
            }
            initialExpanded={filtered?.reveal ?? activity?.reveal}
            onEditMessage={onEditMessage}
            inlineMessageEditor={inlineMessageEditor}
            instanceMessageActions={instanceMessageActions}
            onTitleAction={onTitleAction}
            projectId={projectId}
            resolveMentionLink={resolveMentionLink}
            resolveUserAttachmentImageSrc={toUserAttachmentImageSrc}
            hasOlderTimelineRows={hasOlderTimelineRows}
            isCatchingUpTimeline={isCatchingUpTimeline}
            isLoadingOlderTimelineRows={isLoadingOlderTimelineRows}
            onLoadOlderRows={onLoadOlderRows}
            onPinnedToLatestRows={onPinnedToLatestRows}
            rollUpIdleLabel={
              showOngoingIndicator && !hidden ? ongoingIndicatorText : undefined
            }
            timelineRows={displayRows}
            threadId={threadId}
            threadRuntimeDisplayStatus={threadRuntimeDisplayStatus}
            unreadDividerAutoScroll={unreadDividerAutoScroll}
            unreadDividerPlacement={unreadDividerPlacement}
          />
        ) : null}
        {!isThreadTimelinePending &&
        !timelineError &&
        presentation?.timelineFooter ? (
          <PluginSlotMount
            pluginId={presentation.pluginId}
            slotKind="agentPresentation"
            slotId={presentation.providerId}
            instanceId={threadId + ":footer"}
            crashResetKey={String(presentation.generation)}
            crashFallback={null}
          >
            <presentation.timelineFooter
              threadId={threadId}
              working={working}
              action={action}
            />
          </PluginSlotMount>
        ) : null}
        {hostConnectionNotice ? (
          <TimelineStatusIndicator
            label={hostConnectionNotice.label}
            className="mt-4 text-destructive"
          />
        ) : null}
        {isThreadTimelinePending ? null : (
          <>
            <HeightTransition visible={showCatchUpIndicator}>
              {showCatchUpIndicator ? <DelayedCatchUpIndicator /> : null}
            </HeightTransition>
            <HeightTransition visible={isOngoingIndicatorVisible}>
              {(!compact && !hidden) || isOngoingIndicatorVisible ? (
                <TimelineWorkingIndicator
                  key={ongoingIndicatorKey}
                  details={activeThinkingDetails}
                  reasoningId={activeThinking?.id}
                  isThinking={showActiveThinking}
                  label={ongoingIndicatorLabel}
                />
              ) : null}
            </HeightTransition>
          </>
        )}
      </ConversationTimeline>
    </TimelineReasoningExpansionProvider>
  );
}

function LoadOlderMessages({
  hasOlderTimelineRows,
  isLoadingOlderTimelineRows,
  onLoadOlderRows,
}: {
  hasOlderTimelineRows: boolean;
  isLoadingOlderTimelineRows: boolean;
  onLoadOlderRows: () => Promise<void> | void;
}) {
  const { sentinelRef, isAutoLoadEnabled, loadOlderRows } =
    useAutoLoadOlderRows({
      hasOlderTimelineRows,
      isLoadingOlderTimelineRows,
      onLoadOlderRows,
    });

  return (
    <div ref={sentinelRef} className="flex justify-center pt-2 mb-3">
      {isAutoLoadEnabled ? (
        <span
          className="text-muted-foreground text-xs"
          aria-live="polite"
          role="status"
        >
          {isLoadingOlderTimelineRows ? "Loading older messages…" : " "}
        </span>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={loadOlderRows}
          disabled={isLoadingOlderTimelineRows}
        >
          <Icon name="ChevronUp" aria-hidden="true" />
          {isLoadingOlderTimelineRows
            ? "Loading older messages..."
            : "Load older messages"}
        </Button>
      )}
    </div>
  );
}

const LOADING_INDICATOR_REVEAL_DELAY_MS = 200;
const CATCH_UP_INDICATOR_LABEL = "Loading latest messages…";

const CATCH_UP_INDICATOR_REVEAL_DELAY_MS = 1_000;

function DelayedCatchUpIndicator() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(
      () => setVisible(true),
      CATCH_UP_INDICATOR_REVEAL_DELAY_MS,
    );
    return () => window.clearTimeout(id);
  }, []);

  if (!visible) return null;

  return (
    <TimelineStatusIndicator
      label={
        <ActivityMotion motion="shine" role="status">
          {CATCH_UP_INDICATOR_LABEL}
        </ActivityMotion>
      }
      className="mt-4 flex min-h-7 items-center"
    />
  );
}

function DelayedThreadLoadingIndicator() {
  const [visible, setVisible] = useState(isRouteLoadingSkeletonMounted);
  useEffect(() => {
    if (visible) {
      return;
    }
    const id = window.setTimeout(
      () => setVisible(true),
      LOADING_INDICATOR_REVEAL_DELAY_MS,
    );
    return () => window.clearTimeout(id);
  }, [visible]);

  if (!visible) {
    return null;
  }

  return <ThreadTimelineLoadingSkeleton />;
}
