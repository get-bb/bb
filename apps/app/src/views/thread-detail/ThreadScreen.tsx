import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ExperimentalMessageActionSurface } from "@get-bb/plugin-sdk";
import { MessageActionSurfaceProvider } from "@/lib/message-action-surface";
import { nanoid } from "nanoid";
import type { Environment } from "@bb/domain";
import type {
  ThreadFailedTurn,
  ThreadResponse,
  TimelineRow,
} from "@bb/server-contract";
import { appendQuoteAndAttachmentsToDraft } from "@get-bb/plugin-sdk/internal/composer-handle";
import {
  arePromptDraftStatesEqual,
  isPromptDraftEmpty,
  promptInputToDraft,
  type PromptDraftAttachment,
  type PromptDraftState,
  type PromptMentionLinkResolver,
} from "@bb/client-core";
import { cn } from "@bb/shared-ui/lib/utils";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import { OverflowFade } from "@bb/shared-ui/overflow-fade";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  isRunningThreadRuntimeDisplayStatus,
  ThreadTimelineSurface,
  type ThreadTimelineAddToChatHandler,
  type ThreadTimelineEditMessageHandler,
  type ThreadTimelineEditMessageTarget,
  type ThreadTimelineInlineMessageEditor,
  type ThreadTimelineUnreadDividerPlacement,
  type TimelineTitleActionResolver,
  useThreadTimelineController,
} from "@/components/thread/timeline";
import type { HostConnectionNotice } from "@/components/thread/timeline/ThreadTimelineSurface";
import { ThreadTimelinePanelLoadingSkeleton } from "@/components/thread/timeline/ThreadChatLoading";
import { PluginThreadRail } from "@/components/plugin/PluginThreadRail";
import { collectConversationRows } from "@/lib/conversation-outline";
import { TimelineViewportProvider } from "@/lib/timeline-viewport";
import { useProviderActiveTurnDisplay } from "@/lib/provider-directory-state";
import { TimelineViewportScrollSource } from "@/lib/timeline-viewport-scroll-source";
import {
  ThreadContextCard,
  useThreadContextCardTranscriptCenteredMinWidth,
  WithoutThreadContextCard,
} from "@/components/plugin/PluginThreadContextCard";
import { BottomAnchoredScrollBody } from "@/components/ui/bottom-anchored-scroll-body";
import { PageShell } from "@/components/ui/page-shell.js";
import { appToast } from "@/components/ui/app-toast";
import { SelectionAddToChatContext } from "@/components/thread/SelectionAddToChatContext";
import {
  isThreadDisplayStatusBannerActive,
  type ThreadPromptChildThreadsSection,
} from "@/components/promptbox/banner/ThreadPromptContextBanner";
import type { EnvironmentSummaryChrome } from "@/lib/environment-workspace-display";
import type { MachineRemovalStatus } from "@/lib/machine-removal-display";
import type { WorkspaceCheckoutDisplay } from "@bb/shared-ui/lib/workspace-checkout-display";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import {
  requestComposerFocus,
  subscribeComposerFocusRequests,
} from "@/lib/composer-focus-requests";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import { getThreadLocationPath } from "@/lib/route-paths";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import { getPromptDraftAccessor } from "@/hooks/usePromptDraftStorage";
import { useSteerActiveThreadOnEnter } from "@/hooks/useSteerActiveThreadOnEnter";
import {
  useChildThreads,
  useThreadPendingInteractions,
} from "@/hooks/queries/thread-queries";
import {
  useChildThreadPendingAttention,
  type ChildThreadPendingAttentionSource,
} from "@/hooks/queries/child-thread-pending-interactions";
import {
  useCancelPendingSteer,
  useEditPendingSteer,
  useEditThreadMessage,
  useForcePendingSteer,
  useRetryThreadTurn,
  useSendThreadMessage,
} from "@/hooks/mutations/thread-runtime-mutations";
import {
  ThreadDetailPromptArea,
  type ThreadComposerPermissionPolicy,
  type ThreadDetailSentMessageEdit,
} from "./ThreadDetailPromptArea";
import type { SendMessageMutationLike } from "./threadDetailMutationTypes";
import type { PluginMessageActionSlot } from "@/lib/plugin-slots";

const THREAD_DETAIL_COMPOSER_ID = "thread-detail-follow-up-composer";
const EMPTY_CHILD_THREAD_ITEMS: readonly ChildThreadPendingAttentionSource[] =
  [];

export type ThreadScreenPresentation =
  | { kind: "page" }
  | {
      kind: "panel";
      layout: "contained" | "document";
      measure: "page" | "panel";
      tone: "background" | "sidebar";
    }
  | { kind: "transcript"; layout: "contained" | "document" };

export interface ThreadScreenTimelineHost {
  instanceMessageActions: readonly PluginMessageActionSlot[];
  environmentHostName: string | null;
  leadingContent: ReactNode;
  messageActionSurface: ExperimentalMessageActionSurface;
  onTitleAction: TimelineTitleActionResolver | null;
  unreadDividerAutoScroll: boolean;
  unreadDividerPlacement: ThreadTimelineUnreadDividerPlacement | null;
}

export interface ThreadScreenComposerHost {
  environmentCheckout: WorkspaceCheckoutDisplay | undefined;
  environmentChrome: EnvironmentSummaryChrome | undefined;
  contextEnvironmentId: string | null;
  focusRequest: number | null;
  onCreateNewThreadInEnvironment: (() => void) | null;
  onOpenThreadInfo: (() => void) | null;
  permissionPolicy: ThreadComposerPermissionPolicy;
}

interface ThreadScreenProps {
  composer: ThreadScreenComposerHost | null;
  environment: Environment | null;
  presentation: ThreadScreenPresentation;
  projectId: string;
  resolveMentionLink: PromptMentionLinkResolver;
  thread: ThreadResponse;
  timelineEnabled: boolean;
  timelineHost: ThreadScreenTimelineHost;
}

interface SentMessageEditSession {
  kind: "sent-message" | "pending-steer";
  draft: PromptDraftState;
  operationId: string;
  submitting: boolean;
  target: ThreadTimelineEditMessageTarget;
  threadId: string;
}

function hasEditableTimelineRow(
  rows: readonly TimelineRow[],
  rowId: string,
  requirePendingSteer: boolean,
): boolean {
  return rows.some(
    (row) =>
      (row.id === rowId &&
        (!requirePendingSteer ||
          (row.kind === "conversation" &&
            row.role === "user" &&
            row.turnRequest.kind === "steer" &&
            row.turnRequest.status === "pending"))) ||
      (row.kind === "turn" &&
        row.children !== null &&
        hasEditableTimelineRow(row.children, rowId, requirePendingSteer)),
  );
}

function buildHostConnectionNotice(
  thread: ThreadResponse,
  hostName: string | null,
): HostConnectionNotice | null {
  if (thread.runtime.displayStatus !== "waiting-for-host") {
    return null;
  }
  return { label: `${hostName ?? "Host"} disconnected` };
}

function resolveEnvironmentGoneStatus(
  environment: Environment | null,
): MachineRemovalStatus | "destroyed" | null {
  if (environment === null) return null;
  if (environment.hostLifecycle !== "active") return environment.hostLifecycle;
  return environment.status === "destroyed" ? "destroyed" : null;
}

export function useThreadComposerAddToChat(thread: {
  id: string;
  projectId: string;
}): ThreadTimelineAddToChatHandler {
  const isCompactViewport = useIsCompactViewport();
  const promptDraft = useMemo(
    () =>
      getPromptDraftAccessor({
        kind: "thread",
        projectId: thread.projectId,
        threadId: thread.id,
      }),
    [thread.id, thread.projectId],
  );
  return useCallback(
    (text: string, attachments?: readonly PromptDraftAttachment[]) => {
      if (isCompactViewport && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      const composerActions = createCoreComposerActions({
        ...promptDraft,
        focus: () => requestComposerFocus(promptDraft.storageKey),
      });
      composerActions.replace((current) =>
        appendQuoteAndAttachmentsToDraft(current, text, attachments ?? []),
      );
      composerActions.focus();
    },
    [isCompactViewport, promptDraft],
  );
}

function useChildThreadsSection(
  threadId: string,
  enabled: boolean,
): ThreadPromptChildThreadsSection | null {
  const childThreadSubsetQuery = useChildThreads({
    enabled,
    parentThreadId: threadId,
  });
  const childThreadsSection = useMemo(() => {
    const list = enabled ? (childThreadSubsetQuery.data ?? []) : [];
    const activeItems = list
      .filter(
        (entry) =>
          entry.originKind === null &&
          (isThreadDisplayStatusBannerActive(entry.runtime.displayStatus) ||
            entry.hasPendingInteraction),
      )
      .sort((left, right) =>
        left.hasPendingInteraction === right.hasPendingInteraction
          ? right.latestAttentionAt - left.latestAttentionAt
          : left.hasPendingInteraction
            ? -1
            : 1,
      )
      .map((entry) => ({
        id: entry.id,
        title: getThreadDisplayTitle(entry),
        href: getThreadLocationPath({
          projectId: entry.projectId,
          threadId: entry.id,
        }),
        hasPendingInteraction: entry.hasPendingInteraction,
      }));
    if (activeItems.length === 0) return null;
    return { items: activeItems };
  }, [childThreadSubsetQuery.data, enabled]);
  const childPendingInteractions = useChildThreadPendingAttention(
    childThreadsSection?.items ?? EMPTY_CHILD_THREAD_ITEMS,
  );
  return useMemo((): ThreadPromptChildThreadsSection | null => {
    if (!childThreadsSection) return null;
    const pendingInteractions = childPendingInteractions
      .flatMap((child) =>
        child.interactions.map((interaction) => ({
          childThreadId: child.childThreadId,
          childTitle: child.childTitle,
          href: child.href,
          interaction,
        })),
      )
      .sort(
        (left, right) =>
          right.interaction.createdAt - left.interaction.createdAt,
      );
    return { ...childThreadsSection, pendingInteractions };
  }, [childThreadsSection, childPendingInteractions]);
}

interface UseSentMessageEditingArgs {
  canStartEdit: boolean;
  canEditPendingSteer: boolean;
  projectId: string;
  threadId: string;
  timelineLoading: boolean;
  timelineRows: readonly TimelineRow[];
}

interface DiscardedSentMessageEdit {
  operationId: string;
  unsavedDraft: PromptDraftState | null;
}

function unsavedSentMessageEditDraft(
  session: SentMessageEditSession,
): PromptDraftState | null {
  if (
    isPromptDraftEmpty(session.draft) ||
    arePromptDraftStatesEqual(
      session.draft,
      promptInputToDraft(session.target.input),
    )
  ) {
    return null;
  }
  return session.draft;
}

function useSentMessageEditing({
  canStartEdit,
  canEditPendingSteer,
  projectId,
  threadId,
  timelineLoading,
  timelineRows,
}: UseSentMessageEditingArgs) {
  const editMessage = useEditThreadMessage();
  const editPendingSteer = useEditPendingSteer();
  const [sentMessageEditSession, setSentMessageEditSession] =
    useState<SentMessageEditSession | null>(null);
  const [sentMessageEditHostElement, setSentMessageEditHostElement] =
    useState<HTMLDivElement | null>(null);
  const activeSentMessageEditSession =
    sentMessageEditSession?.threadId === threadId
      ? sentMessageEditSession
      : null;
  const hasEditSession = sentMessageEditSession !== null;
  const isEditPending = editMessage.isPending || editPendingSteer.isPending;
  const canEditSentMessages = canStartEdit && !hasEditSession && !isEditPending;
  const canEditPendingSteers =
    canEditPendingSteer && !hasEditSession && !isEditPending;
  const startEditSession = useCallback(
    (
      kind: SentMessageEditSession["kind"],
      target: ThreadTimelineEditMessageTarget,
    ) => {
      setSentMessageEditHostElement(null);
      setSentMessageEditSession({
        kind,
        draft: promptInputToDraft(target.input),
        operationId: nanoid(),
        submitting: false,
        target,
        threadId,
      });
    },
    [threadId],
  );
  const handleEditSentMessage = useCallback<ThreadTimelineEditMessageHandler>(
    (target: ThreadTimelineEditMessageTarget) => {
      if (!canEditSentMessages) {
        return;
      }
      startEditSession("sent-message", target);
    },
    [canEditSentMessages, startEditSession],
  );
  const handleEditPendingSteer = useCallback<ThreadTimelineEditMessageHandler>(
    (target: ThreadTimelineEditMessageTarget) => {
      if (!canEditPendingSteers) {
        return;
      }
      startEditSession("pending-steer", target);
    },
    [canEditPendingSteers, startEditSession],
  );
  const sentMessageEditThreadId = sentMessageEditSession?.threadId ?? null;
  const sentMessageEditTargetMessageId =
    sentMessageEditSession?.target.messageId ?? null;
  const sentMessageEditTargetStillPresent =
    sentMessageEditThreadId === threadId &&
    sentMessageEditTargetMessageId !== null
      ? hasEditableTimelineRow(
          timelineRows,
          sentMessageEditTargetMessageId,
          sentMessageEditSession?.kind === "pending-steer",
        )
      : true;
  const shouldDiscardMissingSentMessageEdit =
    sentMessageEditThreadId !== null &&
    sentMessageEditThreadId === threadId &&
    sentMessageEditSession?.submitting === false &&
    !timelineLoading &&
    !sentMessageEditTargetStillPresent;
  const [discardedSentMessageEdit, setDiscardedSentMessageEdit] =
    useState<DiscardedSentMessageEdit | null>(null);
  const handledDiscardOperationIdRef = useRef<string | null>(null);
  if (shouldDiscardMissingSentMessageEdit && sentMessageEditSession !== null) {
    setSentMessageEditHostElement(null);
    setSentMessageEditSession(null);
    setDiscardedSentMessageEdit({
      operationId: sentMessageEditSession.operationId,
      unsavedDraft: unsavedSentMessageEditDraft(sentMessageEditSession),
    });
  }
  useEffect(() => {
    if (
      discardedSentMessageEdit === null ||
      handledDiscardOperationIdRef.current ===
        discardedSentMessageEdit.operationId
    ) {
      return;
    }
    handledDiscardOperationIdRef.current = discardedSentMessageEdit.operationId;
    if (discardedSentMessageEdit.unsavedDraft === null) {
      appToast.warning("The message being edited is no longer available.");
      return;
    }
    getPromptDraftAccessor({
      kind: "thread",
      projectId,
      threadId,
    }).restoreUnsent(discardedSentMessageEdit.unsavedDraft);
    appToast.warning("Your message edit is in the composer", {
      description: "The message being edited is no longer available.",
    });
  }, [discardedSentMessageEdit, projectId, threadId]);
  const activeSentMessageEditOperationId =
    activeSentMessageEditSession?.operationId ?? null;
  const updateSentMessageEditDraft = useCallback(
    (update: (current: PromptDraftState) => PromptDraftState) => {
      setSentMessageEditSession((current) =>
        current?.operationId === activeSentMessageEditOperationId
          ? { ...current, draft: update(current.draft) }
          : current,
      );
    },
    [activeSentMessageEditOperationId],
  );
  const closeSentMessageEdit = useCallback((operationId: string) => {
    setSentMessageEditSession((current) =>
      current?.operationId === operationId ? null : current,
    );
  }, []);
  const setSentMessageEditSubmitting = useCallback(
    (operationId: string, submitting: boolean) => {
      setSentMessageEditSession((current) =>
        current?.operationId === operationId
          ? { ...current, submitting }
          : current,
      );
    },
    [],
  );
  const cancelSentMessageEdit = useCallback(() => {
    if (!activeSentMessageEditSession) {
      return;
    }
    closeSentMessageEdit(activeSentMessageEditSession.operationId);
  }, [activeSentMessageEditSession, closeSentMessageEdit]);
  const submitSentMessageEdit = useCallback<
    ThreadDetailSentMessageEdit["onSubmit"]
  >(
    (target) => {
      if (!activeSentMessageEditSession) {
        return;
      }
      const session = activeSentMessageEditSession;
      const execution = target.execution;
      setSentMessageEditSubmitting(session.operationId, true);
      if (session.kind === "pending-steer") {
        void editPendingSteer
          .mutateAsync({
            threadId: session.threadId,
            requestSequence: session.target.expectedRequestSequence,
            input: target.input,
          })
          .then(() => {
            closeSentMessageEdit(session.operationId);
          })
          .catch(() => {
            setSentMessageEditSubmitting(session.operationId, false);
          });
        return;
      }
      void editMessage
        .mutateAsync({
          id: session.threadId,
          operationId: session.operationId,
          expectedRequestSequence: session.target.expectedRequestSequence,
          input: target.input,
          ...(execution
            ? {
                model: execution.model,
                permissionMode: execution.permissionMode,
                reasoningLevel: execution.reasoningLevel,
                executionInputSources: execution.executionInputSources,
                ...(execution.supportsServiceTier && execution.serviceTier
                  ? { serviceTier: execution.serviceTier }
                  : {}),
              }
            : {}),
        })
        .then(() => {
          closeSentMessageEdit(session.operationId);
        })
        .catch((error) => {
          setSentMessageEditSubmitting(session.operationId, false);
          showMutationErrorToast({
            error,
            fallbackMessage: "Failed to edit the message",
            lifecycleOperation: "edit_message",
          });
        });
    },
    [
      activeSentMessageEditSession,
      closeSentMessageEdit,
      editMessage,
      editPendingSteer,
      setSentMessageEditSubmitting,
    ],
  );
  const activeSentMessageEditTargetMessageId =
    activeSentMessageEditSession?.target.messageId ?? null;
  const inlineMessageEditor = useMemo<
    ThreadTimelineInlineMessageEditor | undefined
  >(
    () =>
      activeSentMessageEditTargetMessageId !== null
        ? {
            messageId: activeSentMessageEditTargetMessageId,
            onHostElementChange: setSentMessageEditHostElement,
          }
        : undefined,
    [activeSentMessageEditTargetMessageId],
  );
  const sentMessageEdit = useMemo<ThreadDetailSentMessageEdit | undefined>(
    () =>
      activeSentMessageEditSession
        ? {
            draft: activeSentMessageEditSession.draft,
            hostElement: sentMessageEditHostElement,
            isSubmitting: editMessage.isPending || editPendingSteer.isPending,
            operationId: activeSentMessageEditSession.operationId,
            onCancel: cancelSentMessageEdit,
            onSubmit: submitSentMessageEdit,
            updateDraft: updateSentMessageEditDraft,
          }
        : undefined,
    [
      activeSentMessageEditSession,
      cancelSentMessageEdit,
      editMessage.isPending,
      editPendingSteer.isPending,
      sentMessageEditHostElement,
      submitSentMessageEdit,
      updateSentMessageEditDraft,
    ],
  );
  return {
    handleEditSentMessage: canEditSentMessages
      ? handleEditSentMessage
      : undefined,
    handleEditPendingSteer: canEditPendingSteers
      ? handleEditPendingSteer
      : undefined,
    inlineMessageEditor,
    sentMessageEdit,
  };
}

function usePendingSteerActions({
  enabled,
  onEdit,
  projectId,
  threadId,
}: {
  enabled: boolean;
  onEdit: ThreadTimelineEditMessageHandler | undefined;
  projectId: string;
  threadId: string;
}) {
  const { mutateAsync: cancelPendingSteerAsync } = useCancelPendingSteer();
  const { mutateAsync: forcePendingSteerAsync } = useForcePendingSteer();
  const [busyRequestSequence, setBusyRequestSequence] = useState<number | null>(
    null,
  );
  const runExclusive = useCallback(
    <T,>(
      requestSequence: number,
      run: () => Promise<T>,
      onSuccess?: (result: T) => void,
    ) => {
      if (busyRequestSequence !== null) {
        return;
      }
      setBusyRequestSequence(requestSequence);
      void run()
        .then((result) => onSuccess?.(result))
        .catch(() => undefined)
        .finally(() => {
          setBusyRequestSequence((current) =>
            current === requestSequence ? null : current,
          );
        });
    },
    [busyRequestSequence],
  );
  const onCancel = useCallback(
    (requestSequence: number) => {
      runExclusive(
        requestSequence,
        () => cancelPendingSteerAsync({ threadId, requestSequence }),
        (result) => {
          getPromptDraftAccessor({
            kind: "thread",
            projectId,
            threadId,
          }).restoreUnsent(promptInputToDraft(result.input));
        },
      );
    },
    [cancelPendingSteerAsync, projectId, runExclusive, threadId],
  );
  const onForce = useCallback(
    (requestSequence: number) => {
      runExclusive(requestSequence, () =>
        forcePendingSteerAsync({ threadId, requestSequence }),
      );
    },
    [forcePendingSteerAsync, runExclusive, threadId],
  );
  return useMemo(
    () =>
      enabled
        ? {
            onForce,
            ...(onEdit !== undefined ? { onEdit } : {}),
            onCancel,
            busyRequestSequence,
          }
        : undefined,
    [busyRequestSequence, enabled, onCancel, onEdit, onForce],
  );
}

function useComposerFocusRequestKey(
  storageKey: string,
  focusRequest: number | undefined,
): string | number {
  const [nonce, setNonce] = useState(0);
  useEffect(
    () =>
      subscribeComposerFocusRequests(storageKey, () =>
        setNonce((current) => current + 1),
      ),
    [storageKey],
  );
  return focusRequest === undefined ? nonce : `${nonce}:${focusRequest}`;
}

function FailedTurnNotice({
  failedTurn,
  threadId,
}: {
  failedTurn: ThreadFailedTurn;
  threadId: string;
}) {
  const retry = useRetryThreadTurn();

  return (
    <PromptStackCard ariaLabel="Failed turn" className="overflow-hidden">
      <div
        role="status"
        className="flex min-h-8 items-center gap-1.5 py-1 pr-1 pl-3 text-xs"
      >
        <Icon
          name="AlertTriangle"
          className="size-3.5 shrink-0 text-warning-text"
          aria-hidden="true"
        />
        <span className="shrink-0 font-medium text-foreground">
          {failedTurn.inputAccepted ? "Turn failed" : "Not delivered"}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {failedTurn.inputAccepted
            ? "The agent stopped before finishing this turn."
            : "The agent never received this message."}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-2"
          disabled={retry.isPending}
          onClick={() =>
            retry.mutate({
              threadId,
              turnRequestId: failedTurn.turnRequestId,
            })
          }
        >
          {failedTurn.inputAccepted ? "Continue" : "Resend"}
        </Button>
      </div>
    </PromptStackCard>
  );
}

export function ThreadScreen({
  composer,
  environment,
  presentation,
  projectId,
  resolveMentionLink,
  thread,
  timelineEnabled,
  timelineHost,
}: ThreadScreenProps) {
  const timeline = useThreadTimelineController({
    enabled: timelineEnabled,
    threadId: thread.id,
  });
  const activeTurnDisplay = useProviderActiveTurnDisplay(thread.providerId);
  const transcriptCenteredMinWidth =
    useThreadContextCardTranscriptCenteredMinWidth();
  const pendingInteractionsQuery = useThreadPendingInteractions(thread.id);
  const pendingInteractions = pendingInteractionsQuery.data ?? [];
  const hasPendingInteraction = pendingInteractions.length > 0;
  const sendMessageMutation = useSendThreadMessage();
  const sendMessage = useMemo<SendMessageMutationLike>(
    () => ({
      isPending: sendMessageMutation.isPending,
      mutateAsync: sendMessageMutation.mutateAsync,
    }),
    [sendMessageMutation.isPending, sendMessageMutation.mutateAsync],
  );
  const childThreadsSection = useChildThreadsSection(
    thread.id,
    composer !== null,
  );
  const instanceId = useId();
  const handleAddToChat = useThreadComposerAddToChat(thread);
  const draftStorageKey = useMemo(
    () =>
      getPromptDraftAccessor({
        kind: "thread",
        projectId: thread.projectId,
        threadId: thread.id,
      }).storageKey,
    [thread.id, thread.projectId],
  );
  const composerFocusRequestKey = useComposerFocusRequestKey(
    draftStorageKey,
    composer?.focusRequest ?? undefined,
  );
  const { timelineLoading, timelineRows } = timeline;
  const messageRowIds = useMemo(
    () => new Set(collectConversationRows(timelineRows).map((row) => row.id)),
    [timelineRows],
  );
  const failedTurn =
    thread.failedTurn !== null && !thread.failedTurn.retryQueued
      ? thread.failedTurn
      : null;
  const isThreadTimelinePending = timelineLoading && timelineRows.length === 0;

  const {
    handleEditSentMessage,
    handleEditPendingSteer,
    inlineMessageEditor,
    sentMessageEdit,
  } = useSentMessageEditing({
    canStartEdit:
      composer !== null &&
      thread.canEditMessages &&
      !hasPendingInteraction &&
      !sendMessage.isPending &&
      !isThreadTimelinePending,
    canEditPendingSteer:
      composer !== null && !hasPendingInteraction && !isThreadTimelinePending,
    projectId: thread.projectId,
    threadId: thread.id,
    timelineLoading,
    timelineRows,
  });

  const pendingSteerActions = usePendingSteerActions({
    enabled: composer !== null,
    onEdit: handleEditPendingSteer,
    projectId: thread.projectId,
    threadId: thread.id,
  });

  const steerActiveThreadOnEnter = useSteerActiveThreadOnEnter();
  const isPanelPresentation = presentation.kind !== "page";
  const selectionAddToChat = composer ? handleAddToChat : undefined;
  const surface = (
    <SelectionAddToChatContext.Provider value={selectionAddToChat}>
      <MessageActionSurfaceProvider value={timelineHost.messageActionSurface}>
        <ThreadTimelineSurface
          activeThinking={timeline.activeThinking}
          activeTurnDisplay={activeTurnDisplay}
          contextBoundarySeq={timeline.contextBoundarySeq}
          hasOlderTimelineRows={timeline.hasOlderTimelineRows}
          hostConnectionNotice={buildHostConnectionNotice(
            thread,
            timelineHost.environmentHostName,
          )}
          isCatchingUpTimeline={timeline.isCatchingUpTimeline}
          isLoadingOlderTimelineRows={timeline.isLoadingOlderTimelineRows}
          isThreadTimelinePending={isThreadTimelinePending}
          timelineError={Boolean(timeline.timelineError)}
          loadingContent={
            isPanelPresentation ? (
              <ThreadTimelinePanelLoadingSkeleton />
            ) : undefined
          }
          timelineErrorClassName={
            isPanelPresentation ? "mx-2 mt-4 text-destructive" : undefined
          }
          leadingContent={timelineHost.leadingContent}
          instanceMessageActions={timelineHost.instanceMessageActions}
          onEditMessage={handleEditSentMessage}
          inlineMessageEditor={inlineMessageEditor}
          pendingSteerActions={pendingSteerActions}
          onLoadOlderRows={timeline.loadOlderTimelineRows}
          onPinnedToLatestRows={timeline.releaseRowsAboveLatestWindow}
          onTitleAction={timelineHost.onTitleAction ?? undefined}
          projectId={projectId}
          resolveMentionLink={resolveMentionLink}
          showOngoingIndicator={
            thread.status !== "stopping" &&
            !hasPendingInteraction &&
            isRunningThreadRuntimeDisplayStatus(thread.runtime.displayStatus) &&
            !isThreadTimelinePending
          }
          timelineRows={timelineRows}
          isStopping={thread.status === "stopping"}
          stoppingAnchorAt={thread.updatedAt}
          threadId={thread.id}
          threadRuntimeDisplayStatus={thread.runtime.displayStatus}
          unreadDividerAutoScroll={timelineHost.unreadDividerAutoScroll}
          unreadDividerPlacement={timelineHost.unreadDividerPlacement}
        />
      </MessageActionSurfaceProvider>
    </SelectionAddToChatContext.Provider>
  );

  const chrome = composer?.environmentChrome;
  const promptArea = composer ? (
    <ThreadDetailPromptArea
      composerId={
        presentation.kind === "page"
          ? THREAD_DETAIL_COMPOSER_ID
          : `${THREAD_DETAIL_COMPOSER_ID}-${instanceId}`
      }
      isPrimaryComposer={presentation.kind === "page"}
      permissionPolicy={composer.permissionPolicy}
      contextWindowUsage={timeline.contextWindowUsage}
      environmentCheckout={composer.environmentCheckout}
      environmentCompactLabel={chrome?.environmentCompactLabel}
      environmentHost={chrome?.environmentHost}
      environmentIcon={chrome?.environmentIcon}
      environmentLabel={chrome?.environmentLabel}
      environmentMachineProvider={chrome?.environmentMachineProvider}
      environmentProviderName={chrome?.environmentProviderName}
      canRestoreEnvironment={thread.canRestoreEnvironment}
      environmentGoneStatus={resolveEnvironmentGoneStatus(environment)}
      environmentHostId={environment?.hostId}
      onCreateNewThreadInEnvironment={
        composer.onCreateNewThreadInEnvironment ?? undefined
      }
      onOpenThreadInfo={composer.onOpenThreadInfo ?? undefined}
      projectId={projectId}
      resolveMentionLink={resolveMentionLink}
      composerFocusRequestKey={composerFocusRequestKey}
      sendMessage={sendMessage}
      sentMessageEdit={sentMessageEdit}
      steerActiveThreadOnEnter={steerActiveThreadOnEnter}
      pendingInteractions={pendingInteractions}
      queuedMessageCount={thread.queuedMessageCount}
      pendingTodos={timeline.pendingTodos}
      activePromptMode={timeline.activePromptMode}
      providerCommands={timeline.providerCommands}
      sessionOptions={timeline.sessionOptions}
      modelFallback={timeline.modelFallback}
      failedTurnNotice={
        failedTurn !== null ? (
          <FailedTurnNotice
            key={failedTurn.turnRequestId}
            failedTurn={failedTurn}
            threadId={thread.id}
          />
        ) : null
      }
      activeWorkflows={timeline.activeWorkflows}
      activeBackgroundCommands={timeline.activeBackgroundCommands}
      childThreadsSection={childThreadsSection}
      contextEnvironmentId={composer.contextEnvironmentId}
      thread={thread}
    />
  ) : null;

  switch (presentation.kind) {
    case "page":
      return (
        <div
          data-thread-window=""
          className="flex h-full min-h-0 min-w-0 flex-col overflow-clip"
        >
          <TimelineViewportProvider
            key={thread.id}
            messageIds={messageRowIds}
            threadId={thread.id}
          >
            <PageShell
              scrollBehavior="bottom-anchor"
              scrollAnchorThreadId={thread.id}
              scrollContentCenteredMinWidthPx={transcriptCenteredMinWidth}
              shellClassName="!mx-0 !mt-0 md:!mx-0 md:!mt-0"
              scrollAreaClassName="scroll-pt-4"
              contentClassName="gap-2 pt-4"
              footerClassName="chat-prompt-box"
              footer={promptArea}
              scrollOverlay={
                <>
                  <ThreadContextCard />
                  <TimelineViewportScrollSource />
                  <PluginThreadRail
                    threadId={thread.id}
                    projectId={projectId}
                    environmentId={thread.environmentId}
                  />
                </>
              }
            >
              {surface}
            </PageShell>
          </TimelineViewportProvider>
        </div>
      );
    case "panel":
      return (
        <WithoutThreadContextCard>
          <ThreadScreenPanelShell
            presentation={presentation}
            promptArea={promptArea}
            surface={surface}
            threadId={thread.id}
          />
        </WithoutThreadContextCard>
      );
    case "transcript":
      return (
        <WithoutThreadContextCard>
          {presentation.layout === "contained" ? (
            <div className="min-h-0 flex-1 overflow-y-auto bg-background px-2 pb-3 pt-3">
              {surface}
            </div>
          ) : (
            <div className="bg-background px-2 pb-3 pt-3">{surface}</div>
          )}
        </WithoutThreadContextCard>
      );
  }
}

function ThreadScreenPanelShell({
  presentation,
  promptArea,
  surface,
  threadId,
}: {
  presentation: Extract<ThreadScreenPresentation, { kind: "panel" }>;
  promptArea: ReactNode;
  surface: ReactNode;
  threadId: string;
}) {
  const { layout, measure, tone } = presentation;
  const surfaceClassName = tone === "sidebar" ? "bg-sidebar" : "bg-background";
  const pageWidthClassName = "max-w-[760px]";
  const footer = (
    <div className={cn("relative", surfaceClassName)}>
      <OverflowFade placement="above" tone={tone} />
      <div
        className={cn(
          "px-4 pb-4 pt-2",
          layout === "contained" && ["mx-auto w-full", pageWidthClassName],
        )}
      >
        {promptArea}
      </div>
    </div>
  );
  if (layout === "document") {
    return (
      <div
        key={threadId}
        data-thread-window=""
        data-surface-tone={tone}
        className={cn("flex min-w-0 flex-col", surfaceClassName)}
      >
        <div
          className={cn(
            "mx-auto flex w-full min-w-0 flex-col",
            measure === "page" ? "px-4 pb-3 pt-3" : "px-2 pb-3 pt-3",
            measure === "page" ? pageWidthClassName : "max-w-none",
          )}
        >
          {surface}
        </div>
        <div className="sticky bottom-0 z-20">{footer}</div>
      </div>
    );
  }
  return (
    <div
      data-thread-window=""
      data-surface-tone={tone}
      className="flex min-h-0 flex-1 flex-col"
    >
      <BottomAnchoredScrollBody
        key={threadId}
        scrollAreaClassName={cn(surfaceClassName, "scroll-pt-4")}
        contentClassName="!pb-3 !pt-4"
        maxWidthClassName={pageWidthClassName}
        footer={footer}
        scrollAnchorThreadId={threadId}
      >
        {surface}
      </BottomAnchoredScrollBody>
    </div>
  );
}
