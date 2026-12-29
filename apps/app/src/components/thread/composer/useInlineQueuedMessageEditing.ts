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
  expectedUpdatedAt: number;
  model: ThreadQueuedMessage["model"];
  ownerThreadId: string;
  permissionMode: ThreadQueuedMessage["permissionMode"];
  queuedMessageId: string;
  queuedMessageIndex: number;
  restoreUnsaved: RestoreUnsavedEdit;
  reasoningLevel: ThreadQueuedMessage["reasoningLevel"];
  serviceTier: ThreadQueuedMessage["serviceTier"];
}

export type UnsavedEditReason =
  | "changed-after-save"
  | "left-queue"
  | "not-saved";

type RestoreUnsavedEdit = (
  draft: PromptDraftState,
  reason: UnsavedEditReason,
) => void;

interface PendingInlineQueuedMessageSave {
  editSessionId: number;
  endedEdit: InlineQueuedMessageEditState | null;
}

interface UseInlineQueuedMessageEditingArgs {
  ownerThreadId: string;
  queuedMessages: readonly ThreadQueuedMessage[];
  onBeginEdit?: () => void;
  onUnsavedEditLost: RestoreUnsavedEdit;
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
    savedEdit: InlineQueuedMessageEditState,
    save: Promise<unknown>,
  ) => Promise<void>;
  beginEditQueuedMessage: (request: QueuedMessageEditRequest) => void;
  queuedMessageDraftSession: InlineComposerDraftSession | null;
}

function restoreIfChanged(
  edit: InlineQueuedMessageEditState,
  baseline: PromptDraftState,
  reason: UnsavedEditReason,
): void {
  if (
    !isPromptDraftEmpty(edit.draft) &&
    !arePromptDraftStatesEqual(edit.draft, baseline)
  ) {
    edit.restoreUnsaved(edit.draft, reason);
  }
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
  const endInlineQueuedMessageEdit = useCallback(
    (reason: UnsavedEditReason) => {
      const edit = inlineEditingQueuedMessageRef.current;
      if (edit === null) return;
      commitInlineQueuedMessage(null);
      if (pendingSaveRef.current?.editSessionId === edit.editSessionId) {
        pendingSaveRef.current.endedEdit = edit;
        return;
      }
      restoreIfChanged(edit, edit.initialDraft, reason);
    },
    [commitInlineQueuedMessage],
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
    async (savedEdit: InlineQueuedMessageEditState, save: Promise<unknown>) => {
      const pendingSave: PendingInlineQueuedMessageSave = {
        editSessionId: savedEdit.editSessionId,
        endedEdit: null,
      };
      pendingSaveRef.current = pendingSave;
      const openEdit = () =>
        inlineEditingQueuedMessageRef.current?.editSessionId ===
        savedEdit.editSessionId
          ? inlineEditingQueuedMessageRef.current
          : null;
      const finish = () => {
        if (pendingSaveRef.current === pendingSave) {
          pendingSaveRef.current = null;
        }
      };
      try {
        await save;
      } catch (error) {
        finish();
        const isMissing = error instanceof BbHttpError && error.status === 404;
        const missingOpenEdit = isMissing ? openEdit() : null;
        if (missingOpenEdit !== null) commitInlineQueuedMessage(null);
        const edit = pendingSave.endedEdit ?? missingOpenEdit;
        if (edit !== null && !(isMissing && isThreadDeletedError(error))) {
          restoreIfChanged(
            edit,
            edit.initialDraft,
            isMissing ? "left-queue" : "not-saved",
          );
        }
        throw error;
      }
      finish();
      const stillOpen = openEdit();
      if (stillOpen !== null) commitInlineQueuedMessage(null);
      const edit = pendingSave.endedEdit ?? stillOpen;
      if (edit !== null) {
        restoreIfChanged(edit, savedEdit.draft, "changed-after-save");
      }
    },
    [commitInlineQueuedMessage],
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
  useEffect(() => {
    window.addEventListener("pagehide", closeInlineQueuedMessageEditor);
    return () => {
      window.removeEventListener("pagehide", closeInlineQueuedMessageEditor);
      closeInlineQueuedMessageEditor();
    };
  }, [closeInlineQueuedMessageEditor]);
  useEffect(() => {
    const current = inlineEditingQueuedMessageRef.current;
    if (
      current !== null &&
      !isLiveInlineQueuedMessageEdit(current, ownerThreadId, queuedMessages)
    ) {
      endInlineQueuedMessageEdit(
        current.ownerThreadId === ownerThreadId ? "left-queue" : "not-saved",
      );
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
        expectedUpdatedAt: queuedMessage.updatedAt,
        model: queuedMessage.model,
        ownerThreadId,
        permissionMode: queuedMessage.permissionMode,
        queuedMessageId,
        queuedMessageIndex,
        restoreUnsaved: onUnsavedEditLostRef.current,
        reasoningLevel: queuedMessage.reasoningLevel,
        serviceTier: queuedMessage.serviceTier,
      });
      onBeginEdit?.();
    },
    [
      commitInlineQueuedMessage,
      endInlineQueuedMessageEdit,
      onBeginEdit,
      onUnsavedEditLostRef,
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
