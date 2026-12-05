import {
  AuthOrchestrationOperateScope,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  type ChatAttachment,
} from "@bb-box/agents-shared/types";
import { parseScopedThreadKey } from "~/model/environment";
import {
  runAttachmentUploadCycle,
  verifyPersistedAttachmentUpload,
  type PersistedAttachmentVerification,
} from "~/model/state/attachments";
import { create } from "zustand";

import {
  DraftId,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadTarget,
} from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { connectionStateAtom } from "../state/connection";
import { resolveAssetUrl } from "../assets/resolveAssetUrl";
import { isPageMissing, pageLink } from "../state/pages";
import { deleteUpload, placeUpload } from "../state/uploads";
import { CallError } from "@bb-box/agents-client/page";
import { toastManager } from "../toasts";
import { readEnvironmentScope, readPreparedConnection } from "../state/session";
import type {
  AttachmentUploadState,
  ReadyAttachmentUpload,
} from "./attachmentUploadState";

const MAX_CONCURRENT_UPLOADS = 3;
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
/**
 * The backend takes four of a person's uploads at once, from all their tabs, and answers a fifth
 * 429. Such a post waits and goes again to the same place: when another upload of this page
 * settles, or after a while (one in another tab ends unseen here), the wait growing to 8 s.
 */
const BUSY_STATUS = 429;
const BUSY_AGAIN_MS = [1_000, 2_000, 4_000, 8_000];
const busyWaiters = new Set<() => void>();
function wakeBusyUploads(): void {
  const waiting = [...busyWaiters];
  busyWaiters.clear();
  for (const wake of waiting) wake();
}
/** A post the backend refused, in its words where it gave some. */
export class UploadRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface AttachmentUploadStore {
  readonly uploadsByImageId: Readonly<Record<string, AttachmentUploadState>>;
}

export const useAttachmentUploadStore = create<AttachmentUploadStore>(() => ({
  uploadsByImageId: {},
}));

interface UploadJob {
  readonly image: ComposerImageAttachment | ComposerFileAttachment;
  /**
   * The draft that owned this file when the job started. Completion resolves
   * the current owner because the file can move while the upload is pending.
   */
  readonly draftTarget?: ComposerThreadTarget;
  readonly previous?: ReadyAttachmentUpload;
  /**
   * The draft owns this id; the queue never deletes it on cancel or retry.
   * Deleting it goes through `releasePersistedAttachmentUpload` only.
   */
  readonly persistedAttachmentId?: string;
  readonly settled: Promise<void>;
  resolveSettled: () => void;
  attachmentId: string | null;
  cancelled: boolean;
  abort: (() => void) | null;
  stopWatchingConnection: () => void;
}

const jobsByImageId = new Map<string, UploadJob>();
const queue: UploadJob[] = [];
let activeUploads = 0;

function setUploadState(imageId: string, upload: AttachmentUploadState): void {
  useAttachmentUploadStore.setState((state) => ({
    uploadsByImageId: { ...state.uploadsByImageId, [imageId]: upload },
  }));
}

function clearUploadState(imageId: string): void {
  useAttachmentUploadStore.setState((state) => {
    if (!(imageId in state.uploadsByImageId)) {
      return state;
    }
    const uploadsByImageId = { ...state.uploadsByImageId };
    delete uploadsByImageId[imageId];
    return { uploadsByImageId };
  });
}

export function readAttachmentUpload(
  imageId: string,
): AttachmentUploadState | undefined {
  return useAttachmentUploadStore.getState().uploadsByImageId[imageId];
}

function resolveCurrentFileDraftTarget(
  job: UploadJob,
): ComposerThreadTarget | undefined {
  if (job.draftTarget === undefined || job.image.type !== "file") {
    return undefined;
  }
  const store = useComposerDraftStore.getState();
  for (const [key, draft] of Object.entries(store.draftsByThreadKey)) {
    if (!draft.files.some((file) => file.id === job.image.id)) {
      continue;
    }
    const draftSession = store.draftThreadsByThreadKey[key];
    if (draftSession !== undefined) {
      return DraftId.make(key);
    }
    if (typeof job.draftTarget === "string" && job.draftTarget === key) {
      return DraftId.make(key);
    }
    const threadRef = parseScopedThreadKey(key);
    if (threadRef != null) {
      return threadRef;
    }
  }
  return undefined;
}

/**
 * The mounted composer effect performs the same write for live UI updates, but
 * a background completion (user navigated away, upload finished, reload) must
 * not depend on a mounted composer to survive.
 */
function stampDraftFileUpload(job: UploadJob, attachmentId: string): void {
  const draftTarget = resolveCurrentFileDraftTarget(job);
  if (draftTarget === undefined) {
    return;
  }
  useComposerDraftStore
    .getState()
    .setFileUpload(draftTarget, job.image.id, attachmentId);
}

/** A file the backend refused stays in its draft until taken off, but is not kept with it. */
function markDraftFileRefused(job: UploadJob): void {
  const draftTarget = resolveCurrentFileDraftTarget(job);
  if (draftTarget === undefined) {
    return;
  }
  useComposerDraftStore.getState().markFileRefused(draftTarget, job.image.id);
}

function deletePendingUpload(attachmentId: string): void {
  if (!readEnvironmentScope(AuthOrchestrationOperateScope)) return;
  deleteUpload(attachmentId);
}

/** Post an upload's bytes to its place; a 429 is held and posted again, a refusal said in words. */
export function uploadBytes(input: {
  readonly url: string;
  readonly file: File;
  readonly mimeType: string;
  readonly onProgress: (progress: number) => void;
}): { readonly done: Promise<void>; readonly abort: () => void } {
  let xhr: XMLHttpRequest | null = null;
  let aborted = false;
  let stopWaiting: (() => void) | null = null;
  const post = (
    attempt: number,
    resolve: () => void,
    reject: (error: Error) => void,
  ) => {
    const request = new XMLHttpRequest();
    xhr = request;
    request.open("POST", input.url, true);
    request.timeout = UPLOAD_TIMEOUT_MS;
    request.setRequestHeader("Content-Type", input.mimeType);
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) {
        input.onProgress(event.loaded / event.total);
      }
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        resolve();
        return;
      }
      if (request.status === BUSY_STATUS) {
        // Held, not refused: posted again once one of the others is done.
        input.onProgress(0);
        const again = () => {
          clearTimeout(timer);
          busyWaiters.delete(again);
          stopWaiting = null;
          if (!aborted) post(attempt + 1, resolve, reject);
        };
        const timer = setTimeout(
          again,
          BUSY_AGAIN_MS[Math.min(attempt, BUSY_AGAIN_MS.length - 1)],
        );
        busyWaiters.add(again);
        stopWaiting = () => {
          clearTimeout(timer);
          busyWaiters.delete(again);
        };
        return;
      }
      // A refusal below 500 is the backend's, said in its words.
      const words =
        typeof request.responseText === "string"
          ? request.responseText.trim()
          : "";
      reject(
        new UploadRefused(
          request.status,
          request.status < 500 && words.length > 0 && words.length <= 300
            ? words
            : `Upload rejected (${request.status})`,
        ),
      );
    });
    request.addEventListener("error", () => reject(new Error("Upload failed")));
    request.addEventListener("timeout", () =>
      reject(new Error("Upload timed out")),
    );
    request.addEventListener("abort", () =>
      reject(new Error("Upload cancelled")),
    );
    request.send(input.file);
  };
  let cancel: (error: Error) => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    cancel = reject;
    post(0, resolve, reject);
  });

  return {
    done,
    abort: () => {
      aborted = true;
      if (stopWaiting !== null) {
        stopWaiting();
        stopWaiting = null;
        cancel(new Error("Upload cancelled"));
        return;
      }
      xhr?.abort();
    },
  };
}

async function runUpload(job: UploadJob): Promise<void> {
  if (!readEnvironmentScope(AuthOrchestrationOperateScope)) {
    setUploadState(job.image.id, {
      status: "failed",
      reason: "This connection cannot upload attachments.",
      ...(job.previous ? { previous: job.previous } : {}),
    });
    return;
  }
  if (job.persistedAttachmentId) {
    const verification = await verifyPersistedAttachmentUpload({
      registry: appAtomRegistry,
      linkOf: (resource) => pageLink({ resource }),
      isMissing: isPageMissing,
      attachmentId: job.persistedAttachmentId,
    });
    if (job.cancelled) {
      return;
    }
    if (verification.status === "verified") {
      setUploadState(job.image.id, {
        status: "ready",
        attachmentId: job.persistedAttachmentId,
      });
      stampDraftFileUpload(job, job.persistedAttachmentId);
      return;
    }
    if (
      verification.status === "missing" &&
      !job.image.file &&
      job.image.type === "file"
    ) {
      const draftTarget = resolveCurrentFileDraftTarget(job);
      if (
        draftTarget !== undefined &&
        useComposerDraftStore
          .getState()
          .markFileUploadMissing(
            draftTarget,
            job.image.id,
            job.persistedAttachmentId,
          )
      ) {
        clearUploadState(job.image.id);
        return;
      }
    }
    if (verification.status === "failed" || !job.image.file) {
      // No `attachmentId` here: a failed state's id marks a pending upload
      // this queue minted, which retry and release then delete. The persisted
      // id is the only server copy of a hydrated file, so a transient
      // verification failure must leave it in place for the next retry.
      setUploadState(job.image.id, {
        status: "failed",
        reason:
          verification.status === "missing"
            ? "Uploaded file expired. Remove it and attach it again."
            : "Uploaded file could not be verified. Retry when the server reconnects.",
        ...(job.previous ? { previous: job.previous } : {}),
      });
      return;
    }
  }

  const mimeType =
    job.image.type === "file"
      ? job.image.mimeType.toLowerCase()
      : PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find(
          (supportedMimeType) =>
            supportedMimeType === job.image.mimeType.toLowerCase(),
        );
  if (!mimeType) {
    setUploadState(job.image.id, {
      status: "failed",
      reason: "Unsupported image type",
      ...(job.previous ? { previous: job.previous } : {}),
    });
    return;
  }
  const file = job.image.file;
  if (!file) {
    setUploadState(job.image.id, {
      status: "failed",
      reason: "Original file is no longer available",
      ...(job.previous ? { previous: job.previous } : {}),
    });
    return;
  }

  let lastStep = -1;
  if (!readEnvironmentScope(AuthOrchestrationOperateScope)) {
    setUploadState(job.image.id, {
      status: "failed",
      reason: "This connection cannot upload attachments.",
      ...(job.previous ? { previous: job.previous } : {}),
    });
    return;
  }
  const result = await runAttachmentUploadCycle({
    place: () =>
      placeUpload({
        ...(job.image.type === "file" ? { type: "file" as const } : {}),
        name: job.image.name,
        mimeType,
        sizeBytes: file.size,
      }),
    remove: deleteUpload,
    resolveUploadUrl: (relativeUrl) => {
      if (
        job.cancelled ||
        !readEnvironmentScope(AuthOrchestrationOperateScope)
      ) {
        return null;
      }
      const connection = readPreparedConnection();
      return connection
        ? resolveAssetUrl(connection.httpBaseUrl, relativeUrl)
        : null;
    },
    transport: (url) =>
      uploadBytes({
        url,
        file,
        mimeType,
        onProgress: (progress) => {
          const step = Math.floor(progress * 20);
          if (step === lastStep || job.cancelled) {
            return;
          }
          lastStep = step;
          setUploadState(job.image.id, {
            status: "uploading",
            progress,
            ...(job.previous ? { previous: job.previous } : {}),
          });
        },
      }),
    onMinted: (attachmentId) => {
      if (
        job.cancelled &&
        readEnvironmentScope(AuthOrchestrationOperateScope)
      ) {
        return "cancel";
      }
      job.attachmentId = attachmentId;
      return "continue";
    },
    onTransferStart: (abort) => {
      job.abort = abort;
    },
  });
  job.abort = null;
  if (result.status === "cancelled" || job.cancelled) {
    return;
  }
  if (result.status === "uploaded") {
    setUploadState(job.image.id, {
      status: "ready",
      attachmentId: result.attachmentId,
    });
    stampDraftFileUpload(job, result.attachmentId);
    if (job.previous) {
      deletePendingUpload(job.previous.attachmentId);
    }
    return;
  }
  // Refused a place (larger than the server takes, or too many files waiting), or the post
  // refused (too many waiting by then): the backend's words, said at once.
  const refused = result.step === "mint" && result.error instanceof CallError;
  const postRefused =
    result.step === "transfer" &&
    result.error instanceof UploadRefused &&
    result.error.status < 500;
  if (refused || postRefused) {
    markDraftFileRefused(job);
    toastManager.add({
      type: "error",
      title: `Could not attach ${job.image.name}`,
      description: (result.error as Error).message,
    });
  }
  setUploadState(job.image.id, {
    status: "failed",
    reason:
      result.step === "mint"
        ? refused
          ? (result.error as CallError).message
          : "Upload could not start"
        : result.step === "resolve-url"
          ? readEnvironmentScope(AuthOrchestrationOperateScope)
            ? "Not connected"
            : "This connection cannot upload attachments."
          : result.error instanceof Error
            ? result.error.message
            : "Upload failed",
    ...(result.attachmentId ? { attachmentId: result.attachmentId } : {}),
    ...(job.previous ? { previous: job.previous } : {}),
  });
}

function pumpUploads(): void {
  for (let index = 0; index < queue.length;) {
    const job = queue[index]!;
    if (activeUploads >= MAX_CONCURRENT_UPLOADS) {
      index += 1;
      continue;
    }

    queue.splice(index, 1);
    if (job.cancelled) {
      continue;
    }
    activeUploads += 1;
    void runUpload(job)
      .catch(() => {
        if (!job.cancelled) {
          setUploadState(job.image.id, {
            status: "failed",
            reason: "Upload failed",
            ...(job.previous ? { previous: job.previous } : {}),
          });
        }
      })
      .finally(() => {
        if (
          jobsByImageId.get(job.image.id) === job &&
          readAttachmentUpload(job.image.id)?.status !== "failed"
        ) {
          job.stopWatchingConnection();
          jobsByImageId.delete(job.image.id);
        }
        activeUploads = Math.max(0, activeUploads - 1);
        job.resolveSettled();
        wakeBusyUploads();
        pumpUploads();
      });
  }
}

export function startAttachmentUpload(input: {
  readonly image: ComposerImageAttachment | ComposerFileAttachment;
  readonly draftTarget?: ComposerThreadTarget;
}): void {
  if (!readEnvironmentScope(AuthOrchestrationOperateScope)) return;
  const existingJob = jobsByImageId.get(input.image.id);
  if (existingJob != null) {
    return;
  }

  const existing = readAttachmentUpload(input.image.id);
  if (existing?.status === "ready") {
    return;
  }
  if (existing?.status === "failed") {
    return;
  }
  if (existing && "previous" in existing && existing.previous != null) {
    cancelAttachmentUpload(input.image.id);
    setUploadState(input.image.id, existing.previous);
    return;
  }

  const previous = existing?.previous;
  let resolveSettled: () => void = () => {};
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  const job: UploadJob = {
    image: input.image,
    ...(input.draftTarget !== undefined
      ? { draftTarget: input.draftTarget }
      : {}),
    ...(previous ? { previous } : {}),
    ...(input.image.type === "file" && input.image.uploadedAttachmentId
      ? { persistedAttachmentId: input.image.uploadedAttachmentId }
      : {}),
    settled,
    resolveSettled,
    attachmentId: null,
    cancelled: false,
    abort: null,
    stopWatchingConnection: () => {},
  };

  jobsByImageId.set(input.image.id, job);
  const connectionAtom = connectionStateAtom;
  const isConnected = () =>
    appAtomRegistry.get(connectionAtom).phase === "connected";
  let wasConnected = isConnected();
  job.stopWatchingConnection = appAtomRegistry.subscribe(connectionAtom, () => {
    const connected = isConnected();
    const reconnected = connected && !wasConnected;
    wasConnected = connected;
    if (!reconnected) return;
    // The HTTP failure can arrive after the socket has already reconnected.
    // Wait for that attempt, then retry only if this job still owns the file.
    void job.settled.then(() => {
      if (
        jobsByImageId.get(job.image.id) === job &&
        readAttachmentUpload(job.image.id)?.status === "failed" &&
        isConnected()
      ) {
        retryAttachmentUpload(input);
      }
    });
  });
  queue.push(job);
  setUploadState(input.image.id, {
    status: "uploading",
    progress: 0,
    ...(previous ? { previous } : {}),
  });
  pumpUploads();
}

function cancelAttachmentUpload(imageId: string): void {
  const job = jobsByImageId.get(imageId);
  if (!job) {
    return;
  }
  job.cancelled = true;
  job.stopWatchingConnection();
  jobsByImageId.delete(imageId);
  const queuedIndex = queue.indexOf(job);
  if (queuedIndex !== -1) {
    queue.splice(queuedIndex, 1);
  }
  job.abort?.();
  if (job.attachmentId) {
    deletePendingUpload(job.attachmentId);
  }
  job.resolveSettled();
}

export function releaseAttachmentUpload(imageId: string): void {
  const upload = readAttachmentUpload(imageId);
  cancelAttachmentUpload(imageId);
  if (upload?.status === "ready") {
    deletePendingUpload(upload.attachmentId);
  } else if (upload) {
    if (upload.status === "failed" && upload.attachmentId) {
      deletePendingUpload(upload.attachmentId);
    }
    if (upload.previous) {
      deletePendingUpload(upload.previous.attachmentId);
    }
  }
  clearUploadState(imageId);
}

export function releasePersistedAttachmentUpload(input: {
  readonly id: string;
  readonly attachmentId: string;
}): void {
  const upload = readAttachmentUpload(input.id);
  if (
    upload?.status === "ready" &&
    upload.attachmentId === input.attachmentId
  ) {
    releaseAttachmentUpload(input.id);
    return;
  }
  const job = jobsByImageId.get(input.id);
  if (job != null && job.persistedAttachmentId === input.attachmentId) {
    releaseAttachmentUpload(input.id);
  }
  deletePendingUpload(input.attachmentId);
}

export function retryAttachmentUpload(input: {
  readonly image: ComposerImageAttachment | ComposerFileAttachment;
  readonly draftTarget?: ComposerThreadTarget;
}): void {
  if (!readEnvironmentScope(AuthOrchestrationOperateScope)) return;
  const previous = readAttachmentUpload(input.image.id);
  cancelAttachmentUpload(input.image.id);
  if (previous?.status === "failed" && previous.attachmentId) {
    deletePendingUpload(previous.attachmentId);
  }
  if (previous && "previous" in previous && previous.previous) {
    setUploadState(input.image.id, previous.previous);
  } else {
    clearUploadState(input.image.id);
  }
  startAttachmentUpload(input);
}

/**
 * Pending uploads are swept after 24 hours, so a stash restore asks first
 * instead of handing the composer a dead reference.
 */
export function verifyStashedAttachmentUpload(input: {
  readonly attachmentId: string;
}): Promise<PersistedAttachmentVerification> {
  return verifyPersistedAttachmentUpload({
    registry: appAtomRegistry,
    linkOf: (resource) => pageLink({ resource }),
    isMissing: isPageMissing,
    attachmentId: input.attachmentId,
  });
}

export async function awaitAttachmentUploads(
  imageIds: ReadonlyArray<string>,
): Promise<void> {
  await Promise.all(
    imageIds.map((imageId) => jobsByImageId.get(imageId)?.settled),
  );
}

export function getUploadedAttachments(input: {
  readonly images: ReadonlyArray<
    ComposerImageAttachment | ComposerFileAttachment
  >;
}): ChatAttachment[] | null {
  const attachments: ChatAttachment[] = [];
  for (const image of input.images) {
    const upload = readAttachmentUpload(image.id);
    if (upload?.status !== "ready") {
      return null;
    }
    attachments.push({
      type: image.type,
      id: upload.attachmentId,
      name: image.name,
      mimeType: image.mimeType,
      sizeBytes: image.sizeBytes,
      ...(image.source ? { source: image.source } : {}),
    });
  }
  return attachments;
}

/**
 * The queue-keyed release only sees in-memory state, so after a reload it finds
 * nothing and the pending upload leaks. Every draft discard path must funnel
 * through here.
 */
export function releaseDraftAttachment(
  attachment: ComposerImageAttachment | ComposerFileAttachment,
): void {
  if (
    attachment.type === "file" &&
    attachment.uploadedAttachmentId !== undefined
  ) {
    releasePersistedAttachmentUpload({
      id: attachment.id,
      attachmentId: attachment.uploadedAttachmentId,
    });
    if (
      jobsByImageId.has(attachment.id) ||
      readAttachmentUpload(attachment.id)
    ) {
      releaseAttachmentUpload(attachment.id);
    }
    return;
  }
  releaseAttachmentUpload(attachment.id);
}

export function releaseDraftAttachments(
  attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>,
): void {
  for (const attachment of attachments) {
    releaseDraftAttachment(attachment);
  }
}
