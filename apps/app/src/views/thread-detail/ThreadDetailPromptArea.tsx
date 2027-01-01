import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import { visibleQueuedMessages } from "@/lib/queued-system-notice";
import { useQueuedMessagesExpanded } from "@/components/promptbox/banner/queued-messages-expanded";
import type { MachineRemovalStatus } from "@/lib/machine-removal-display";
import { ThreadMachineStatus } from "@/components/promptbox/banner/ThreadMachineStatus";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useImmediateRouteNavigate } from "@/components/ui/app-route-anchor";
import type { IconName } from "@bb/shared-ui/icon";
import type { PromptMentionLinkResolver } from "@bb/client-core";
import {
  getFollowUpPromptPlaceholder,
  getCompactFollowUpPromptPlaceholder,
} from "@/components/promptbox/follow-up-placeholder";
import { DEFAULT_SERVICE_TIER, PERSONAL_PROJECT_ID } from "@bb/domain";
import type {
  PermissionMode,
  ReasoningLevel,
  ServiceTier,
  PendingInteraction,
  PromptInput,
  ThreadQueuedMessage,
  ThreadTimelineActivePromptMode,
  ThreadTimelineModelFallback,
  ThreadTimelinePendingTodos,
  ThreadWithRuntime,
} from "@bb/domain";
import type {
  ProviderCommand,
  ThreadTimelineSessionOption,
  SendMessageRequest,
  ThreadTimelineResponse,
  TimelineWorkflowWorkRow,
} from "@bb/server-contract";
import type {
  ExperimentalComposerSelection,
  PluginComposerScope,
} from "@get-bb/plugin-sdk";
import type { ComposerSubmitExtras } from "@get-bb/plugin-sdk/internal/composer-handle";
import {
  readExecutionSelection,
  resolveComposerSelectionDeadline,
  useCommittedComposerState,
  waitForSettledComposerState,
  waitUntilComposerStateSettled,
  type CommittedComposerState,
  type CommittedComposerStateController,
} from "@/components/promptbox/composer-selection-settle";
import { ThreadPendingInteractionBanners } from "@/components/thread/pending-interactions/ThreadPendingInteractionBanner";
import {
  type ComposerDraftStore,
  type PluginComposerHost,
  useComposerHostDraftNotifier,
  useComposerHostSelection,
  usePublishPluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import {
  ThreadChildThreadsBanner,
  ThreadPromptContextBanner,
  type ThreadPromptChildThreadsSection,
} from "@/components/promptbox/banner/ThreadPromptContextBanner";
import { ThreadTodoCard } from "@/components/promptbox/banner/ThreadTodoCard";
import { ThreadPromptModeCard } from "@/components/promptbox/banner/ThreadPromptModeCard";
import { ThreadWorkflowStack } from "@/components/promptbox/banner/ThreadWorkflowStack";
import { useAgentPresentation } from "@/components/plugin/ProviderIcon";
import { useThreadProvider } from "@/components/thread/thread-provider-context";
import { ThreadBackgroundCommandsCard } from "@/components/promptbox/banner/ThreadBackgroundCommandsCard";
import { ThreadModelFallbackCard } from "@/components/promptbox/banner/ThreadModelFallbackCard";
import { InlineMessageEditorFrame } from "@/components/promptbox/InlineMessageEditorFrame";
import type { ModelReasoningPickerHandoffSelection } from "@/components/pickers/ModelReasoningPicker";
import {
  buildSessionOptionMenuSections,
  sessionOptionViewSelections,
  SessionOptionsMenu,
  splitSessionOptionsByPlacement,
  type SessionOptionChoices,
} from "@/components/pickers/SessionOptionsMenu";
import { useThreadSessionOptionChoices } from "./useThreadSessionOptionChoices";
import { useDraftSubmission } from "./useDraftSubmission";
import {
  LazyQueuedMessagesList,
  QueuedMessagesPendingCard,
  type QueuedMessageInlineEditor,
} from "@/components/promptbox/banner/LazyQueuedMessagesList";
import {
  ThreadDetailsButton,
  ThreadEnvironmentSummary,
} from "@/components/promptbox/ThreadEnvironmentSummary";
import type { MachineLabelHost } from "@/components/machines/MachineLabel";
import type { MachineProviderPresentation } from "@/components/plugin/MachineProviderIcon";
import type { WorkspaceCheckoutDisplay } from "@bb/shared-ui/lib/workspace-checkout-display";
import { useComposerTextEffects } from "@/lib/composer-text-effects";
import { useLatestRef } from "@bb/shared-ui/hooks/use-latest-ref";
import {
  getPromptDraftAccessor,
  insertDraftAttachment,
  sendPromptDraft,
  type PromptDraftController,
} from "@/hooks/usePromptDraftStorage";
import { appToast } from "@/components/ui/app-toast";
import { useThreadCreationOptions } from "@/hooks/useThreadCreationOptions";
import { useProjectDisplayName } from "@/hooks/queries/sidebar-navigation-query";
import {
  useActiveComposerDraft,
  useComposerAttachmentUploads,
  useDraftAttachmentUploads,
  useComposerTypeahead,
  useInlineQueuedMessageEditing,
  useQueuedMessageActions,
  type InlineQueuedMessageEditState,
  type UnsavedEditReason,
} from "@/components/thread/composer";
import {
  useCreateThread,
  useCancelThreadPlan,
  useStopThread,
  useStopThreadBackgroundTask,
} from "@/hooks/mutations/thread-runtime-mutations";
import {
  useRestoreThreadEnvironment,
  useUnarchiveThread,
} from "@/hooks/mutations/thread-state-mutations";
import { orderPendingInteractions } from "@/hooks/queries/thread-queries";
import { useThreadQueuedMessages } from "@/hooks/queries/thread-panel-queries";
import { useThreadPromptHistory } from "@/hooks/queries/thread-detail-queries";
import { useThreadDefaultExecutionOptions } from "@/hooks/queries/thread-default-execution-options-query";
import {
  getMutationErrorMessage,
  reportMutationError,
} from "@/lib/mutation-errors";
import { promptHistoryEntriesToDrafts } from "@/lib/prompt-history";
import { usePromptHistoryEnabled } from "@/hooks/usePromptHistoryEnabled";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import {
  buildThreadHandoffCreateRequest,
  buildThreadHandoffFollowUpDraft,
  stripLeadingThreadHandoffCommand,
  stripThreadHandoffPrefix,
  THREAD_HANDOFF_COMMAND_SUGGESTION,
  threadHandoffDraftAfterSourceRemoved,
  type ThreadHandoffCreateSeed,
} from "@bb/client-core";
import {
  emptyPromptDraftState,
  promptDraftToInput,
  type PromptDraftState,
} from "@bb/client-core";
import {
  FollowUpPromptBox,
  type FollowUpComposerProps,
  type FollowUpPromptBoxProps,
  type FollowUpSubmitMode,
} from "@/components/promptbox/FollowUpPromptBox";
import type { SendMessageMutationLike } from "./threadDetailMutationTypes";
import { useTimeHasPassed } from "@/hooks/useTimeHasPassed";
import {
  buildAutoFollowUpRequest,
  buildFollowUpSubmitMode,
  buildFollowUpShortcutRequest,
  canCompactBeforeSend,
  canSubmitFollowUpShortcut,
  resolveDefaultExecutionOptionsState,
  shouldQueueFollowUpMessage,
  type FollowUpExecutionSelection,
} from "@bb/client-core";
import { openThread } from "@/lib/split-layout/openThread";

const ignoreReportedSubmitError = () => {};
const ignorePermissionModeChange = () => {};

export interface ThreadDetailSentMessageEdit {
  draft: PromptDraftState;
  hostElement: HTMLDivElement | null;
  isSubmitting: boolean;
  operationId: string;
  onCancel: () => void;
  onSubmit: (target: {
    execution: FollowUpExecutionSelection;
    input: PromptInput[];
  }) => void;
  updateDraft: (
    update: (current: PromptDraftState) => PromptDraftState,
  ) => void;
}

const NO_SESSION_OPTION_SELECTIONS: SessionOptionChoices = {};
const EMPTY_QUEUED_MESSAGES: readonly ThreadQueuedMessage[] = [];
const NO_INLINE_EDITOR_SELECTION: ExperimentalComposerSelection = {};

export type ThreadComposerPermissionPolicy = "editable" | "snapshot";

interface ThreadDetailPromptAreaProps {
  canRestoreEnvironment: boolean;
  composerId: string;
  isPrimaryComposer: boolean;
  permissionPolicy: ThreadComposerPermissionPolicy;
  contextWindowUsage?: ThreadTimelineResponse["contextWindowUsage"];
  environmentCheckout?: WorkspaceCheckoutDisplay;
  environmentCompactLabel?: string;
  environmentGoneStatus: "destroyed" | MachineRemovalStatus | null;
  environmentHostId?: string;
  environmentHost?: MachineLabelHost;
  environmentMachineProvider?: MachineProviderPresentation | null;
  environmentIcon?: IconName;
  environmentLabel?: string;
  environmentProviderName?: string;
  onCreateNewThreadInEnvironment?: () => void;
  onOpenThreadInfo?: () => void;
  pendingInteractions: readonly PendingInteraction[];
  queuedMessageCount: number;
  projectId: string;
  resolveMentionLink: PromptMentionLinkResolver;
  pendingTodos: ThreadTimelinePendingTodos | null;
  activePromptMode: ThreadTimelineActivePromptMode | null;
  providerCommands: readonly ProviderCommand[] | null;
  sessionOptions: readonly ThreadTimelineSessionOption[] | null;
  modelFallback: ThreadTimelineModelFallback | null;
  failedTurnNotice: ReactNode;
  activeWorkflows: TimelineWorkflowWorkRow[];
  activeBackgroundCommands: TimelineWorkflowWorkRow[];
  childThreadsSection: ThreadPromptChildThreadsSection | null;
  contextEnvironmentId: string | null;
  sendMessage: SendMessageMutationLike;
  sentMessageEdit?: ThreadDetailSentMessageEdit;
  steerActiveThreadOnEnter: boolean;
  composerFocusRequestKey: string | number;
  thread: ThreadWithRuntime;
}

interface InlineDraftComposerOptions {
  attachments: FollowUpPromptBoxProps["attachments"];
  canModifierSubmit: boolean;
  compactPromptPlaceholder: string;
  composerId: string;
  draft: ComposerDraftStore;
  editFocusNonce: number;
  execution: FollowUpPromptBoxProps["execution"];
  executionReadOnly: boolean;
  focusSessionKey: string | number;
  historyResetKey: string;
  isSubmitting: boolean;
  onEscape?: FollowUpComposerProps["onEscape"];
  onSelectHistoryEntry: (draft: PromptDraftState) => void;
  permission: FollowUpPromptBoxProps["permission"];
  permissionReadOnly: boolean;
  pluginComposerHost: PluginComposerHost;
  promptActions: FollowUpPromptBoxProps["promptActions"];
  promptPlaceholder: string;
  submit: () => void;
  submitMode: FollowUpSubmitMode;
  submitTitle?: string;
  suppressPluginComposerCustomizations?: boolean;
  textEffects: FollowUpPromptBoxProps["textEffects"];
  threadRuntimeDisplayStatus: FollowUpComposerProps["threadRuntimeDisplayStatus"];
  typeahead: FollowUpPromptBoxProps["typeahead"];
  collapseResetKey: string;
}

function buildInlineDraftComposer(options: InlineDraftComposerOptions) {
  return (
    <FollowUpPromptBox
      id={options.composerId}
      attachments={options.attachments}
      stack={null}
      composer={{
        history: {
          entries: [],
          onSelectEntry: options.onSelectHistoryEntry,
          resetKey: options.historyResetKey,
        },
        isFollowUpSubmitting: options.isSubmitting,
        draft: options.draft,
        onModifierSubmit: options.submit,
        onSubmit: options.submit,
        onEscape: options.onEscape,
        submitTitle: options.submitTitle,
        compactPromptPlaceholder: options.compactPromptPlaceholder,
        promptPlaceholder: options.promptPlaceholder,
        canModifierSubmit: options.canModifierSubmit,
        steerActiveThreadOnEnter: false,
        submitMode: options.submitMode,
        threadRuntimeDisplayStatus: options.threadRuntimeDisplayStatus,
      }}
      pluginComposerHost={options.pluginComposerHost}
      pluginComposerScope={options.pluginComposerHost.scope}
      suppressPluginComposerCustomizations={
        options.suppressPluginComposerCustomizations
      }
      textEffects={options.textEffects}
      environmentSummary={null}
      contextWindowUsage={null}
      execution={options.execution}
      executionReadOnly={options.executionReadOnly}
      permission={options.permission}
      permissionReadOnly={options.permissionReadOnly}
      typeahead={options.typeahead}
      promptActions={options.promptActions}
      collapseResetKey={options.collapseResetKey}
      preferExpanded
      focusEndKey={`${options.focusSessionKey}:${options.editFocusNonce}`}
      isPrimaryComposer={false}
      showScrollToBottomButton={false}
    />
  );
}

interface ThreadComposerSelectionState extends CommittedComposerState {
  selectedProviderId: string;
  selectedThreadModel: string;
  reasoningLevel: ReasoningLevel;
  serviceTier: ServiceTier | undefined;
  supportsServiceTier: boolean;
  permissionMode: PermissionMode;
  providerIds: readonly string[];
  isHandoffSelection: boolean;
  changeProvider: (providerId: string) => void;
  changeModel: (model: string) => void;
  handoffSelect: (selection: ModelReasoningPickerHandoffSelection) => void;
  changeReasoning: (level: ReasoningLevel) => void;
  changeServiceTier: (tier: ServiceTier | undefined) => void;
  changePermissionMode: (mode: PermissionMode) => void;
}

const UNSAVED_QUEUED_EDIT_DESCRIPTIONS: Record<UnsavedEditReason, string> = {
  "changed-after-save": "The message was saved without your latest changes.",
  "left-queue": "The message left the queue before the edit was saved.",
  "not-saved":
    "The edit was not saved. If the message is still queued, its original text will be sent.",
};

type InlineQueuedMessageEditSession = Pick<
  InlineQueuedMessageEditState,
  "editSessionId" | "queuedMessageId"
>;

function isInlineQueuedMessageEditSession(
  current: InlineQueuedMessageEditState | null,
  session: InlineQueuedMessageEditSession,
): current is InlineQueuedMessageEditState {
  return (
    current?.editSessionId === session.editSessionId &&
    current.queuedMessageId === session.queuedMessageId
  );
}

const ENDED_EDIT_SESSION_DRAFT = emptyPromptDraftState();

function readInlineQueuedMessageDraft(
  editStateRef: RefObject<InlineQueuedMessageEditState | null>,
  session: InlineQueuedMessageEditSession,
  fallback: PromptDraftState,
): PromptDraftState {
  const current = editStateRef.current;
  return isInlineQueuedMessageEditSession(current, session)
    ? current.draft
    : fallback;
}

function writeInlineQueuedMessageDraft(
  editStateRef: RefObject<InlineQueuedMessageEditState | null>,
  session: InlineQueuedMessageEditSession,
  draft: PromptDraftState,
  commit: (next: InlineQueuedMessageEditState) => void,
): void {
  const current = editStateRef.current;
  if (isInlineQueuedMessageEditSession(current, session)) {
    commit({ ...current, draft });
  }
}

function isInlineQueuedMessageEditSessionActive(
  editStateRef: RefObject<InlineQueuedMessageEditState | null>,
  session: InlineQueuedMessageEditSession,
): boolean {
  return isInlineQueuedMessageEditSession(editStateRef.current, session);
}

function isSentMessageEditActive(
  sentMessageEditRef: RefObject<ThreadDetailSentMessageEdit | undefined>,
  operationId: string,
): boolean {
  return sentMessageEditRef.current?.operationId === operationId;
}

function readSentMessageEditDraft(
  sentMessageEditRef: RefObject<ThreadDetailSentMessageEdit | undefined>,
  operationId: string,
  fallback: PromptDraftState,
): PromptDraftState {
  const current = sentMessageEditRef.current;
  return current?.operationId === operationId ? current.draft : fallback;
}

function writeSentMessageEditDraft(
  sentMessageEditRef: RefObject<ThreadDetailSentMessageEdit | undefined>,
  operationId: string,
  nextDraft: PromptDraftState,
): void {
  const current = sentMessageEditRef.current;
  if (current?.operationId === operationId) {
    current.updateDraft(() => nextDraft);
  }
}

async function applyThreadComposerSelection(
  selectionState: CommittedComposerStateController<ThreadComposerSelectionState>,
  selection: ExperimentalComposerSelection,
): Promise<ExperimentalComposerSelection> {
  const deadline = resolveComposerSelectionDeadline();
  const { observer } = selectionState;
  let state = await observer.waitUntil(() => true, deadline);
  const settle = async (requireSettled: boolean) => {
    state = await waitForSettledComposerState(
      selectionState,
      deadline,
      requireSettled,
    );
  };
  const ensureSettled = async () => {
    if (state.isSettled) return;
    state = await waitUntilComposerStateSettled(selectionState, deadline);
  };
  if (selection.providerId !== undefined) await ensureSettled();
  if (
    selection.providerId !== undefined &&
    selection.providerId !== state.selectedProviderId &&
    state.providerIds.includes(selection.providerId)
  ) {
    state.changeProvider(selection.providerId);
    await settle(true);
  }
  const providerMatches =
    selection.providerId === undefined ||
    state.selectedProviderId === selection.providerId;
  if (providerMatches && selection.model !== undefined) {
    await ensureSettled();
    if (state.isHandoffSelection) {
      state.handoffSelect({
        providerId: state.selectedProviderId,
        model: selection.model,
        reasoningLevel: selection.reasoningLevel ?? state.reasoningLevel,
      });
    } else {
      state.changeModel(selection.model);
    }
    await settle(false);
  }
  if (providerMatches && selection.reasoningLevel !== undefined) {
    await ensureSettled();
    state.changeReasoning(selection.reasoningLevel);
    await settle(false);
  }
  if (selection.serviceTier !== undefined && state.supportsServiceTier) {
    state.changeServiceTier(selection.serviceTier);
    await settle(false);
  }
  if (selection.permissionMode !== undefined) {
    state.changePermissionMode(selection.permissionMode);
    await settle(false);
  }
  await settle(true);
  return readExecutionSelection(state);
}

async function runWhileFollowUpShortcutSending(
  setSending: (sending: boolean) => void,
  task: () => Promise<void>,
): Promise<void> {
  setSending(true);
  try {
    await task();
  } finally {
    setSending(false);
  }
}

async function runWhileCreatingHandoffThread(
  creatingRef: RefObject<boolean>,
  task: () => Promise<void>,
): Promise<void> {
  creatingRef.current = true;
  try {
    await task();
  } finally {
    creatingRef.current = false;
  }
}

export function ThreadDetailPromptArea({
  canRestoreEnvironment,
  composerId,
  isPrimaryComposer,
  permissionPolicy,
  contextWindowUsage,
  environmentCheckout,
  environmentCompactLabel,
  environmentGoneStatus,
  environmentHostId,
  environmentHost,
  environmentMachineProvider,
  environmentIcon,
  environmentLabel,
  environmentProviderName,
  onCreateNewThreadInEnvironment,
  onOpenThreadInfo,
  pendingInteractions,
  queuedMessageCount,
  projectId,
  resolveMentionLink,
  pendingTodos,
  activePromptMode,
  providerCommands,
  sessionOptions,
  modelFallback,
  failedTurnNotice,
  activeWorkflows,
  activeBackgroundCommands,
  childThreadsSection,
  contextEnvironmentId,
  sendMessage,
  sentMessageEdit,
  steerActiveThreadOnEnter,
  composerFocusRequestKey,
  thread,
}: ThreadDetailPromptAreaProps) {
  const navigate = useImmediateRouteNavigate();
  const defaultExecutionOptionsQuery = useThreadDefaultExecutionOptions(
    thread.id,
    {
      enabled: true,
    },
  );
  const defaultExecutionOptions = defaultExecutionOptionsQuery.data;
  const verifiedDefaultExecutionOptions =
    defaultExecutionOptionsQuery.isPlaceholderData
      ? undefined
      : defaultExecutionOptions;
  const hasResolvedDefaultExecutionOptions =
    verifiedDefaultExecutionOptions !== undefined;
  const hasConcreteDefaultExecutionOptions =
    verifiedDefaultExecutionOptions !== undefined &&
    verifiedDefaultExecutionOptions !== null;
  const defaultExecutionOptionsState = resolveDefaultExecutionOptionsState({
    hasConcreteDefaultExecutionOptions,
    hasResolvedDefaultExecutionOptions,
    isError: defaultExecutionOptionsQuery.isError,
  });
  const isDefaultExecutionOptionsLoading =
    defaultExecutionOptionsState === "loading";
  const queuedMessagesQuery = useThreadQueuedMessages(thread.id, {
    enabled: true,
  });
  const queuedMessages = queuedMessagesQuery.data ?? EMPTY_QUEUED_MESSAGES;
  const provider = useThreadProvider();
  const hidesActivity =
    useAgentPresentation(provider.providerId, provider.pluginId)?.activity ===
    "hidden";
  const drawerQueuedMessages = useMemo(() => {
    const visible = visibleQueuedMessages(queuedMessages);
    return hidesActivity
      ? visible.filter((message) => message.initiator !== "agent")
      : visible;
  }, [hidesActivity, queuedMessages]);
  const queuedMessagesPending =
    queuedMessagesQuery.data === undefined && queuedMessageCount > 0;
  const queuedMessagesRef =
    useLatestRef<readonly ThreadQueuedMessage[]>(queuedMessages);
  const [bottomPluginFocusNonce, setBottomPluginFocusNonce] = useState(0);
  const [editFocusNonce, setEditFocusNonce] = useState(0);
  const focusBottomPluginComposer = useCallback(() => {
    setBottomPluginFocusNonce((nonce) => nonce + 1);
  }, []);
  const focusInlinePluginComposer = useCallback(() => {
    setEditFocusNonce((nonce) => nonce + 1);
  }, []);
  const sentMessageEditRef = useLatestRef(sentMessageEdit);
  const clearInlineAttachmentErrorRef = useRef<() => void>(() => {});
  const sourceThreadDisplayTitle = getThreadDisplayTitle({
    id: thread.id,
    title: thread.title,
    titleFallback: thread.titleFallback,
  });
  const {
    inlineEditingQueuedMessage,
    inlineEditingQueuedMessageRef,
    commitInlineQueuedMessage,
    updateInlineQueuedMessage,
    dismissInlineQueuedMessageEditor,
    closeInlineQueuedMessageEditor,
    abandonInlineQueuedMessageEdit,
    settleInlineQueuedMessageSave,
    beginEditQueuedMessage,
    queuedMessageDraftSession,
  } = useInlineQueuedMessageEditing({
    ownerThreadId: thread.id,
    queuedMessages,
    onBeginEdit: () => {
      clearInlineAttachmentErrorRef.current();
      setEditFocusNonce((nonce) => nonce + 1);
    },
    onUnsavedEditLost: (draft, reason) => {
      getPromptDraftAccessor({
        kind: "thread",
        projectId,
        threadId: thread.id,
      }).restoreUnsent(draft);
      appToast.warning(
        `Your queued message edit is in the composer of "${sourceThreadDisplayTitle}"`,
        { description: UNSAVED_QUEUED_EDIT_DESCRIPTIONS[reason] },
      );
    },
  });
  const inlineDraftSession = queuedMessageDraftSession;
  const inlineDraftSessionRef = useLatestRef(inlineDraftSession);
  const promptHistoryEnabled = usePromptHistoryEnabled();
  const { data: promptHistoryEntries = [] } = useThreadPromptHistory(
    thread.id,
    {
      enabled: promptHistoryEnabled,
    },
  );
  const stopThread = useStopThread();
  const cancelThreadPlan = useCancelThreadPlan();
  const { mutate: stopBackgroundTask } = useStopThreadBackgroundTask();
  const unarchiveThread = useUnarchiveThread();
  const restoreThreadEnvironment = useRestoreThreadEnvironment();
  const createThread = useCreateThread();
  const projectName = useProjectDisplayName(
    thread.projectId === PERSONAL_PROJECT_ID ? undefined : thread.projectId,
  );
  const {
    promptDraft,
    hasPromptDraftInput,
    inlineComposerDraftInput,
    updateActiveComposerAttachments,
  } = useActiveComposerDraft({
    draftScope: {
      kind: "thread",
      projectId,
      threadId: thread.id,
    },
    inlineDraft: inlineEditingQueuedMessage?.draft ?? null,
    inlineSessionRef: inlineDraftSessionRef,
  });
  const { isSubmitting: isDraftSubmitting, submitDraft } = useDraftSubmission(
    promptDraft.storageKey,
  );
  const subscribeInlineQueuedDraft = useComposerHostDraftNotifier(
    inlineEditingQueuedMessage?.draft ?? null,
  );
  const subscribeSentMessageEditDraft = useComposerHostDraftNotifier(
    sentMessageEdit?.draft ?? null,
  );
  const updateSentMessageEditDraft = sentMessageEdit?.updateDraft;
  const addSentMessageEditAttachment = useCallback<
    PromptDraftController["addAttachment"]
  >(
    (attachment, followingPaths) => {
      updateSentMessageEditDraft?.((current) =>
        insertDraftAttachment(current, attachment, followingPaths),
      );
    },
    [updateSentMessageEditDraft],
  );
  const {
    bottomAttachmentError,
    setBottomAttachmentError,
    handleAttachBottomFiles,
    isAttachingBottomFiles,
    bottomPendingUploads,
    inlineAttachmentError,
    setInlineAttachmentError,
    handleAttachInlineFiles,
    isAttachingInlineFiles,
    inlinePendingUploads,
  } = useComposerAttachmentUploads({
    projectId,
    promptDraft,
    inlineEditSessionId: inlineDraftSession?.editSessionId ?? null,
    inlineSessionRef: inlineDraftSessionRef,
  });
  const {
    attachmentError: sentMessageAttachmentError,
    handleAttachFiles: handleAttachSentMessageFiles,
    isAttachingFiles: isAttachingSentMessageFiles,
    pendingUploads: sentMessagePendingUploads,
  } = useDraftAttachmentUploads({
    projectId,
    draft: sentMessageEdit
      ? {
          storageKey: sentMessageEdit.operationId,
          addAttachment: addSentMessageEditAttachment,
        }
      : null,
  });
  useLayoutEffect(() => {
    clearInlineAttachmentErrorRef.current = () =>
      setInlineAttachmentError(null);
  }, [setInlineAttachmentError]);
  const promptTextEffects = useComposerTextEffects(promptDraft.storageKey);
  const queuedComposerTextEffects = useComposerTextEffects(
    inlineEditingQueuedMessage
      ? `queued-message:${thread.id}:${inlineEditingQueuedMessage.queuedMessageId}:${inlineEditingQueuedMessage.editSessionId}`
      : null,
  );
  const sentMessageComposerTextEffects = useComposerTextEffects(
    sentMessageEdit
      ? `sent-message:${thread.id}:${sentMessageEdit.operationId}`
      : null,
  );
  const [expandedBannerSegment, setExpandedBannerSegment] = useState<
    string | null
  >(null);
  const [isChildThreadsExpanded, setIsChildThreadsExpanded] = useState(false);
  const [isTodoExpanded, setIsTodoExpanded] = useState(false);
  const [expandedWorkflowIds, setExpandedWorkflowIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const toggleWorkflowExpanded = useCallback((workflowId: string) => {
    setExpandedWorkflowIds((current) => {
      const next = new Set(current);
      if (!next.delete(workflowId)) {
        next.add(workflowId);
      }
      return next;
    });
  }, []);
  const [workflowStackExpandedThreadId, setWorkflowStackExpandedThreadId] =
    useState<string | null>(null);
  const runningWorkflowCount = activeWorkflows.filter(
    (workflow) => workflow.status === "pending",
  ).length;
  if (workflowStackExpandedThreadId !== null && runningWorkflowCount < 2) {
    setWorkflowStackExpandedThreadId(null);
  }
  const isWorkflowStackExpanded = workflowStackExpandedThreadId === thread.id;
  const [queueExpanded, setQueueExpanded] = useQueuedMessagesExpanded({
    threadId: thread.id,
    queuedMessages:
      queuedMessagesQuery.data === undefined ? null : drawerQueuedMessages,
  });
  const [isBackgroundCommandsExpanded, setIsBackgroundCommandsExpanded] =
    useState(false);
  const [isFollowUpShortcutSending, setIsFollowUpShortcutSending] =
    useState(false);
  const promptHistoryDrafts = useMemo(
    () => promptHistoryEntriesToDrafts(promptHistoryEntries),
    [promptHistoryEntries],
  );
  const [handoffSourceSelection, setHandoffSourceSelection] = useState<{
    threadId: string;
    execution: ModelReasoningPickerHandoffSelection;
    serviceTier: ServiceTier | undefined;
    permissionMode: PermissionMode;
    overriddenFallbackIdentity: string | null;
  } | null>(null);
  const isHandoffSelection = handoffSourceSelection?.threadId === thread.id;
  const sessionOptionChoices = useThreadSessionOptionChoices({
    threadId: thread.id,
    options: sessionOptions,
  });
  const placedSessionOptions = useMemo(
    () => splitSessionOptionsByPlacement(sessionOptions ?? []),
    [sessionOptions],
  );
  const liveSessionOptionSelections = useMemo(
    () =>
      isHandoffSelection
        ? NO_SESSION_OPTION_SELECTIONS
        : sessionOptionViewSelections(
            sessionOptions ?? [],
            sessionOptionChoices.choices,
          ),
    [isHandoffSelection, sessionOptionChoices.choices, sessionOptions],
  );
  const pickerSessionOptionSections = useMemo(
    () =>
      buildSessionOptionMenuSections(
        placedSessionOptions.picker,
        sessionOptionChoices.choices,
      ),
    [placedSessionOptions.picker, sessionOptionChoices.choices],
  );
  const {
    executionOptionsRouting,
    selectedProviderId,
    setSelectedProviderId,
    setProviderModelReasoning,
    providers,
    providerOptions,
    hasMultipleProviders,
    selectedProviderComposerActions,
    selectedModel,
    setSelectedModel,
    serviceTier,
    setServiceTier,
    reasoningLevel,
    setReasoningLevel,
    permissionMode: selectedPermissionMode,
    setPermissionMode: setSelectedPermissionMode,
    activeModel,
    modelOptions,
    moreModelOptions,
    isLoadingModels,
    modelCatalogIsSettled,
    modelLoadFailed,
    modelLoadError,
    reasoningOptions,
    isLoadingReasoning,
    resolveReasoningForModel,
    permissionModeOptions,
    supportsPermissionModeSelection,
    supportsServiceTier,
    serviceTierSupportByProvider,
    serviceTierOptions,
    executionInputSources,
  } = useThreadCreationOptions({
    enabled: thread.archivedAt === null,
    environmentId: thread.environmentId ?? undefined,
    environmentHostId,
    scope: "component-local",
    resetKey: thread.id,
    sessionOptionSelections: liveSessionOptionSelections,
    initialProviderId: thread.providerId,
    initialModel:
      modelFallback?.fallbackModel ?? defaultExecutionOptions?.model,
    initialServiceTier: defaultExecutionOptions?.serviceTier,
    initialReasoningLevel: defaultExecutionOptions?.reasoningLevel,
    initialPermissionMode: defaultExecutionOptions?.permissionMode,
    initialEnvironmentSelectionValue: thread.environmentId ?? undefined,
  });
  const isPermissionSnapshot = permissionPolicy === "snapshot";
  const permissionMode = isPermissionSnapshot
    ? (defaultExecutionOptions?.permissionMode ?? selectedPermissionMode)
    : selectedPermissionMode;
  const setPermissionMode = isPermissionSnapshot
    ? ignorePermissionModeChange
    : setSelectedPermissionMode;
  const fallbackIdentity = modelFallback
    ? `${thread.id}:${modelFallback.sourceSeq}`
    : null;
  const [overriddenFallbackIdentity, setOverriddenFallbackIdentity] = useState<
    string | null
  >(null);
  const isFallbackModelActive =
    !isHandoffSelection &&
    selectedProviderId === thread.providerId &&
    modelFallback !== null &&
    overriddenFallbackIdentity !== fallbackIdentity;
  const effectiveSelectedModel = isFallbackModelActive
    ? modelFallback.fallbackModel
    : (activeModel?.model ?? selectedModel);
  const handleModelChange = useCallback(
    (model: string) => {
      if (fallbackIdentity !== null) {
        setOverriddenFallbackIdentity(fallbackIdentity);
      }
      setSelectedModel(model);
    },
    [fallbackIdentity, setSelectedModel],
  );
  const handoffSeed = useMemo<ThreadHandoffCreateSeed>(
    () => ({
      environmentId: thread.environmentId,
      parent:
        thread.parentThreadId === null
          ? null
          : {
              threadId: thread.parentThreadId,
              notifications: thread.parentNotifications,
            },
      projectId: thread.projectId,
      sectionId: thread.sectionId,
      sourceThreadId: thread.id,
      sourceThreadTitle: sourceThreadDisplayTitle,
    }),
    [
      sourceThreadDisplayTitle,
      thread.environmentId,
      thread.id,
      thread.parentNotifications,
      thread.parentThreadId,
      thread.projectId,
      thread.sectionId,
    ],
  );
  const beginHandoff = useCallback(
    (baseDraft?: PromptDraftState) => {
      setHandoffSourceSelection((current) =>
        current?.threadId === thread.id
          ? current
          : {
              threadId: thread.id,
              execution: {
                providerId: thread.providerId,
                model: effectiveSelectedModel,
                reasoningLevel,
              },
              serviceTier,
              permissionMode,
              overriddenFallbackIdentity,
            },
      );
      const currentDraft = promptDraft.getCurrent();
      const seededDraft = buildThreadHandoffFollowUpDraft(
        handoffSeed,
        baseDraft ?? currentDraft,
      );
      if (seededDraft !== currentDraft) {
        promptDraft.setDraft(seededDraft);
      }
    },
    [
      effectiveSelectedModel,
      handoffSeed,
      overriddenFallbackIdentity,
      permissionMode,
      promptDraft,
      reasoningLevel,
      serviceTier,
      thread.id,
      thread.providerId,
    ],
  );
  const exitHandoff = useCallback(() => {
    if (handoffSourceSelection?.threadId !== thread.id) return;
    setProviderModelReasoning(handoffSourceSelection.execution);
    setServiceTier(handoffSourceSelection.serviceTier);
    setPermissionMode(handoffSourceSelection.permissionMode);
    setOverriddenFallbackIdentity(
      handoffSourceSelection.overriddenFallbackIdentity,
    );
    setHandoffSourceSelection(null);
    const restoredDraft = stripThreadHandoffPrefix(
      handoffSeed,
      promptDraft.getCurrent(),
    );
    if (restoredDraft !== null) {
      promptDraft.setDraft(restoredDraft);
    }
  }, [
    handoffSeed,
    handoffSourceSelection,
    promptDraft,
    setPermissionMode,
    setProviderModelReasoning,
    setServiceTier,
    thread.id,
  ]);
  const handleProviderChange = useCallback(
    (providerId: string) => {
      if (providerId === selectedProviderId) {
        return;
      }
      if (fallbackIdentity !== null) {
        setOverriddenFallbackIdentity(fallbackIdentity);
      }
      beginHandoff();
      setSelectedProviderId(providerId);
    },
    [fallbackIdentity, selectedProviderId, setSelectedProviderId, beginHandoff],
  );
  const handleHandoffSelect = useCallback(
    (selection: ModelReasoningPickerHandoffSelection) => {
      if (fallbackIdentity !== null) {
        setOverriddenFallbackIdentity(fallbackIdentity);
      }
      beginHandoff();
      setProviderModelReasoning(selection);
    },
    [beginHandoff, fallbackIdentity, setProviderModelReasoning],
  );
  const {
    getCurrent: getCurrentPromptDraft,
    setDraft: setPromptDraft,
    subscribe: subscribePromptDraft,
  } = promptDraft;
  useEffect(() => {
    if (isHandoffSelection) {
      return;
    }
    const restoredDraft = stripThreadHandoffPrefix(
      handoffSeed,
      getCurrentPromptDraft(),
    );
    if (restoredDraft !== null) {
      setPromptDraft(restoredDraft);
    }
  }, [getCurrentPromptDraft, handoffSeed, isHandoffSelection, setPromptDraft]);
  const hasSentMessageEdit = sentMessageEdit !== undefined;
  const [handoffExitSelection, setHandoffExitSelection] =
    useState<typeof handoffSourceSelection>(null);
  if (
    sentMessageEdit !== undefined &&
    handoffSourceSelection?.threadId === thread.id
  ) {
    setOverriddenFallbackIdentity(
      handoffSourceSelection.overriddenFallbackIdentity,
    );
    setHandoffExitSelection(handoffSourceSelection);
    setHandoffSourceSelection(null);
  }
  const restoreHandoffSourceSelection = useEffectEvent(
    (selection: NonNullable<typeof handoffSourceSelection>) => {
      setProviderModelReasoning(selection.execution);
      setServiceTier(selection.serviceTier);
      setPermissionMode(selection.permissionMode);
    },
  );
  useEffect(() => {
    if (handoffExitSelection !== null) {
      restoreHandoffSourceSelection(handoffExitSelection);
    }
  }, [handoffExitSelection]);
  const isCreatingHandoffThreadRef = useRef(false);
  useEffect(() => {
    if (!isHandoffSelection) {
      return;
    }
    const observed = { draft: getCurrentPromptDraft() };
    return subscribePromptDraft(() => {
      const priorDraft = observed.draft;
      const nextDraft = getCurrentPromptDraft();
      observed.draft = nextDraft;
      if (isCreatingHandoffThreadRef.current) {
        return;
      }
      const cancelledDraft = threadHandoffDraftAfterSourceRemoved(
        handoffSeed,
        priorDraft,
        nextDraft,
      );
      if (cancelledDraft === null) {
        return;
      }
      if (cancelledDraft !== nextDraft) {
        setPromptDraft(cancelledDraft);
      }
      exitHandoff();
    });
  }, [
    exitHandoff,
    getCurrentPromptDraft,
    handoffSeed,
    isHandoffSelection,
    setPromptDraft,
    subscribePromptDraft,
  ]);
  const handoffCommands = useMemo(
    () =>
      isHandoffSelection || hasSentMessageEdit
        ? []
        : [THREAD_HANDOFF_COMMAND_SUGGESTION],
    [hasSentMessageEdit, isHandoffSelection],
  );
  const startHandoffFromCommand = useCallback(
    (draft: PromptDraftState) => {
      if (isHandoffSelection) {
        return false;
      }
      const followUpDraft = stripLeadingThreadHandoffCommand(draft);
      if (followUpDraft === null) {
        return false;
      }
      beginHandoff(followUpDraft);
      return true;
    },
    [beginHandoff, isHandoffSelection],
  );
  const { typeaheadConfig, promptActions } = useComposerTypeahead({
    projectId: thread.projectId,
    mentionsProjectId: projectId,
    providerId: selectedProviderId,
    commandScope: isHandoffSelection ? "new-thread" : "thread",
    environmentId: thread.environmentId,
    currentThreadId: thread.id,
    selectedProviderComposerActions,
    threadProviderCommands:
      selectedProviderId === thread.providerId ? providerCommands : null,
    builtinCommands: handoffCommands,
    resolveMentionLink,
  });
  const {
    typeaheadConfig: inlineTypeaheadConfig,
    promptActions: inlinePromptActions,
  } = useComposerTypeahead({
    projectId: thread.projectId,
    mentionsProjectId: projectId,
    providerId: thread.providerId,
    environmentId: thread.environmentId,
    currentThreadId: thread.id,
    selectedProviderComposerActions: providers.find(
      (provider) => provider.id === thread.providerId,
    )?.composerActions,
    threadProviderCommands: providerCommands,
    resolveMentionLink,
  });
  const runtimeDisplayStatus = thread.runtime.displayStatus;
  const compactionOfferAt = contextWindowUsage?.compactionOfferAt;
  const compactionOfferDue = useTimeHasPassed(
    compactionOfferAt === undefined ? null : Date.parse(compactionOfferAt),
  );
  const [fullHistoryThreadId, setFullHistoryThreadId] = useState<string | null>(
    null,
  );
  const compactBeforeSendTokens =
    compactionOfferDue &&
    contextWindowUsage &&
    canCompactBeforeSend(runtimeDisplayStatus)
      ? contextWindowUsage.usedTokens
      : null;
  const compactFirst =
    compactBeforeSendTokens !== null && fullHistoryThreadId !== thread.id;
  const shouldSteerWhenReady =
    runtimeDisplayStatus === "provisioning" ||
    runtimeDisplayStatus === "starting";
  const isStopRequested =
    thread.status === "stopping" ||
    (stopThread.isPending && stopThread.variables === thread.id);
  const orderedPendingInteractions =
    orderPendingInteractions(pendingInteractions);
  const hasPendingInteraction = orderedPendingInteractions.length > 0;
  const shouldHideComposer =
    environmentGoneStatus !== null || thread.archivedAt !== null;
  const {
    processingQueuedMessage: displayedProcessingQueuedMessage,
    queuedMessageActionPending,
    isUpdateQueuedMessagePending,
    sendQueuedMessageById,
    handleSaveInlineQueuedMessage,
    handleChangeQueuedMessageSendTime,
    handleDeleteQueuedMessage,
    handleReorderQueuedMessage,
    handleSetQueuedMessageGroupBoundary,
  } = useQueuedMessageActions({
    threadId: thread.id,
    queuedMessages,
    sendProcessingPersistence: "until-left-queue",
    onSendSuccess: () => setInlineAttachmentError(null),
    onSaveSuccess: () => setInlineAttachmentError(null),
    inlineEditingQueuedMessage,
    abandonInlineQueuedMessageEdit,
    settleInlineQueuedMessageSave,
    activeComposerDraftInput: inlineComposerDraftInput,
  });
  const isQueueMutationPending =
    (sendMessage.isPending &&
      shouldQueueFollowUpMessage(runtimeDisplayStatus)) ||
    queuedMessageActionPending ||
    isFollowUpShortcutSending;
  const isFollowUpSubmitting =
    isDraftSubmitting ||
    sendMessage.isPending ||
    createThread.isPending ||
    isFollowUpShortcutSending;
  const handleStopThread = useCallback(() => {
    stopThread.mutate(thread.id);
  }, [stopThread, thread.id]);
  const { mutateAsync: cancelThreadPlanAsync } = cancelThreadPlan;
  const handleExitPlanMode = useCallback(async () => {
    await cancelThreadPlanAsync(thread.id);
  }, [cancelThreadPlanAsync, thread.id]);
  const submitMode = useMemo<FollowUpSubmitMode>(() => {
    if (isHandoffSelection && !isStopRequested) {
      if (effectiveSelectedModel.length > 0) {
        return { kind: "ready" };
      }
      return {
        kind: "blocked",
        reason: modelLoadFailed ? "unavailable" : "loading-execution-options",
      };
    }
    return buildFollowUpSubmitMode({
      hasPendingInteraction,
      isDefaultExecutionOptionsLoading,
      isStopRequested,
      onStop: handleStopThread,
      runtimeDisplayStatus,
    });
  }, [
    effectiveSelectedModel,
    handleStopThread,
    hasPendingInteraction,
    isDefaultExecutionOptionsLoading,
    isHandoffSelection,
    modelLoadFailed,
    isStopRequested,
    runtimeDisplayStatus,
  ]);
  const promptPlaceholder = getFollowUpPromptPlaceholder(
    isStopRequested ? "stopping" : runtimeDisplayStatus,
  );
  const compactPromptPlaceholder = getCompactFollowUpPromptPlaceholder(
    isStopRequested ? "stopping" : runtimeDisplayStatus,
  );
  const providerIds = useMemo(
    () => providerOptions.map((option) => option.value),
    [providerOptions],
  );
  const selectionState =
    useCommittedComposerState<ThreadComposerSelectionState>((version) => ({
      version,
      isSettled: modelCatalogIsSettled,
      selectedProviderId,
      selectedThreadModel: effectiveSelectedModel,
      reasoningLevel,
      serviceTier,
      supportsServiceTier,
      permissionMode,
      providerIds,
      isHandoffSelection,
      changeProvider: handleProviderChange,
      changeModel: handleModelChange,
      handoffSelect: handleHandoffSelect,
      changeReasoning: setReasoningLevel,
      changeServiceTier: setServiceTier,
      changePermissionMode: setPermissionMode,
    }));
  const composerSelection = useMemo(
    () =>
      readExecutionSelection({
        selectedProviderId,
        selectedThreadModel: effectiveSelectedModel,
        reasoningLevel,
        serviceTier,
        supportsServiceTier,
        permissionMode,
      }),
    [
      effectiveSelectedModel,
      permissionMode,
      reasoningLevel,
      selectedProviderId,
      serviceTier,
      supportsServiceTier,
    ],
  );
  const { getSelection, subscribeSelection } = useComposerHostSelection(
    promptDraft.storageKey,
    composerSelection,
  );
  const pendingSelectionRef = useRef<Promise<unknown>>(Promise.resolve());
  const applySelection = useCallback(
    (selection: ExperimentalComposerSelection) =>
      applyThreadComposerSelection(selectionState, selection),
    [selectionState],
  );
  const setSelection = useCallback(
    (selection: ExperimentalComposerSelection) => {
      const run = pendingSelectionRef.current.then(
        () => applySelection(selection),
        () => applySelection(selection),
      );
      pendingSelectionRef.current = run;
      return run;
    },
    [applySelection],
  );
  const threadComposerScope = useMemo<PluginComposerScope>(
    () => ({
      kind: "thread",
      threadId: thread.id,
      projectId: thread.projectId,
      environmentId: thread.environmentId,
    }),
    [thread.environmentId, thread.id, thread.projectId],
  );
  const normalPluginComposerHost = useMemo<PluginComposerHost>(
    () => ({
      scope: threadComposerScope,
      textEffectKey: promptDraft.storageKey,
      getCurrent: promptDraft.getCurrent,
      subscribeDraft: promptDraft.subscribe,
      getSelection,
      subscribeSelection,
      setDraft: promptDraft.setDraft,
      focus: focusBottomPluginComposer,
      sendsOnEnter: true,
      setSelection,
    }),
    [
      focusBottomPluginComposer,
      getSelection,
      promptDraft.getCurrent,
      promptDraft.setDraft,
      promptDraft.storageKey,
      promptDraft.subscribe,
      setSelection,
      subscribeSelection,
      threadComposerScope,
    ],
  );

  const restoreHistoryDraft = useCallback(
    (draft: PromptDraftState) =>
      createCoreComposerActions(normalPluginComposerHost).restoreDraft(draft),
    [normalPluginComposerHost],
  );

  const canSubmitModifierShortcut = useCallback(
    (hasInput: boolean) =>
      !shouldHideComposer &&
      canSubmitFollowUpShortcut({
        hasPromptDraftInput: hasInput,
        isFollowUpSubmitting,
        isQueueMutationPending,
        queuedMessageCount: queuedMessages.length,
        runtimeDisplayStatus,
        submitModeKind: submitMode.kind,
      }),
    [
      shouldHideComposer,
      isFollowUpSubmitting,
      isQueueMutationPending,
      queuedMessages.length,
      runtimeDisplayStatus,
      submitMode.kind,
    ],
  );
  const followUpExecutionSelection = useMemo<FollowUpExecutionSelection>(() => {
    if (!hasConcreteDefaultExecutionOptions) {
      return null;
    }
    return {
      model: effectiveSelectedModel,
      supportsServiceTier,
      serviceTier,
      reasoningLevel,
      permissionMode,
      executionInputSources,
    };
  }, [
    effectiveSelectedModel,
    executionInputSources,
    hasConcreteDefaultExecutionOptions,
    permissionMode,
    reasoningLevel,
    serviceTier,
    supportsServiceTier,
  ]);

  const createHandoffThread = useCallback(
    async (
      submittedDraft: PromptDraftState,
      sendAt?: number,
      pluginSubmission?: SendMessageRequest["pluginSubmission"],
    ) => {
      const baseRequest = buildThreadHandoffCreateRequest({
        execution: {
          providerId: selectedProviderId,
          model: effectiveSelectedModel,
          reasoningLevel,
          serviceTier,
          supportsServiceTier,
          permissionMode,
        },
        draft: submittedDraft,
        seed: handoffSeed,
        ...(sendAt === undefined ? {} : { sendAt }),
      });
      if (baseRequest === null) {
        return false;
      }
      const request = {
        ...baseRequest,
        ...(pluginSubmission === undefined ? {} : { pluginSubmission }),
      };
      await runWhileCreatingHandoffThread(
        isCreatingHandoffThreadRef,
        async () => {
          setBottomAttachmentError(null);
          const created = await sendPromptDraft(
            promptDraft,
            submittedDraft,
            () => createThread.mutateAsync(request),
          );
          openThread({
            navigate,
            projectId: created.projectId,
            threadId: created.id,
          });
        },
      );
      return true;
    },
    [
      createThread,
      effectiveSelectedModel,
      handoffSeed,
      navigate,
      permissionMode,
      promptDraft,
      reasoningLevel,
      selectedProviderId,
      serviceTier,
      setBottomAttachmentError,
      supportsServiceTier,
    ],
  );

  const submitFollowUpDraft = useCallback(
    async ({ sendAt, pluginSubmission }: ComposerSubmitExtras = {}) => {
      const submittedDraft = promptDraft.getCurrent();
      if (startHandoffFromCommand(submittedDraft)) {
        return;
      }
      const submittedInput = promptDraftToInput(submittedDraft);
      if (isHandoffSelection) {
        if (effectiveSelectedModel.length === 0) {
          throw new Error("The selected model is still loading.");
        }
        let created = false;
        try {
          created = await createHandoffThread(
            submittedDraft,
            sendAt,
            pluginSubmission,
          );
        } catch (submitError) {
          throw new Error(
            getMutationErrorMessage({
              error: submitError,
              fallbackMessage: "Failed to create thread",
              lifecycleOperation: "create_thread",
            }),
          );
        }
        if (!created) {
          throw new Error("Type a message before submitting it.");
        }
        return;
      }
      const isQueuingMessage =
        shouldQueueFollowUpMessage(runtimeDisplayStatus) &&
        sendAt === undefined &&
        pluginSubmission === undefined;
      if (submittedInput.length === 0) {
        throw new Error("Type a message before submitting it.");
      }
      if (!isQueuingMessage && isDefaultExecutionOptionsLoading) {
        throw new Error("This thread's model options are still loading.");
      }

      setBottomAttachmentError(null);

      const compactRequestFirst = compactFirst && sendAt === undefined;
      const sendAtFields = sendAt === undefined ? {} : { sendAt };
      const pluginSubmissionFields =
        pluginSubmission === undefined ? {} : { pluginSubmission };
      const failureMessage = isQueuingMessage
        ? "Failed to queue message"
        : "Failed to send message";
      const failureLifecycleOperation = isQueuingMessage
        ? "queue_message"
        : "send_message";
      try {
        await sendPromptDraft(promptDraft, submittedDraft, async () => {
          const request = buildAutoFollowUpRequest({
            compactFirst: compactRequestFirst,
            threadId: thread.id,
            input: submittedInput,
            execution: followUpExecutionSelection,
          });
          if (request) {
            await sendMessage.mutateAsync({
              ...request,
              ...sendAtFields,
              ...pluginSubmissionFields,
            });
            if (!isQueuingMessage) {
              setFullHistoryThreadId(null);
            }
          }
        });
      } catch (nextError) {
        throw reportMutationError({
          error: nextError,
          fallbackMessage: failureMessage,
          lifecycleOperation: failureLifecycleOperation,
        });
      }
    },
    [
      compactFirst,
      createHandoffThread,
      effectiveSelectedModel,
      followUpExecutionSelection,
      isDefaultExecutionOptionsLoading,
      isHandoffSelection,
      promptDraft,
      sendMessage,
      setBottomAttachmentError,
      startHandoffFromCommand,
      thread.id,
      runtimeDisplayStatus,
    ],
  );
  const handleSend = useCallback(
    (extras: ComposerSubmitExtras = {}) =>
      submitDraft(() => submitFollowUpDraft(extras)),
    [submitDraft, submitFollowUpDraft],
  );
  const handleModifierSubmit = useCallback(
    async ({ sendAt, pluginSubmission }: ComposerSubmitExtras = {}) => {
      const submittedDraft = promptDraft.getCurrent();
      const submittedInput = promptDraftToInput(submittedDraft);
      if (!canSubmitModifierShortcut(submittedInput.length > 0)) {
        throw new Error("There is nothing to send right now.");
      }
      if (startHandoffFromCommand(submittedDraft)) {
        return;
      }
      const shortcutRequest = buildFollowUpShortcutRequest({
        execution: followUpExecutionSelection,
        input: submittedInput,
        queuedMessages: queuedMessagesRef.current,
        threadId: thread.id,
      });
      if (!shortcutRequest) {
        throw new Error("There is nothing to send right now.");
      }

      if (shortcutRequest.kind === "draft") {
        const sendAtFields = sendAt === undefined ? {} : { sendAt };
        const pluginSubmissionFields =
          pluginSubmission === undefined ? {} : { pluginSubmission };
        await submitDraft(async () => {
          setBottomAttachmentError(null);
          await runWhileFollowUpShortcutSending(
            setIsFollowUpShortcutSending,
            async () => {
              try {
                await sendPromptDraft(promptDraft, submittedDraft, () =>
                  sendMessage.mutateAsync({
                    ...shortcutRequest.request,
                    ...sendAtFields,
                    ...pluginSubmissionFields,
                  }),
                );
              } catch (nextError) {
                throw reportMutationError({
                  error: nextError,
                  fallbackMessage: "Failed to send message",
                  lifecycleOperation: "send_message",
                });
              }
            },
          );
        });
        return;
      }

      if (sendAt !== undefined || pluginSubmission !== undefined) {
        throw new Error(
          "There is no new message to schedule or attach data to.",
        );
      }
      const queuedMessageId = shortcutRequest.request.queuedMessageId;
      if (queuedMessagesRef.current[0]?.id !== queuedMessageId) {
        throw new Error("The next queued message changed.");
      }

      await runWhileFollowUpShortcutSending(
        setIsFollowUpShortcutSending,
        async () => {
          await sendQueuedMessageById({
            guard: "current-head",
            messageId: queuedMessageId,
            mode: shortcutRequest.request.mode,
          });
        },
      );
    },
    [
      canSubmitModifierShortcut,
      followUpExecutionSelection,
      promptDraft,
      queuedMessagesRef,
      sendMessage,
      sendQueuedMessageById,
      setBottomAttachmentError,
      startHandoffFromCommand,
      submitDraft,
      thread.id,
    ],
  );

  const handleSendQueuedMessage = useCallback(
    (messageId: string) => {
      sendQueuedMessageById({
        guard: "exists",
        messageId,
        mode: shouldSteerWhenReady ? "steer" : "auto",
      }).catch(ignoreReportedSubmitError);
    },
    [sendQueuedMessageById, shouldSteerWhenReady],
  );

  const bottomFocusEndKey = `${composerFocusRequestKey}:${bottomPluginFocusNonce}`;

  const handleToggleBannerSegment = useCallback((key: string) => {
    setExpandedBannerSegment((previous) => (previous === key ? null : key));
  }, []);
  const isUnarchiveCurrentThreadPending =
    unarchiveThread.isPending && unarchiveThread.variables?.id === thread.id;
  const handleUnarchiveCurrentThread = useCallback(() => {
    unarchiveThread.mutate({ id: thread.id });
  }, [thread.id, unarchiveThread]);
  const isRestoreCurrentEnvironmentPending =
    restoreThreadEnvironment.isPending &&
    restoreThreadEnvironment.variables?.id === thread.id;
  const handleRestoreCurrentEnvironment = useCallback(() => {
    restoreThreadEnvironment.mutate({ id: thread.id });
  }, [restoreThreadEnvironment, thread.id]);
  const bottomAttachmentsConfig = useMemo(
    () => ({
      projectId,
      isAttaching: isAttachingBottomFiles,
      pendingUploads: bottomPendingUploads,
      error: bottomAttachmentError,
      onAttachFiles: handleAttachBottomFiles,
      onUpdate: promptDraft.updateAttachments,
    }),
    [
      bottomAttachmentError,
      handleAttachBottomFiles,
      isAttachingBottomFiles,
      bottomPendingUploads,
      projectId,
      promptDraft.updateAttachments,
    ],
  );
  const handleInlineComposerSubmit = useCallback(() => {
    void handleSaveInlineQueuedMessage();
  }, [handleSaveInlineQueuedMessage]);

  const bottomComposerConfig = useMemo<FollowUpComposerProps>(
    () => ({
      history: {
        entries: promptHistoryDrafts,
        onSelectEntry: restoreHistoryDraft,
        resetKey: thread.id,
      },
      isFollowUpSubmitting,
      draft: normalPluginComposerHost,
      onModifierSubmit: handleModifierSubmit,
      onSubmit: handleSend,
      ...(isHandoffSelection
        ? {
            submitLabel: "New thread",
            submitIcon: "MessageSquarePlus",
            submitTitle: "Create new thread (Enter)",
          }
        : {}),
      compactPromptPlaceholder,
      promptPlaceholder,
      canModifierSubmit: canSubmitModifierShortcut(hasPromptDraftInput),
      canModifierSubmitForDraft: canSubmitModifierShortcut,
      steerActiveThreadOnEnter,
      submitMode,
      threadRuntimeDisplayStatus: runtimeDisplayStatus,
    }),
    [
      canSubmitModifierShortcut,
      hasPromptDraftInput,
      compactPromptPlaceholder,
      handleModifierSubmit,
      handleSend,
      isFollowUpSubmitting,
      isHandoffSelection,
      normalPluginComposerHost,
      promptHistoryDrafts,
      promptPlaceholder,
      restoreHistoryDraft,
      runtimeDisplayStatus,
      steerActiveThreadOnEnter,
      submitMode,
      thread.id,
    ],
  );
  const sentMessageEditInput = useMemo(
    () => (sentMessageEdit ? promptDraftToInput(sentMessageEdit.draft) : []),
    [sentMessageEdit],
  );
  const canSubmitSentMessageEdit =
    sentMessageEdit !== undefined &&
    sentMessageEditInput.length > 0 &&
    submitMode.kind !== "blocked" &&
    !hasPendingInteraction &&
    !shouldHideComposer &&
    !isDefaultExecutionOptionsLoading &&
    !isAttachingSentMessageFiles &&
    !isFollowUpSubmitting &&
    !isQueueMutationPending &&
    !sentMessageEdit.isSubmitting;
  const sentMessageEditSubmitMode = useMemo<FollowUpSubmitMode>(
    () =>
      canSubmitSentMessageEdit || sentMessageEditInput.length === 0
        ? { kind: "ready" }
        : submitMode.kind === "blocked"
          ? submitMode
          : { kind: "blocked", reason: "unavailable" },
    [canSubmitSentMessageEdit, sentMessageEditInput.length, submitMode],
  );
  const handleSentMessageEditSubmit = useCallback(() => {
    if (!sentMessageEdit || !canSubmitSentMessageEdit) {
      return;
    }
    sentMessageEdit.onSubmit({
      execution: followUpExecutionSelection,
      input: sentMessageEditInput,
    });
  }, [
    canSubmitSentMessageEdit,
    followUpExecutionSelection,
    sentMessageEdit,
    sentMessageEditInput,
  ]);
  const isPickerModelPending =
    (isDefaultExecutionOptionsLoading &&
      defaultExecutionOptions === undefined &&
      !isFallbackModelActive &&
      !isHandoffSelection &&
      executionInputSources.model !== "explicit") ||
    (!modelCatalogIsSettled &&
      !modelOptions.some((option) => option.value === selectedModel));
  const bottomExecutionConfig = useMemo(
    () => ({
      providerRouting:
        thread.environmentId === null
          ? executionOptionsRouting
          : { environmentId: thread.environmentId },
      provider: {
        options: providerOptions,
        selectedId: selectedProviderId,
        onChange: handleProviderChange,
        hasMultiple: hasMultipleProviders,
      },
      model: {
        active:
          !isPickerModelPending && effectiveSelectedModel
            ? { model: effectiveSelectedModel }
            : null,
        selected: isPickerModelPending ? "" : selectedModel,
        options: modelOptions,
        moreOptions: moreModelOptions,
        isLoading: isPickerModelPending || isLoadingModels,
        loadFailed: modelLoadFailed,
        loadError: modelLoadError,
        onChange: handleModelChange,
      },
      serviceTier: {
        value: serviceTier,
        onChange: setServiceTier,
        supported: supportsServiceTier,
        supportByProvider: serviceTierSupportByProvider,
        options: serviceTierOptions,
      },
      reasoning: {
        value: reasoningLevel,
        options: reasoningOptions,
        isLoading: isLoadingReasoning,
        onChange: setReasoningLevel,
      },
      handoff: {
        sourceProviderId: thread.providerId,
        active: isHandoffSelection,
        onStart: () => beginHandoff(),
        onExit: exitHandoff,
        onSelect: handleHandoffSelect,
      },
      ...(isHandoffSelection || pickerSessionOptionSections.length === 0
        ? {}
        : {
            agentOptions: {
              sections: pickerSessionOptionSections,
              onChange: sessionOptionChoices.choose,
            },
          }),
    }),
    [
      pickerSessionOptionSections,
      sessionOptionChoices.choose,
      effectiveSelectedModel,
      executionOptionsRouting,
      hasMultipleProviders,
      handleHandoffSelect,
      beginHandoff,
      isHandoffSelection,
      exitHandoff,
      handleModelChange,
      handleProviderChange,
      isLoadingModels,
      isPickerModelPending,
      modelLoadFailed,
      modelLoadError,
      modelOptions,
      moreModelOptions,
      providerOptions,
      reasoningLevel,
      reasoningOptions,
      isLoadingReasoning,
      selectedModel,
      selectedProviderId,
      serviceTier,
      serviceTierSupportByProvider,
      setReasoningLevel,
      setServiceTier,
      supportsServiceTier,
      serviceTierOptions,
      thread.environmentId,
      thread.providerId,
    ],
  );
  const compactExecutionConfig = useMemo(() => {
    const {
      handoff: _handoff,
      provider: { onChange: _onProviderChange, ...lockedProvider },
      ...lockedExecution
    } = bottomExecutionConfig;
    return {
      ...lockedExecution,
      provider: { ...lockedProvider, selectedId: thread.providerId },
    };
  }, [bottomExecutionConfig, thread.providerId]);
  const inlineExecutionConfig = useMemo(() => {
    if (!inlineEditingQueuedMessage) return null;
    return {
      ...compactExecutionConfig,
      model: {
        ...compactExecutionConfig.model,
        isLoading: isLoadingModels,
        active: { model: inlineEditingQueuedMessage.model },
        selected: inlineEditingQueuedMessage.model,
        onChange: (model: string) =>
          updateInlineQueuedMessage((current) =>
            current
              ? {
                  ...current,
                  model,
                  reasoningLevel: resolveReasoningForModel(
                    model,
                    current.reasoningLevel,
                  ).reasoningLevel,
                }
              : current,
          ),
      },
      serviceTier: {
        ...compactExecutionConfig.serviceTier,
        value: inlineEditingQueuedMessage.serviceTier,
        onChange: (serviceTier: ServiceTier | undefined) =>
          updateInlineQueuedMessage((current) =>
            current
              ? { ...current, serviceTier: serviceTier ?? DEFAULT_SERVICE_TIER }
              : current,
          ),
      },
      reasoning: {
        ...compactExecutionConfig.reasoning,
        value: inlineEditingQueuedMessage.reasoningLevel,
        options: resolveReasoningForModel(
          inlineEditingQueuedMessage.model,
          inlineEditingQueuedMessage.reasoningLevel,
        ).reasoningOptions,
        isLoading: false,
        onChange: (reasoningLevel: ReasoningLevel) =>
          updateInlineQueuedMessage((current) =>
            current ? { ...current, reasoningLevel } : current,
          ),
      },
    };
  }, [
    compactExecutionConfig,
    inlineEditingQueuedMessage,
    isLoadingModels,
    resolveReasoningForModel,
    updateInlineQueuedMessage,
  ]);

  const bottomPermissionConfig = useMemo(
    () => ({
      value: hasConcreteDefaultExecutionOptions ? permissionMode : undefined,
      options: hasConcreteDefaultExecutionOptions ? permissionModeOptions : [],
      onChange: setPermissionMode,
      supported:
        hasConcreteDefaultExecutionOptions && supportsPermissionModeSelection,
    }),
    [
      hasConcreteDefaultExecutionOptions,
      permissionMode,
      permissionModeOptions,
      setPermissionMode,
      supportsPermissionModeSelection,
    ],
  );
  const inlinePermissionConfig = useMemo(
    () =>
      inlineEditingQueuedMessage
        ? {
            ...bottomPermissionConfig,
            value: inlineEditingQueuedMessage.permissionMode,
            onChange: isPermissionSnapshot
              ? ignorePermissionModeChange
              : (permissionMode: PermissionMode) =>
                  updateInlineQueuedMessage((current) =>
                    current ? { ...current, permissionMode } : current,
                  ),
          }
        : null,
    [
      bottomPermissionConfig,
      inlineEditingQueuedMessage,
      isPermissionSnapshot,
      updateInlineQueuedMessage,
    ],
  );

  const environmentSummary = useMemo(
    () =>
      thread.environmentId !== null ? (
        <ThreadEnvironmentSummary
          projectName={projectName}
          environmentLabel={environmentLabel}
          environmentCompactLabel={environmentCompactLabel}
          environmentHost={environmentHost}
          environmentIcon={environmentIcon}
          environmentProviderName={environmentProviderName}
          environmentMachineProvider={environmentMachineProvider}
          environmentCheckout={environmentCheckout}
          onCreateNewThreadInEnvironment={onCreateNewThreadInEnvironment}
        />
      ) : null,
    [
      environmentCheckout,
      environmentCompactLabel,
      environmentHost,
      environmentIcon,
      environmentLabel,
      environmentMachineProvider,
      environmentProviderName,
      onCreateNewThreadInEnvironment,
      projectName,
      thread.environmentId,
    ],
  );
  const compactEnvironmentSummary = useMemo(() => {
    if (!onOpenThreadInfo) return null;
    if (environmentCheckout) {
      return (
        <ThreadDetailsButton
          icon="GitBranch"
          label={environmentCheckout.label}
          onOpenDetails={onOpenThreadInfo}
        />
      );
    }
    if (environmentLabel) {
      return (
        <ThreadDetailsButton
          icon={environmentIcon ?? "Layers"}
          label={environmentCompactLabel ?? environmentLabel}
          onOpenDetails={onOpenThreadInfo}
        />
      );
    }
    return null;
  }, [
    environmentCheckout,
    environmentCompactLabel,
    environmentIcon,
    environmentLabel,
    onOpenThreadInfo,
  ]);
  const activePromptModeCard = useMemo(
    () => (
      <ThreadPromptModeCard
        activePromptMode={activePromptMode}
        onExitPlanMode={handleExitPlanMode}
      />
    ),
    [activePromptMode, handleExitPlanMode],
  );
  const inlineEditSessionId = inlineEditingQueuedMessage?.editSessionId ?? null;
  const inlineEditQueuedMessageId =
    inlineEditingQueuedMessage?.queuedMessageId ?? null;
  const queuedMessageSelection = useMemo(
    () =>
      inlineEditingQueuedMessage
        ? readExecutionSelection({
            selectedProviderId: thread.providerId,
            selectedThreadModel: inlineEditingQueuedMessage.model,
            reasoningLevel: inlineEditingQueuedMessage.reasoningLevel,
            serviceTier: inlineEditingQueuedMessage.serviceTier,
            supportsServiceTier,
            permissionMode: inlineEditingQueuedMessage.permissionMode,
          })
        : NO_INLINE_EDITOR_SELECTION,
    [inlineEditingQueuedMessage, supportsServiceTier, thread.providerId],
  );
  const queuedMessageComposerSelection = useComposerHostSelection(
    `queued-message:${thread.id}:${inlineEditQueuedMessageId}:${inlineEditSessionId}`,
    queuedMessageSelection,
  );
  const queuedMessagePluginComposerHost =
    useMemo<PluginComposerHost | null>(() => {
      if (inlineEditSessionId === null || inlineEditQueuedMessageId === null) {
        return null;
      }
      const session = {
        editSessionId: inlineEditSessionId,
        queuedMessageId: inlineEditQueuedMessageId,
      };
      return {
        scope: {
          kind: "queued-message",
          threadId: thread.id,
          queuedMessageId: inlineEditQueuedMessageId,
          projectId: thread.projectId,
          environmentId: thread.environmentId,
        },
        textEffectKey: `queued-message:${thread.id}:${inlineEditQueuedMessageId}:${inlineEditSessionId}`,
        getCurrent: () =>
          readInlineQueuedMessageDraft(
            inlineEditingQueuedMessageRef,
            session,
            ENDED_EDIT_SESSION_DRAFT,
          ),
        subscribeDraft: subscribeInlineQueuedDraft,
        getSelection: queuedMessageComposerSelection.getSelection,
        subscribeSelection: queuedMessageComposerSelection.subscribeSelection,
        setDraft: (draft) =>
          writeInlineQueuedMessageDraft(
            inlineEditingQueuedMessageRef,
            session,
            draft,
            commitInlineQueuedMessage,
          ),
        isAvailable: () =>
          isInlineQueuedMessageEditSessionActive(
            inlineEditingQueuedMessageRef,
            session,
          ),
        focus: focusInlinePluginComposer,
      };
    }, [
      commitInlineQueuedMessage,
      focusInlinePluginComposer,
      inlineEditQueuedMessageId,
      inlineEditSessionId,
      inlineEditingQueuedMessageRef,
      queuedMessageComposerSelection,
      subscribeInlineQueuedDraft,
      thread.environmentId,
      thread.id,
      thread.projectId,
    ]);
  const queuedMessageEditor = useMemo(() => {
    if (
      !inlineEditingQueuedMessage ||
      !inlineExecutionConfig ||
      !inlinePermissionConfig ||
      !queuedMessagePluginComposerHost
    ) {
      return null;
    }
    const { editSessionId, queuedMessageId } = inlineEditingQueuedMessage;
    const inlineEditor: QueuedMessageInlineEditor = {
      queuedMessageId,
      queuedMessageIndex: inlineEditingQueuedMessage.queuedMessageIndex,
      onCollapse: closeInlineQueuedMessageEditor,
      onDismiss: dismissInlineQueuedMessageEditor,
      content: buildInlineDraftComposer({
        attachments: {
          projectId,
          isAttaching: isAttachingInlineFiles,
          pendingUploads: inlinePendingUploads,
          error: inlineAttachmentError,
          onAttachFiles: handleAttachInlineFiles,
          onUpdate: updateActiveComposerAttachments,
        },
        canModifierSubmit:
          inlineComposerDraftInput.length > 0 && !isUpdateQueuedMessagePending,
        compactPromptPlaceholder,
        composerId: `${composerId}-queued-${queuedMessageId}`,
        draft: queuedMessagePluginComposerHost,
        editFocusNonce,
        execution: inlineExecutionConfig,
        executionReadOnly: false,
        focusSessionKey: editSessionId,
        historyResetKey: `${thread.id}:${editSessionId}`,
        isSubmitting: isUpdateQueuedMessagePending,
        onSelectHistoryEntry: (draft) =>
          createCoreComposerActions(
            queuedMessagePluginComposerHost,
          ).restoreDraft(draft),
        permission: inlinePermissionConfig,
        permissionReadOnly: isPermissionSnapshot,
        pluginComposerHost: queuedMessagePluginComposerHost,
        promptActions: inlinePromptActions,
        promptPlaceholder,
        submit: handleInlineComposerSubmit,
        submitMode: { kind: "ready" },
        textEffects: queuedComposerTextEffects,
        threadRuntimeDisplayStatus: runtimeDisplayStatus,
        typeahead: inlineTypeaheadConfig,
        collapseResetKey: `queued-message:${queuedMessageId}`,
      }),
    };
    return inlineEditor;
  }, [
    closeInlineQueuedMessageEditor,
    compactPromptPlaceholder,
    composerId,
    dismissInlineQueuedMessageEditor,
    editFocusNonce,
    handleAttachInlineFiles,
    handleInlineComposerSubmit,
    inlineAttachmentError,
    inlineComposerDraftInput.length,
    inlineEditingQueuedMessage,
    inlineExecutionConfig,
    inlinePermissionConfig,
    isAttachingInlineFiles,
    isPermissionSnapshot,
    inlinePendingUploads,
    isUpdateQueuedMessagePending,
    projectId,
    inlinePromptActions,
    promptPlaceholder,
    queuedComposerTextEffects,
    queuedMessagePluginComposerHost,
    updateActiveComposerAttachments,
    runtimeDisplayStatus,
    thread.id,
    inlineTypeaheadConfig,
  ]);
  usePublishPluginComposerHost(
    queuedMessageEditor
      ? queuedMessagePluginComposerHost
      : normalPluginComposerHost,
  );
  const sentMessageEditOperationId = sentMessageEdit?.operationId ?? null;
  const sentMessageSelection = useMemo(
    () =>
      readExecutionSelection({
        selectedProviderId: thread.providerId,
        selectedThreadModel: effectiveSelectedModel,
        reasoningLevel,
        serviceTier,
        supportsServiceTier,
        permissionMode,
      }),
    [
      effectiveSelectedModel,
      permissionMode,
      reasoningLevel,
      serviceTier,
      supportsServiceTier,
      thread.providerId,
    ],
  );
  const sentMessageComposerSelection = useComposerHostSelection(
    `sent-message:${thread.id}:${sentMessageEditOperationId}`,
    sentMessageSelection,
  );
  const sentMessagePluginComposerHost =
    useMemo<PluginComposerHost | null>(() => {
      if (sentMessageEditOperationId === null) {
        return null;
      }
      const operationId = sentMessageEditOperationId;
      return {
        scope: threadComposerScope,
        textEffectKey: `sent-message:${thread.id}:${operationId}`,
        getCurrent: () =>
          readSentMessageEditDraft(
            sentMessageEditRef,
            operationId,
            ENDED_EDIT_SESSION_DRAFT,
          ),
        subscribeDraft: subscribeSentMessageEditDraft,
        getSelection: sentMessageComposerSelection.getSelection,
        subscribeSelection: sentMessageComposerSelection.subscribeSelection,
        setDraft: (nextDraft) =>
          writeSentMessageEditDraft(sentMessageEditRef, operationId, nextDraft),
        isAvailable: () =>
          isSentMessageEditActive(sentMessageEditRef, operationId),
        focus: focusInlinePluginComposer,
      };
    }, [
      focusInlinePluginComposer,
      sentMessageComposerSelection,
      sentMessageEditOperationId,
      sentMessageEditRef,
      subscribeSentMessageEditDraft,
      thread.id,
      threadComposerScope,
    ]);
  const sentMessageEditorPortal = useMemo(() => {
    if (!sentMessageEdit?.hostElement || !sentMessagePluginComposerHost) {
      return null;
    }
    const { hostElement, operationId } = sentMessageEdit;
    return createPortal(
      <InlineMessageEditorFrame
        cancelLabel="Stop editing sent message"
        label="Editing message"
        onCancel={sentMessageEdit.onCancel}
        variant="cap"
      >
        {buildInlineDraftComposer({
          attachments: {
            projectId,
            isAttaching: isAttachingSentMessageFiles,
            pendingUploads: sentMessagePendingUploads,
            error: sentMessageAttachmentError,
            onAttachFiles: handleAttachSentMessageFiles,
            onUpdate: (update) => {
              sentMessageEdit.updateDraft((current) => ({
                ...current,
                attachments: update(current.attachments),
              }));
            },
          },
          canModifierSubmit: canSubmitSentMessageEdit,
          compactPromptPlaceholder: "Edit message",
          composerId: `${composerId}-sent-${operationId}`,
          draft: sentMessagePluginComposerHost,
          editFocusNonce,
          execution: compactExecutionConfig,
          executionReadOnly: true,
          focusSessionKey: operationId,
          historyResetKey: `${thread.id}:${operationId}`,
          isSubmitting: sentMessageEdit.isSubmitting,
          onEscape: sentMessageEdit.onCancel,
          onSelectHistoryEntry: (nextDraft) =>
            createCoreComposerActions(
              sentMessagePluginComposerHost,
            ).restoreDraft(nextDraft),
          permission: bottomPermissionConfig,
          permissionReadOnly: true,
          pluginComposerHost: sentMessagePluginComposerHost,
          promptActions: inlinePromptActions,
          promptPlaceholder: "Edit message",
          submit: handleSentMessageEditSubmit,
          submitMode: sentMessageEditSubmitMode,
          submitTitle: "Submit edit (Enter)",
          suppressPluginComposerCustomizations: true,
          textEffects: sentMessageComposerTextEffects,
          threadRuntimeDisplayStatus: runtimeDisplayStatus,
          typeahead: inlineTypeaheadConfig,
          collapseResetKey: `sent-message:${operationId}`,
        })}
      </InlineMessageEditorFrame>,
      hostElement,
    );
  }, [
    bottomPermissionConfig,
    canSubmitSentMessageEdit,
    compactExecutionConfig,
    composerId,
    editFocusNonce,
    handleAttachSentMessageFiles,
    handleSentMessageEditSubmit,
    isAttachingSentMessageFiles,
    sentMessagePendingUploads,
    projectId,
    inlinePromptActions,
    runtimeDisplayStatus,
    sentMessageAttachmentError,
    sentMessageComposerTextEffects,
    sentMessageEdit,
    sentMessageEditSubmitMode,
    sentMessagePluginComposerHost,
    thread.id,
    inlineTypeaheadConfig,
  ]);
  const contextBannerKey = `thread-prompt-context-banner:${thread.id}`;
  const childThreadsBannerKey = `thread-child-threads-banner:${thread.id}`;
  const visibleChildThreads = useMemo(
    () =>
      hidesActivity && childThreadsSection
        ? {
            ...childThreadsSection,
            items: childThreadsSection.items.filter(
              (item) => item.hasPendingInteraction,
            ),
          }
        : childThreadsSection,
    [hidesActivity, childThreadsSection],
  );
  const promptStack = useMemo(
    () => (
      <>
        {hidesActivity ? null : (
          <>
            <ThreadWorkflowStack
              workflows={activeWorkflows}
              isStackExpanded={isWorkflowStackExpanded}
              onToggleStack={() =>
                setWorkflowStackExpandedThreadId((current) =>
                  current === thread.id ? null : thread.id,
                )
              }
              expandedWorkflowIds={expandedWorkflowIds}
              onToggleWorkflow={toggleWorkflowExpanded}
            />
            <ThreadBackgroundCommandsCard
              commands={activeBackgroundCommands}
              isExpanded={isBackgroundCommandsExpanded}
              onToggle={() =>
                setIsBackgroundCommandsExpanded((value) => !value)
              }
              onStop={(row) =>
                stopBackgroundTask({
                  threadId: thread.id,
                  itemId: row.itemId,
                })
              }
            />
          </>
        )}
        {shouldHideComposer ? null : activePromptModeCard}
        <ThreadTodoCard
          pendingTodos={
            !hidesActivity &&
            thread.archivedAt === null &&
            environmentGoneStatus === null
              ? pendingTodos
              : null
          }
          isExpanded={isTodoExpanded}
          onToggle={() => setIsTodoExpanded((value) => !value)}
        />
        {environmentHostId &&
        thread.archivedAt === null &&
        environmentGoneStatus === null ? (
          <ThreadMachineStatus hostId={environmentHostId} />
        ) : null}
        <ThreadChildThreadsBanner
          key={childThreadsBannerKey}
          childThreads={
            thread.archivedAt === null && environmentGoneStatus === null
              ? visibleChildThreads
              : null
          }
          isExpanded={isChildThreadsExpanded}
          onExpandedChange={setIsChildThreadsExpanded}
        />
        <ThreadPromptContextBanner
          key={contextBannerKey}
          archivedSection={
            thread.archivedAt !== null
              ? {
                  archivedAt: thread.archivedAt,
                  onUnarchive: handleUnarchiveCurrentThread,
                  unarchivePending: isUnarchiveCurrentThreadPending,
                }
              : null
          }
          environmentGoneSection={
            environmentGoneStatus === null
              ? null
              : {
                  status: environmentGoneStatus,
                  ...(canRestoreEnvironment
                    ? {
                        onRestore: handleRestoreCurrentEnvironment,
                        restorePending: isRestoreCurrentEnvironmentPending,
                      }
                    : {}),
                }
          }
          input={{
            threadId: thread.id,
            projectId: thread.projectId,
            environment:
              contextEnvironmentId === null
                ? null
                : { id: contextEnvironmentId },
          }}
          expandedSegment={expandedBannerSegment}
          onToggleSegment={handleToggleBannerSegment}
        />
        {modelFallback ? (
          <ThreadModelFallbackCard
            key={`${thread.id}:${modelFallback.sourceSeq}`}
            fallback={modelFallback}
            threadId={thread.id}
          />
        ) : null}
        {shouldHideComposer ? null : queuedMessagesPending ? (
          <QueuedMessagesPendingCard queuedMessageCount={queuedMessageCount} />
        ) : (
          <LazyQueuedMessagesList
            attachedToComposer={true}
            queuedMessages={drawerQueuedMessages}
            resolveMentionLink={resolveMentionLink}
            inlineEditor={queuedMessageEditor ?? undefined}
            sendAction={shouldSteerWhenReady ? "steer-when-ready" : "send-now"}
            sendDisabled={
              submitMode.kind === "blocked" ||
              runtimeDisplayStatus === "waiting-for-host" ||
              isFollowUpSubmitting ||
              isQueueMutationPending
            }
            actionDisabled={isQueueMutationPending}
            processingMessageId={displayedProcessingQueuedMessage?.id ?? null}
            processingAction={displayedProcessingQueuedMessage?.action ?? null}
            onSend={handleSendQueuedMessage}
            onReorder={handleReorderQueuedMessage}
            onSetGroupBoundary={handleSetQueuedMessageGroupBoundary}
            onEdit={beginEditQueuedMessage}
            onChangeSendTime={handleChangeQueuedMessageSendTime}
            onDelete={handleDeleteQueuedMessage}
            expanded={queueExpanded}
            onExpandedChange={setQueueExpanded}
            threadStatus={thread.status}
          />
        )}
      </>
    ),
    [
      queueExpanded,
      setQueueExpanded,
      stopBackgroundTask,
      childThreadsBannerKey,
      contextBannerKey,
      isChildThreadsExpanded,
      environmentHostId,
      expandedBannerSegment,
      contextEnvironmentId,
      thread.projectId,
      thread.status,
      handleChangeQueuedMessageSendTime,
      handleDeleteQueuedMessage,
      beginEditQueuedMessage,
      handleReorderQueuedMessage,
      handleSendQueuedMessage,
      handleSetQueuedMessageGroupBoundary,
      handleToggleBannerSegment,
      handleUnarchiveCurrentThread,
      handleRestoreCurrentEnvironment,
      canRestoreEnvironment,
      environmentGoneStatus,
      isFollowUpSubmitting,
      isRestoreCurrentEnvironmentPending,
      isUnarchiveCurrentThreadPending,
      isQueueMutationPending,
      queuedMessageEditor,
      activePromptModeCard,
      isTodoExpanded,
      activeWorkflows,
      isWorkflowStackExpanded,
      expandedWorkflowIds,
      toggleWorkflowExpanded,
      activeBackgroundCommands,
      isBackgroundCommandsExpanded,
      modelFallback,
      hidesActivity,
      visibleChildThreads,
      pendingTodos,
      displayedProcessingQueuedMessage,
      queuedMessageCount,
      drawerQueuedMessages,
      queuedMessagesPending,
      resolveMentionLink,
      runtimeDisplayStatus,
      shouldSteerWhenReady,
      shouldHideComposer,
      submitMode.kind,
      thread.archivedAt,
      thread.id,
    ],
  );

  const pendingInteractionNode = useMemo(() => {
    if (!hasPendingInteraction || shouldHideComposer) {
      return null;
    }
    return (
      <ThreadPendingInteractionBanners
        interactions={orderedPendingInteractions}
        threadId={thread.id}
      />
    );
  }, [
    hasPendingInteraction,
    orderedPendingInteractions,
    shouldHideComposer,
    thread.id,
  ]);
  const pendingInteractionStack = useMemo(
    () => (
      <>
        <ThreadChildThreadsBanner
          key={childThreadsBannerKey}
          childThreads={childThreadsSection}
          isExpanded={isChildThreadsExpanded}
          onExpandedChange={setIsChildThreadsExpanded}
        />
        {activePromptMode ? activePromptModeCard : null}
      </>
    ),
    [
      activePromptMode,
      activePromptModeCard,
      childThreadsBannerKey,
      childThreadsSection,
      isChildThreadsExpanded,
    ],
  );

  const sessionOptionsControl =
    isHandoffSelection || placedSessionOptions.footer.length === 0 ? null : (
      <SessionOptionsMenu
        options={placedSessionOptions.footer}
        choices={sessionOptionChoices.choices}
        onChange={sessionOptionChoices.choose}
      />
    );

  const bottomContent = (
    <FollowUpPromptBox
      id={composerId}
      attachments={bottomAttachmentsConfig}
      leadingBanner={pendingInteractionNode ? null : failedTurnNotice}
      stack={pendingInteractionNode ? pendingInteractionStack : promptStack}
      pendingInteraction={pendingInteractionNode}
      activePromptMode={isHandoffSelection ? null : activePromptMode}
      composer={shouldHideComposer ? null : bottomComposerConfig}
      pluginComposerHost={normalPluginComposerHost}
      voiceDraft={promptDraft}
      pluginComposerScope={normalPluginComposerHost.scope}
      textEffects={promptTextEffects}
      collapseResetKey={thread.id}
      focusEndKey={bottomFocusEndKey}
      environmentSummary={environmentSummary}
      compactEnvironmentSummary={compactEnvironmentSummary}
      contextWindowUsage={contextWindowUsage ?? null}
      compactBeforeSend={
        compactBeforeSendTokens === null
          ? null
          : {
              compactFirst,
              tokens: compactBeforeSendTokens,
              onCompactFirstChange: (next) =>
                setFullHistoryThreadId(next ? null : thread.id),
            }
      }
      execution={{
        ...bottomExecutionConfig,
        threadId: isHandoffSelection ? undefined : thread.id,
      }}
      permission={bottomPermissionConfig}
      permissionReadOnly={isPermissionSnapshot}
      sessionOptionsControl={sessionOptionsControl}
      typeahead={typeaheadConfig}
      promptActions={promptActions}
      isPrimaryComposer={isPrimaryComposer}
    />
  );

  return (
    <>
      {sentMessageEditorPortal}
      {bottomContent}
    </>
  );
}
