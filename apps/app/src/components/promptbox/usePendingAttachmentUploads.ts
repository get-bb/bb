import { useCallback, useState, useSyncExternalStore } from "react";
import { useLatestRef } from "@bb/shared-ui/hooks/use-latest-ref";
import { useUploadPromptAttachment } from "@/hooks/mutations/project-mutations";
import { nanoid } from "nanoid";
import type { ExperimentalComposerPendingUpload } from "@get-bb/plugin-sdk";
import type { PromptDraftAttachment } from "@bb/client-core";
import type { PromptDraftController } from "@/hooks/usePromptDraftStorage";

export type PendingAttachmentUpload = ExperimentalComposerPendingUpload;

export type AttachmentDraft = Pick<
  PromptDraftController,
  "storageKey" | "addAttachment"
>;

const EMPTY_UPLOADS: readonly PendingAttachmentUpload[] = [];
const pendingUploadsByDraft = new Map<
  string,
  readonly PendingAttachmentUpload[]
>();
const pendingUploadListeners = new Map<string, Set<() => void>>();

export function createPendingAttachmentUploads(
  files: readonly File[],
): PendingAttachmentUpload[] {
  return files.map((file) => ({ id: nanoid(), file }));
}

function readPendingAttachmentUploads(
  storageKey: string | null,
): readonly PendingAttachmentUpload[] {
  if (storageKey === null) return EMPTY_UPLOADS;
  return pendingUploadsByDraft.get(storageKey) ?? EMPTY_UPLOADS;
}

function writePendingAttachmentUploads(
  storageKey: string,
  uploads: readonly PendingAttachmentUpload[],
): void {
  if (uploads.length === 0) pendingUploadsByDraft.delete(storageKey);
  else pendingUploadsByDraft.set(storageKey, uploads);
  for (const listener of pendingUploadListeners.get(storageKey) ?? []) {
    listener();
  }
}

function addUploadedAttachment(
  draft: AttachmentDraft,
  upload: PendingAttachmentUpload,
  attachment: PromptDraftAttachment,
): void {
  const pending = readPendingAttachmentUploads(draft.storageKey);
  const index = pending.findIndex((item) => item.id === upload.id);
  const before = pending[index]?.followingPaths;
  if (index > 0) {
    const next = pending.map((item, i) => {
      if (i >= index) return item;
      const followingPaths = [...(item.followingPaths ?? []), attachment.path];
      return { ...item, followingPaths };
    });
    writePendingAttachmentUploads(draft.storageKey, next);
  }
  if (before) draft.addAttachment(attachment, before);
  else draft.addAttachment(attachment);
}

function finishPendingAttachmentUploads(
  storageKey: string,
  uploads: readonly PendingAttachmentUpload[],
): void {
  const pending = readPendingAttachmentUploads(storageKey);
  const finishedIds = new Set(uploads.map((upload) => upload.id));
  const remaining = pending.filter((upload) => !finishedIds.has(upload.id));
  if (remaining.length !== pending.length) {
    writePendingAttachmentUploads(storageKey, remaining);
  }
}

function subscribePendingAttachmentUploads(
  storageKey: string | null,
  listener: () => void,
): () => void {
  if (storageKey === null) return () => {};
  let listeners = pendingUploadListeners.get(storageKey);
  if (!listeners) {
    listeners = new Set();
    pendingUploadListeners.set(storageKey, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) pendingUploadListeners.delete(storageKey);
  };
}

function createUploadBatch(
  draft: AttachmentDraft,
  projectId: string,
  files: readonly File[],
  mutateAsync: ReturnType<typeof useUploadPromptAttachment>["mutateAsync"],
  isCurrent: () => boolean,
) {
  const uploads = createPendingAttachmentUploads(files);
  writePendingAttachmentUploads(draft.storageKey, [
    ...readPendingAttachmentUploads(draft.storageKey),
    ...uploads,
  ]);
  return {
    uploads,
    isCurrent,
    async upload(item: PendingAttachmentUpload) {
      try {
        const attachment = await mutateAsync({
          projectId,
          file: item.file,
        });
        addUploadedAttachment(draft, item, attachment);
        return isCurrent() ? attachment : null;
      } finally {
        finishPendingAttachmentUploads(draft.storageKey, [item]);
      }
    },
    finish: () => finishPendingAttachmentUploads(draft.storageKey, uploads),
  };
}

export function usePendingAttachmentUploads(
  draft: AttachmentDraft | null,
  projectId: string,
) {
  const storageKey = draft?.storageKey ?? null;
  const currentKey = useLatestRef(storageKey);
  const { mutateAsync } = useUploadPromptAttachment();
  const pendingUploads = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        subscribePendingAttachmentUploads(storageKey, listener),
      [storageKey],
    ),
    () => readPendingAttachmentUploads(storageKey),
    () => EMPTY_UPLOADS,
  );

  const [failure, setFailure] = useState<{
    storageKey: string | null;
    message: string;
  } | null>(null);
  const setAttachmentError = useCallback(
    (message: string | null) =>
      setFailure(message === null ? null : { storageKey, message }),
    [storageKey],
  );
  const getPendingCount = useCallback(
    () => readPendingAttachmentUploads(storageKey).length,
    [storageKey],
  );

  const startBatch = useCallback(
    (files: readonly File[]) => {
      if (!draft || !projectId || files.length === 0) return null;
      setFailure(null);
      return createUploadBatch(
        draft,
        projectId,
        files,
        mutateAsync,
        () => currentKey.current === draft.storageKey,
      );
    },
    [currentKey, draft, mutateAsync, projectId],
  );

  return {
    pendingUploads,
    getPendingCount,
    startBatch,
    attachmentError:
      failure?.storageKey === storageKey ? failure.message : null,
    setAttachmentError,
  };
}
