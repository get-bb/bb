import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ThreadQueuedMessage } from "@bb/domain";
import type { QueuedMessageEditRequest } from "@/components/promptbox/banner/LazyQueuedMessagesList";
import type { PromptDraftState } from "@bb/client-core";
import {
  arePromptDraftStatesEqual,
  isPromptDraftEmpty,
  queuedInputToDraft,
} from "@bb/client-core";
import { BbHttpError } from "@/lib/sdk";
import { useLatestRef } from "@bb/shared-ui/hooks/use-latest-ref";
import type { InlineComposerDraftSession } from "./useActiveComposerDraft";
import { useQueuedMessageEditHold } from "./useQueuedMessageEditHold";

export interface InlineQueuedMessageEditState {
  draft: PromptDraftState;
  initialDraft: PromptDraftState;
  editSessionId: number;
  model: ThreadQueuedMessage["model"];
  originalMessage: ThreadQueuedMessage;
  ownerThreadId: string;
  permissionMode: ThreadQueuedMessage["permissionMode"];
  queuedMessageId: string;
  queuedMessageIndex: number;
  reasoningLevel: ThreadQueuedMessage["reasoningLevel"];
  serviceTier: ThreadQueuedMessage["serviceTier"];
}

export type UnsavedEditReason =
  | "changed-after-save"
  | "left-queue"
  | "not-saved";

interface PendingInlineQueuedMessageSave {
  endedEdit: InlineQueuedMessageEditState | null;
}

interface UseInlineQueuedMessageEditingArgs {
  ownerThreadId: string;
  queuedMessages: readonly ThreadQueuedMessage[];
  onBeginEdit?: () => void;
  onUnsavedEditLost: (
    draft: PromptDraftState,
    reason: UnsavedEditReason,
  ) => void;
}

interface UseInlineQueuedMessageEditingResult {
  inlineEditingQueuedMessage: InlineQueuedMessageEditState | null;
  inlineEditingQueuedMessageRef: React.RefObject<InlineQueuedMessageEditState | null>;
  commitInlineQueuedMessage: (
    next: InlineQueuedMessageEditState | null,
  ) => void;
  updateInlineQueuedMessage: (
    updater: (
      current: InlineQueuedMessageEditState | null,
    ) => InlineQueuedMessageEditState | null,
  ) => void;
  dismissInlineQueuedMessageEditor: () => void;
  closeInlineQueuedMessageEditor: () => void;
  abandonInlineQueuedMessageEdit: () => void;
  settleInlineQueuedMessageSave: (
    savedDraft: PromptDraftState,
    save: Promise<unknown>,
  ) => Promise<void>;
  beginEditQueuedMessage: (request: QueuedMessageEditRequest) => void;
  queuedMessageDraftSession: InlineComposerDraftSession | null;
}

function isThreadDeletedError(error: BbHttpError): boolean {
  return error.code === "thread_not_found";
}

function isLiveInlineQueuedMessageEdit(
  edit: InlineQueuedMessageEditState,
  ownerThreadId: string,
  queuedMessages: readonly ThreadQueuedMessage[],
): boolean {
  return (
    edit.ownerThreadId === ownerThreadId &&
    queuedMessages.some((message) => message.id === edit.queuedMessageId)
  );
}

export function useInlineQueuedMessageEditing({
  ownerThreadId,
  queuedMessages,
  onBeginEdit,
  onUnsavedEditLost,
}: UseInlineQueuedMessageEditingArgs): UseInlineQueuedMessageEditingResult {
  const onUnsavedEditLostRef = useLatestRef(onUnsavedEditLost);
  const [inlineEditingQueuedMessageState, setInlineEditingQueuedMessage] =
    useState<InlineQueuedMessageEditState | null>(null);
  const inlineEditingQueuedMessageRef =
    useRef<InlineQueuedMessageEditState | null>(null);
  const inlineEditSessionIdRef = useRef(0);
  const pendingSaveRef = useRef<PendingInlineQueuedMessageSave | null>(null);

  const queuedMessagesById = useMemo(() => {
    const next = new Map<string, ThreadQueuedMessage>();
    for (const message of queuedMessages) {
      next.set(message.id, message);
    }
    return next;
  }, [queuedMessages]);
  const queuedMessagesByIdRef =
    useRef<ReadonlyMap<string, ThreadQueuedMessage>>(queuedMessagesById);
  useLayoutEffect(() => {
    queuedMessagesByIdRef.current = queuedMessagesById;
  });

  const commitInlineQueuedMessage = useCallback(
    (next: InlineQueuedMessageEditState | null) => {
      inlineEditingQueuedMessageRef.current = next;
      setInlineEditingQueuedMessage(next);
    },
    [],
  );
  const updateInlineQueuedMessage = useCallback(
    (
      updater: (
        current: InlineQueuedMessageEditState | null,
      ) => InlineQueuedMessageEditState | null,
    ) => {
      setInlineEditingQueuedMessage((current) => {
        const next = updater(current);
        inlineEditingQueuedMessageRef.current = next;
        return next;
      });
    },
    [],
  );
  const dismissInlineQueuedMessageEditor = useCallback(() => {
    commitInlineQueuedMessage(null);
  }, [commitInlineQueuedMessage]);
  const recoverChangedDraft = useCallback(
    (
      draft: PromptDraftState,
      baseline: PromptDraftState,
      reason: UnsavedEditReason,
    ) => {
      if (
        !isPromptDraftEmpty(draft) &&
        !arePromptDraftStatesEqual(draft, baseline)
      ) {
        onUnsavedEditLostRef.current(draft, reason);
      }
    },
    [onUnsavedEditLostRef],
  );
  const endInlineQueuedMessageEdit = useCallback(
    (reason: UnsavedEditReason) => {
      const edit = inlineEditingQueuedMessageRef.current;
      if (edit === null) return;
      commitInlineQueuedMessage(null);
      if (pendingSaveRef.current !== null) {
        pendingSaveRef.current.endedEdit = edit;
        return;
      }
      recoverChangedDraft(edit.draft, edit.initialDraft, reason);
    },
    [commitInlineQueuedMessage, recoverChangedDraft],
  );
  const closeInlineQueuedMessageEditor = useCallback(
    () => endInlineQueuedMessageEdit("not-saved"),
    [endInlineQueuedMessageEdit],
  );
  const abandonInlineQueuedMessageEdit = useCallback(
    () => endInlineQueuedMessageEdit("left-queue"),
    [endInlineQueuedMessageEdit],
  );
  const endRejectedInlineQueuedMessageEdit = useCallback(
    (error: BbHttpError) => {
      if (isThreadDeletedError(error)) {
        dismissInlineQueuedMessageEditor();
      } else {
        abandonInlineQueuedMessageEdit();
      }
    },
    [abandonInlineQueuedMessageEdit, dismissInlineQueuedMessageEditor],
  );
  const settleInlineQueuedMessageSave = useCallback(
    async (savedDraft: PromptDraftState, save: Promise<unknown>) => {
      const pendingSave: PendingInlineQueuedMessageSave = { endedEdit: null };
      pendingSaveRef.current = pendingSave;
      await save.then(
        () => {
          pendingSaveRef.current = null;
          const edit =
            pendingSave.endedEdit ?? inlineEditingQueuedMessageRef.current;
          commitInlineQueuedMessage(null);
          if (edit !== null) {
            recoverChangedDraft(edit.draft, savedDraft, "changed-after-save");
          }
        },
        (error: unknown) => {
          pendingSaveRef.current = null;
          const isMissing =
            error instanceof BbHttpError && error.status === 404;
          const edit =
            pendingSave.endedEdit ??
            (isMissing ? inlineEditingQueuedMessageRef.current : null);
          if (edit !== null) {
            commitInlineQueuedMessage(null);
            if (!(isMissing && isThreadDeletedError(error))) {
              recoverChangedDraft(
                edit.draft,
                edit.initialDraft,
                isMissing ? "left-queue" : "not-saved",
              );
            }
          }
          throw error;
        },
      );
    },
    [commitInlineQueuedMessage, recoverChangedDraft],
  );

  const inlineEditingQueuedMessage = useMemo(
    () =>
      inlineEditingQueuedMessageState !== null &&
      isLiveInlineQueuedMessageEdit(
        inlineEditingQueuedMessageState,
        ownerThreadId,
        queuedMessages,
      )
        ? inlineEditingQueuedMessageState
        : null,
    [inlineEditingQueuedMessageState, ownerThreadId, queuedMessages],
  );
  if (
    inlineEditingQueuedMessageState !== null &&
    inlineEditingQueuedMessage === null
  ) {
    setInlineEditingQueuedMessage(null);
  }
  useEffect(
    () => closeInlineQueuedMessageEditor,
    [closeInlineQueuedMessageEditor],
  );
  useEffect(() => {
    const current = inlineEditingQueuedMessageRef.current;
    if (
      current !== null &&
      !isLiveInlineQueuedMessageEdit(current, ownerThreadId, queuedMessages)
    ) {
      endInlineQueuedMessageEdit("left-queue");
    }
  }, [endInlineQueuedMessageEdit, ownerThreadId, queuedMessages]);
  useQueuedMessageEditHold({
    queuedMessageId: inlineEditingQueuedMessage?.queuedMessageId ?? null,
    threadId: inlineEditingQueuedMessage?.ownerThreadId ?? null,
    onRejected: endRejectedInlineQueuedMessageEdit,
  });

  const beginEditQueuedMessage = useCallback(
    ({ queuedMessageId, queuedMessageIndex }: QueuedMessageEditRequest) => {
      const queuedMessage = queuedMessagesByIdRef.current.get(queuedMessageId);
      if (!queuedMessage) {
        return;
      }
      endInlineQueuedMessageEdit("not-saved");
      const initialDraft = queuedInputToDraft(queuedMessage.content);
      commitInlineQueuedMessage({
        draft: initialDraft,
        initialDraft,
        editSessionId: (inlineEditSessionIdRef.current += 1),
        model: queuedMessage.model,
        originalMessage: queuedMessage,
        ownerThreadId,
        permissionMode: queuedMessage.permissionMode,
        queuedMessageId,
        queuedMessageIndex,
        reasoningLevel: queuedMessage.reasoningLevel,
        serviceTier: queuedMessage.serviceTier,
      });
      onBeginEdit?.();
    },
    [
      commitInlineQueuedMessage,
      endInlineQueuedMessageEdit,
      onBeginEdit,
      ownerThreadId,
    ],
  );

  const editSessionId = inlineEditingQueuedMessage?.editSessionId ?? null;
  const queuedMessageDraftSession =
    useMemo<InlineComposerDraftSession | null>(() => {
      if (editSessionId === null) {
        return null;
      }
      return {
        editSessionId,
        setDraft: (update) => {
          const current = inlineEditingQueuedMessageRef.current;
          if (current === null) return;
          commitInlineQueuedMessage({
            ...current,
            draft: update(current.draft),
          });
        },
      };
    }, [commitInlineQueuedMessage, editSessionId]);

  return {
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
  };
}
