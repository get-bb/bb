import {
  AuthOrchestrationOperateScope,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type ScopedThreadRef,
  type ThreadId,
} from "@bb-box/agents-shared/types";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "~/model/state/atomCommand";
import type { ThreadState } from "@bb-box/agents-protocol";
import { create } from "zustand";
import {
  useEffect,
  useRef,
  useState,
  type RefObject,
  type SetStateAction,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  getUploadedAttachments,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import {
  buildPendingUserInputAnswers,
  carryDisplacedCustomAnswerIntoPrompt,
  derivePendingUserInputProgress,
  projectPendingUserInputAnswer,
  pendingUserInputRequestKey,
  pruneResolvedUserInputDrafts,
  setPendingUserInputCustomAnswer,
  threadContextsReferencedByAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "../../pendingUserInput";
import {
  clearQuestionAttachmentDraft,
  questionAttachmentDraftId,
  questionAttachmentDraftPrefix,
  useQuestionAttachmentPreparation,
} from "../../questionAttachments";
import {
  pendingRequestsOf,
  NO_PENDING_REQUESTS,
  type PendingUserInput,
} from "../../threadRequests";
import { readEnvironmentScope } from "../../state/session";
import { requestAnswers } from "../../state/threadCommands";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { ChatComposerHandle } from "./ChatComposer";

const EMPTY_PENDING_USER_INPUT_ANSWERS: Record<
  string,
  PendingUserInputDraftAnswer
> = {};
const usePendingUserInputAnswers = create<
  Record<string, Record<string, PendingUserInputDraftAnswer>>
>(() => ({}));
const usePendingUserInputQuestionIndex = create<Record<string, number>>(
  () => ({}),
);

/** Writes the custom answer for a question of the pending user input the making render saw. */
function makePendingCustomAnswerSetter(input: {
  readonly activePendingUserInput: PendingUserInput | null;
  readonly activePendingRequestKey: string;
  readonly writePrompt: (prompt: string) => void;
  readonly setPendingUserInputAnswersByRequestId: (
    update: SetStateAction<
      Record<string, Record<string, PendingUserInputDraftAnswer>>
    >,
  ) => void;
}) {
  return (questionId: string, value: string) => {
    const { activePendingUserInput, activePendingRequestKey } = input;
    if (!activePendingUserInput) {
      return;
    }
    const question = activePendingUserInput.questions.find(
      (entry) => entry.id === questionId,
    );
    if (!question || question.allowCustomAnswer === false) {
      return;
    }
    input.writePrompt(value);
    input.setPendingUserInputAnswersByRequestId((existing) => ({
      ...existing,
      [activePendingRequestKey]: {
        ...existing[activePendingRequestKey],
        [questionId]: setPendingUserInputCustomAnswer(
          existing[activePendingRequestKey]?.[questionId],
          value,
        ),
      },
    }));
    // The editor owns this selection. Resetting it before the answer renders
    // can re-enter Lexical with offsets from the previous skill token.
  };
}

/**
 * Pending approvals and user-input questions for the active thread: what is
 * waiting, the user's in-progress answers, and the commands that respond.
 */
export function usePendingThreadRequests(input: {
  readonly activeThreadId: ThreadId | null;
  readonly activeThread: { readonly id: ThreadId } | undefined;
  /** The open thread's own state and its id, while the page follows it (threadViews.ts). */
  readonly serverChat: {
    readonly threadId: ThreadId;
    readonly state: ThreadState;
  } | null;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly setComposerDraftPrompt: (
    target: ScopedThreadRef | DraftId,
    prompt: string,
  ) => void;
  readonly promptRef: { current: string };
  readonly composerRef: RefObject<ChatComposerHandle | null>;
  readonly setThreadError: (threadId: ThreadId, error: string | null) => void;
}) {
  const {
    activeThreadId,
    activeThread,
    serverChat,
    composerDraftTarget,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError,
  } = input;
  const respondToThreadApproval = useOrchestrationCommand(
    requestAnswers.answer,
    {
      reportFailure: false,
    },
  );
  const respondToThreadUserInput = useOrchestrationCommand(
    requestAnswers.answer,
    {
      reportFailure: false,
    },
  );
  const dismissThreadUserInput = useAtomCommand(requestAnswers.dismiss, {
    reportFailure: false,
  });
  const userInputResponsesInFlight = useRef(new Set<string>());
  const [respondingRequestIds, setRespondingRequestIds] = useState<
    RuntimeRequestId[]
  >([]);
  const [respondingUserInputRequestIds, setRespondingUserInputRequestIds] =
    useState<RuntimeRequestId[]>([]);
  const setPendingUserInputAnswersByRequestId =
    usePendingUserInputAnswers.setState;
  const setPendingUserInputQuestionIndexByRequestId =
    usePendingUserInputQuestionIndex.setState;
  const projectedThreadId = serverChat?.threadId;
  // The same requests give back the same lists (and nothing pending, shared empties), so the
  // composer and approval panel do not draw again with every streamed event.
  const pendingRequests =
    serverChat !== null && serverChat.threadId === activeThreadId
      ? pendingRequestsOf(serverChat.state)
      : NO_PENDING_REQUESTS;
  const pendingApprovals = pendingRequests.approvals;
  const pendingUserInputs = pendingRequests.userInputs;
  const activePendingUserInput = pendingUserInputs[0] ?? null;
  const activePendingRequestKey = pendingUserInputRequestKey(
    activeThreadId,
    activePendingUserInput?.requestId,
  );
  const activePendingAnswerDrafts = usePendingUserInputAnswers(
    (state) =>
      state[activePendingRequestKey] ?? EMPTY_PENDING_USER_INPUT_ANSWERS,
  );
  const activePendingQuestionIndex = usePendingUserInputQuestionIndex(
    (state) => state[activePendingRequestKey] ?? 0,
  );
  const pendingQuestionDraftKeys = activeThreadId
    ? pendingUserInputs.flatMap((request) =>
        request.questions.map((question) =>
          questionAttachmentDraftId(
            activeThreadId,
            request.requestId,
            question.id,
          ),
        ),
      )
    : [];
  const questionComposerDrafts = useComposerDraftStore(
    useShallow((state) =>
      Object.fromEntries(
        pendingQuestionDraftKeys.map((key) => [
          key,
          state.draftsByThreadKey[key],
        ]),
      ),
    ),
  );
  const questionUploadsBlocked = useAttachmentUploadStore(
    useShallow((state) =>
      Object.fromEntries(
        pendingQuestionDraftKeys.map((key) => {
          const draft = questionComposerDrafts[key];
          const attachments = draft ? [...draft.images, ...draft.files] : [];
          return [
            key,
            attachments.some((attachment) => {
              const upload = state.uploadsByImageId[attachment.id];
              return upload?.status !== "ready";
            }),
          ];
        }),
      ),
    ),
  );
  const questionPreparations = useQuestionAttachmentPreparation(
    useShallow((state) =>
      Object.fromEntries(
        pendingQuestionDraftKeys.map((key) => [key, state.counts[key] ?? 0]),
      ),
    ),
  );
  useEffect(() => {
    // A thread shell can arrive before its requests; missing detail is not resolution.
    if (!activeThread || projectedThreadId !== activeThread.id) return;
    const questionThread = activeThread;
    const currentRequests = pendingUserInputs;
    const pendingRequestIds = currentRequests.map(
      (request) => request.requestId,
    );
    usePendingUserInputAnswers.setState(
      (existing) =>
        pruneResolvedUserInputDrafts(
          existing,
          questionThread.id,
          pendingRequestIds,
        ),
      true,
    );
    usePendingUserInputQuestionIndex.setState(
      (existing) =>
        pruneResolvedUserInputDrafts(
          existing,
          questionThread.id,
          pendingRequestIds,
        ),
      true,
    );
    const prefix = questionAttachmentDraftPrefix(questionThread.id);
    const retained = new Set(
      currentRequests.flatMap((request) =>
        request.questions.map((question) =>
          questionAttachmentDraftId(
            questionThread.id,
            request.requestId,
            question.id,
          ),
        ),
      ),
    );
    const keys = new Set([
      ...Object.keys(useComposerDraftStore.getState().draftsByThreadKey),
      ...Object.keys(useQuestionAttachmentPreparation.getState().counts),
    ]);
    for (const key of keys) {
      if (key.startsWith(prefix) && !retained.has(DraftId.make(key)))
        clearQuestionAttachmentDraft(DraftId.make(key));
    }
  }, [activeThread, projectedThreadId, pendingUserInputs]);
  const activePendingDraftAnswers =
    !activePendingUserInput || !activeThreadId
      ? EMPTY_PENDING_USER_INPUT_ANSWERS
      : Object.fromEntries(
          activePendingUserInput.questions.map((question) => {
            const key = questionAttachmentDraftId(
              activeThreadId,
              activePendingUserInput.requestId,
              question.id,
            );
            const draft = questionComposerDrafts[key];
            const attachments = draft ? [...draft.images, ...draft.files] : [];
            return [
              question.id,
              {
                ...activePendingAnswerDrafts[question.id],
                attachmentCount: attachments.length,
                attachmentsBlocked:
                  attachments.length > 0 ||
                  (questionPreparations[key] ?? 0) > 0 ||
                  questionUploadsBlocked[key] === true,
              },
            ];
          }),
        );
  const activePendingProgress = activePendingUserInput
    ? derivePendingUserInputProgress(
        activePendingUserInput.questions,
        activePendingDraftAnswers,
        activePendingQuestionIndex,
      )
    : null;
  const activePendingResolvedAnswers = activePendingUserInput
    ? buildPendingUserInputAnswers(
        activePendingUserInput.questions,
        activePendingDraftAnswers,
      )
    : null;
  const activePendingIsResponding = activePendingUserInput
    ? respondingUserInputRequestIds.includes(activePendingUserInput.requestId)
    : false;
  const activePendingApproval = pendingApprovals[0] ?? null;

  const onRespondToApproval = async (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => {
    if (!activeThreadId || !readEnvironmentScope(AuthOrchestrationOperateScope))
      return;
    if (!pendingApprovals.some((approval) => approval.requestId === requestId))
      return;

    setRespondingRequestIds((existing) =>
      existing.includes(requestId) ? existing : [...existing, requestId],
    );
    const result = await respondToThreadApproval({
      threadId: activeThreadId,
      requestId,
      decision,
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThreadId,
        error instanceof Error
          ? error.message
          : "Failed to submit approval decision.",
      );
    }
    setRespondingRequestIds((existing) =>
      existing.filter((id) => id !== requestId),
    );
    return result;
  };
  const onRespondToApprovalStable = useStableCallback(onRespondToApproval);

  const onRespondToUserInput = async (
    requestId: RuntimeRequestId,
    answers: Record<string, unknown>,
  ) => {
    if (!activeThreadId || !readEnvironmentScope(AuthOrchestrationOperateScope))
      return;
    const pendingInput = pendingUserInputs.find(
      (input) => input.requestId === requestId,
    );
    if (!pendingInput) return;
    const responseKey = JSON.stringify([activeThreadId, requestId]);
    if (userInputResponsesInFlight.current.has(responseKey)) return;
    const providerAnswers = { ...answers };
    for (const question of pendingInput.questions) {
      const target = questionAttachmentDraftId(
        activeThreadId,
        requestId,
        question.id,
      );
      if ((useQuestionAttachmentPreparation.getState().counts[target] ?? 0) > 0)
        return;
      const draft = useComposerDraftStore.getState().getComposerDraft(target);
      providerAnswers[question.id] = projectPendingUserInputAnswer(
        answers[question.id],
        draft?.threadContexts ?? [],
      );
      // An answer's attachments are not sent (no request takes them), but one still uploading
      // holds the answer back, as it always has.
      const attachments = draft ? [...draft.images, ...draft.files] : [];
      if (attachments.length === 0) continue;
      if (!getUploadedAttachments({ images: attachments })) {
        setThreadError(
          activeThreadId,
          "Wait for attachments to finish uploading, or remove failed uploads.",
        );
        return;
      }
    }
    userInputResponsesInFlight.current.add(responseKey);

    setRespondingUserInputRequestIds((existing) =>
      existing.includes(requestId) ? existing : [...existing, requestId],
    );
    const result = await respondToThreadUserInput({
      threadId: activeThreadId,
      requestId,
      answers: providerAnswers,
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThreadId,
        error instanceof Error ? error.message : "Failed to submit user input.",
      );
    }
    userInputResponsesInFlight.current.delete(responseKey);
    setRespondingUserInputRequestIds((existing) =>
      existing.filter((id) => id !== requestId),
    );
    return result;
  };

  // Closes an async question without messaging the agent. The server records
  // the dismissal so every client releases the composer.
  const onDismissUserInput = async (requestId: RuntimeRequestId) => {
    if (!activeThreadId) return;

    setRespondingUserInputRequestIds((existing) =>
      existing.includes(requestId) ? existing : [...existing, requestId],
    );
    const result = await dismissThreadUserInput({
      threadId: activeThreadId,
      requestId,
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThreadId,
        error instanceof Error
          ? error.message
          : "Failed to dismiss the question.",
      );
    }
    setRespondingUserInputRequestIds((existing) =>
      existing.filter((id) => id !== requestId),
    );
    return result;
  };
  const onDismissUserInputStable = useStableCallback(onDismissUserInput);

  const setActivePendingUserInputQuestionIndex = (
    nextQuestionIndex: number,
  ) => {
    if (!activePendingUserInput) {
      return;
    }
    setPendingUserInputQuestionIndexByRequestId((existing) => ({
      ...existing,
      [activePendingRequestKey]: nextQuestionIndex,
    }));
  };

  const onSelectActivePendingUserInputOption = (
    questionId: string,
    optionValue: string,
  ) => {
    if (!activePendingUserInput) {
      return;
    }
    // The option replaces the custom answer. Anything typed there is the
    // user's text, so it goes back to the thread draft instead of vanishing.
    const displacedAnswer = activePendingAnswerDrafts[questionId]?.customAnswer;
    const currentPrompt =
      useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)
        ?.prompt ?? "";
    const nextPrompt = carryDisplacedCustomAnswerIntoPrompt(
      currentPrompt,
      displacedAnswer,
    );
    if (nextPrompt !== currentPrompt) {
      setComposerDraftPrompt(composerDraftTarget, nextPrompt);
      if (activeThreadId) {
        const store = useComposerDraftStore.getState();
        const questionTarget = questionAttachmentDraftId(
          activeThreadId,
          activePendingUserInput.requestId,
          questionId,
        );
        store.addThreadContexts(
          composerDraftTarget,
          threadContextsReferencedByAnswer(
            displacedAnswer ?? "",
            store.getComposerDraft(questionTarget)?.threadContexts ?? [],
          ),
          { appendReference: false },
        );
      }
    }
    setPendingUserInputAnswersByRequestId((existing) => {
      const question =
        (activePendingProgress?.activeQuestion?.id === questionId
          ? activePendingProgress.activeQuestion
          : undefined) ??
        activePendingUserInput.questions.find(
          (entry) => entry.id === questionId,
        );
      if (!question) {
        return existing;
      }

      return {
        ...existing,
        [activePendingRequestKey]: {
          ...existing[activePendingRequestKey],
          [questionId]: togglePendingUserInputOptionSelection(
            question,
            existing[activePendingRequestKey]?.[questionId],
            optionValue,
          ),
        },
      };
    });
    promptRef.current = "";
    composerRef.current?.resetCursorState({ cursor: 0 });
  };
  const onSelectActivePendingUserInputOptionStable = useStableCallback(
    onSelectActivePendingUserInputOption,
  );

  const writePrompt = useStableCallback((prompt: string) => {
    promptRef.current = prompt;
  });
  const onChangeActivePendingUserInputCustomAnswer =
    makePendingCustomAnswerSetter({
      activePendingUserInput,
      activePendingRequestKey,
      writePrompt,
      setPendingUserInputAnswersByRequestId,
    });

  const onAdvanceActivePendingUserInput = () => {
    if (!activePendingUserInput || !activePendingProgress) {
      return;
    }
    if (activePendingProgress.isLastQuestion) {
      if (activePendingResolvedAnswers) {
        void onRespondToUserInput(
          activePendingUserInput.requestId,
          activePendingResolvedAnswers,
        );
      }
      return;
    }
    setActivePendingUserInputQuestionIndex(
      activePendingProgress.questionIndex + 1,
    );
  };
  const onAdvanceActivePendingUserInputStable = useStableCallback(
    onAdvanceActivePendingUserInput,
  );

  const onPreviousActivePendingUserInputQuestion = () => {
    if (!activePendingProgress) {
      return;
    }
    setActivePendingUserInputQuestionIndex(
      Math.max(activePendingProgress.questionIndex - 1, 0),
    );
  };
  const onPreviousActivePendingUserInputQuestionStable = useStableCallback(
    onPreviousActivePendingUserInputQuestion,
  );

  return {
    pendingApprovals,
    pendingUserInputs,
    activePendingApproval,
    activePendingUserInput,
    activePendingDraftAnswers,
    activePendingQuestionIndex,
    activePendingProgress,
    activePendingResolvedAnswers,
    activePendingIsResponding,
    respondingRequestIds,
    onRespondToApproval: onRespondToApprovalStable,
    onDismissUserInput: onDismissUserInputStable,
    onSelectActivePendingUserInputOption:
      onSelectActivePendingUserInputOptionStable,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onAdvanceActivePendingUserInputStable,
    onPreviousActivePendingUserInputQuestion:
      onPreviousActivePendingUserInputQuestionStable,
  };
}
