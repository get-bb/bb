import type { EnvironmentThreadShell } from "~/model/state/shell";
import type { PageServerState } from "./state/connection";
import type { EnvironmentShellStatus } from "./state/shell";
import { makeThreadFixture } from "./test-fixtures";
import { createThreadShellAtoms } from "./state/threadShells";
import { Atom, AtomRegistry } from "effect/reactivity";
import { scopedThreadKey, scopeThreadRef } from "~/model/environment";
import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ThreadId,
  type PreviewAnnotationPayload,
} from "@do-code/shared/types";
import {
  collectAssistantCitations,
  serializeAssistantCitation,
} from "@do-code/shared/assistantCitations";

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import type { ModelChoice } from "./models";

import {
  COMPOSER_DRAFT_STORAGE_KEY,
  subscribeComposerDraftModelReconciliation,
  composerDraftHasUserContent,
  beginBackgroundDraftSubmissionByRef,
  clearBackgroundDraftSubmissionByRef,
  finalizePromotedDraftThreadByRef,
  markPromotedDraftThreadByRef,
  restoreFailedDraftThread,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  composerFileNeedsReattach,
  partializeComposerDraftStoreState,
  useComposerDraftStore,
  DraftId,
} from "./composerDraftStore";
import { removeLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";
import { insertInlineContextReference } from "./lib/composerContextReferences";
import { terminalContextReference, threadContextRecord } from "./lib/composerContextRecords";
import {
  copiedComposerAttachmentFile,
  rememberCopiedComposerAttachments,
} from "./lib/copiedComposerAttachments";
import {
  INLINE_TERMINAL_CONTEXT_PLACEHOLDER,
  formatTerminalContextReference,
  type TerminalContextDraft,
} from "./lib/terminalContext";
import { createDeferredStorage } from "./lib/storage";
import { applyPreviewServerSnapshot, resetPreviewStateForTests } from "./previewStateStore";

function makeImage(input: {
  id: string;
  previewUrl: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  lastModified?: number;
}): ComposerImageAttachment {
  const name = input.name ?? "image.png";
  const mimeType = input.mimeType ?? "image/png";
  const sizeBytes = input.sizeBytes ?? 4;
  const lastModified = input.lastModified ?? 1_700_000_000_000;
  const file = new File([new Uint8Array(sizeBytes).fill(1)], name, {
    type: mimeType,
    lastModified,
  });
  return {
    type: "image",
    id: input.id,
    name,
    mimeType,
    sizeBytes: file.size,
    previewUrl: input.previewUrl,
    file,
  };
}

function makeFile(id: string): ComposerFileAttachment {
  const file = new File(["report"], "report.pdf", { type: "application/pdf" });
  return {
    type: "file",
    id,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    file,
  };
}

function makeTerminalContext(input: {
  id: string;
  text?: string;
  terminalId?: string;
  terminalLabel?: string;
  lineStart?: number;
  lineEnd?: number;
}): TerminalContextDraft {
  return {
    id: input.id,
    threadId: ThreadId.make("thread-dedupe"),
    terminalId: input.terminalId ?? "default",
    terminalLabel: input.terminalLabel ?? "Terminal 1",
    lineStart: input.lineStart ?? 4,
    lineEnd: input.lineEnd ?? 5,
    text: input.text ?? "git status\nOn branch main",
    createdAt: "2026-03-13T12:00:00.000Z",
  };
}

function resetComposerDraftStore() {
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    landingDraftThreadKey: null,
    stickyModel: null,
    stickyThinkingByModel: {},
  });
}

const TEST_ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const LEGACY_TEST_ENVIRONMENT_ID = EnvironmentId.make("__legacy__");

function threadKeyFor(
  threadId: ThreadId,
  environmentId: EnvironmentId = LEGACY_TEST_ENVIRONMENT_ID,
): string {
  if (environmentId === LEGACY_TEST_ENVIRONMENT_ID) {
    return threadId;
  }
  return scopedThreadKey(scopeThreadRef(threadId));
}

function draftFor(threadId: ThreadId, environmentId: EnvironmentId = LEGACY_TEST_ENVIRONMENT_ID) {
  const store = useComposerDraftStore.getState().draftsByThreadKey;
  return store[threadKeyFor(threadId, environmentId)] ?? store[threadId] ?? undefined;
}

function draftByKey(key: string) {
  return useComposerDraftStore.getState().draftsByThreadKey[key] ?? undefined;
}

describe("composerDraftStore addImages", () => {
  const threadId = ThreadId.make("thread-dedupe");
  const threadRef = scopeThreadRef(threadId);
  let originalRevokeObjectUrl: typeof URL.revokeObjectURL;
  let revokeSpy: ReturnType<typeof vi.fn<(url: string) => void>>;

  beforeEach(() => {
    resetComposerDraftStore();
    originalRevokeObjectUrl = URL.revokeObjectURL;
    revokeSpy = vi.fn();
    URL.revokeObjectURL = revokeSpy;
  });

  afterEach(() => {
    URL.revokeObjectURL = originalRevokeObjectUrl;
  });

  it("deduplicates identical images in one batch by file signature", () => {
    const first = makeImage({
      id: "img-1",
      previewUrl: "blob:first",
      name: "same.png",
      mimeType: "image/png",
      sizeBytes: 12,
      lastModified: 12345,
    });
    const duplicate = makeImage({
      id: "img-2",
      previewUrl: "blob:duplicate",
      name: "same.png",
      mimeType: "image/png",
      sizeBytes: 12,
      lastModified: 12345,
    });

    useComposerDraftStore.getState().addImages(threadRef, [first, duplicate]);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.images.map((image) => image.id)).toEqual(["img-1"]);
    expect(revokeSpy).toHaveBeenCalledWith("blob:duplicate");
  });

  it("restores images with matching metadata without replacing unsent bytes", () => {
    const store = useComposerDraftStore.getState();
    const unsent = makeImage({ id: "unsent", previewUrl: "blob:unsent" });
    const restored = {
      ...unsent,
      id: "restored",
      previewUrl: "blob:restored",
      file: new File([new Uint8Array(unsent.sizeBytes).fill(2)], unsent.name, {
        type: unsent.mimeType,
        lastModified: unsent.file.lastModified,
      }),
    };
    store.addImages(threadRef, [unsent]);
    store.addImages(threadRef, [restored, restored], { allowDuplicates: true });

    const images = store.getComposerDraft(threadRef)?.images;
    expect(images?.map((image) => image.id)).toEqual(["unsent", "restored"]);
    expect(images?.[0]?.file).toBe(unsent.file);
    expect(images?.[1]?.file).toBe(restored.file);
    expect(revokeSpy).not.toHaveBeenCalled();
  });

  it("deduplicates against existing images across calls by file signature", () => {
    const first = makeImage({
      id: "img-a",
      previewUrl: "blob:a",
      name: "same.png",
      mimeType: "image/png",
      sizeBytes: 9,
      lastModified: 777,
    });
    const duplicateLater = makeImage({
      id: "img-b",
      previewUrl: "blob:b",
      name: "same.png",
      mimeType: "image/png",
      sizeBytes: 9,
      lastModified: 999,
    });

    expect(useComposerDraftStore.getState().addImage(threadRef, first)).toBe(true);
    expect(useComposerDraftStore.getState().addImage(threadRef, duplicateLater)).toBe(false);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.images.map((image) => image.id)).toEqual(["img-a"]);
    expect(revokeSpy).toHaveBeenCalledWith("blob:b");
  });

  it("returns false when addImage receives an existing image id", () => {
    const first = makeImage({ id: "img-same", previewUrl: "blob:first" });
    const duplicate = makeImage({
      id: "img-same",
      previewUrl: "blob:duplicate",
      name: "different.png",
    });

    expect(useComposerDraftStore.getState().addImage(threadRef, first)).toBe(true);
    expect(useComposerDraftStore.getState().addImage(threadRef, duplicate)).toBe(false);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.images).toEqual([first]);
    expect(revokeSpy).toHaveBeenCalledWith("blob:duplicate");
  });

  it("does not revoke blob URLs that are still used by an accepted duplicate image", () => {
    const first = makeImage({
      id: "img-shared",
      previewUrl: "blob:shared",
    });
    const duplicateSameUrl = makeImage({
      id: "img-shared",
      previewUrl: "blob:shared",
    });

    useComposerDraftStore.getState().addImages(threadRef, [first, duplicateSameUrl]);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.images.map((image) => image.id)).toEqual(["img-shared"]);
    expect(revokeSpy).not.toHaveBeenCalledWith("blob:shared");
  });
});

describe("composerDraftStore copied attachments", () => {
  beforeEach(resetComposerDraftStore);
  afterEach(() => {
    rememberCopiedComposerAttachments(new Map());
    resetComposerDraftStore();
    vi.restoreAllMocks();
  });

  it("keeps unsent image and file bytes usable in another draft after source removal", async () => {
    const source = scopeThreadRef(ThreadId.make("copy-source"));
    const target = scopeThreadRef(ThreadId.make("copy-target"));
    const image = makeImage({ id: "uploading-image", previewUrl: "blob:source" });
    const file = makeFile("uploading-file");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const store = useComposerDraftStore.getState();
    store.addImages(source, [image]);
    store.addFiles(source, [file]);
    rememberCopiedComposerAttachments(
      new Map([
        [image.id, image.file],
        [file.id, file.file!],
      ]),
    );

    store.removeImage(source, image.id);
    store.clearComposerContent(source);
    expect(store.getComposerDraft(source)).toBeNull();
    expect(revoke).toHaveBeenCalledWith(image.previewUrl);

    const copiedImage = copiedComposerAttachmentFile(image.id);
    const copiedFile = copiedComposerAttachmentFile(file.id);
    expect(copiedImage).toBe(image.file);
    expect(copiedFile).toBe(file.file);
    store.addImages(target, [{ ...image, file: copiedImage!, previewUrl: "blob:target" }]);
    store.addFiles(target, [{ ...file, file: copiedFile! }]);
    const draft = store.getComposerDraft(target)!;
    expect([...new Uint8Array(await draft.images[0]!.file.arrayBuffer())]).toEqual([1, 1, 1, 1]);
    expect(await draft.files[0]!.file!.text()).toBe("report");
  });
});

describe("composerDraftStore clearComposerContent", () => {
  const threadId = ThreadId.make("thread-clear");
  const threadRef = scopeThreadRef(threadId);
  let originalRevokeObjectUrl: typeof URL.revokeObjectURL;
  let revokeSpy: ReturnType<typeof vi.fn<(url: string) => void>>;

  beforeEach(() => {
    resetComposerDraftStore();
    originalRevokeObjectUrl = URL.revokeObjectURL;
    revokeSpy = vi.fn();
    URL.revokeObjectURL = revokeSpy;
  });

  afterEach(() => {
    URL.revokeObjectURL = originalRevokeObjectUrl;
  });

  it("does not revoke blob preview URLs when clearing composer content", () => {
    const first = makeImage({
      id: "img-optimistic",
      previewUrl: "blob:optimistic",
    });
    useComposerDraftStore.getState().addImage(threadRef, first);

    useComposerDraftStore.getState().clearComposerContent(threadRef);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft).toBeUndefined();
    expect(revokeSpy).not.toHaveBeenCalledWith("blob:optimistic");
  });
});

describe("composerDraftStore unsent draft marker", () => {
  const threadId = ThreadId.make("thread-unsent-marker");
  const threadRef = scopeThreadRef(threadId);

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("reports content for typed text and clears when the composer is emptied", () => {
    const hasDraft = () =>
      composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(threadRef));

    expect(hasDraft()).toBe(false);

    useComposerDraftStore.getState().setPrompt(threadRef, "   ");
    expect(hasDraft()).toBe(false);

    useComposerDraftStore.getState().setPrompt(threadRef, "follow up on the relay case");
    expect(hasDraft()).toBe(true);

    useComposerDraftStore.getState().clearComposerContent(threadRef);
    expect(hasDraft()).toBe(false);
  });
});

describe("composerDraftStore file attachments", () => {
  const threadId = ThreadId.make("thread-files");
  const threadRef = scopeThreadRef(threadId);

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("persists uploaded file references without including file contents", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(threadRef, [
      { ...makeFile("file-1"), source: { _tag: "pasted-text" as const } },
    ]);
    store.setFileUpload(threadRef, "file-1", "pending-report-pdf");

    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const options = persistApi.getOptions();
    const persisted = partializeComposerDraftStoreState(useComposerDraftStore.getState());

    expect(persisted.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files).toEqual(
      [
        {
          id: "file-1",
          name: "report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 6,
          attachmentId: "pending-report-pdf",
          source: { _tag: "pasted-text" },
        },
      ],
    );

    const hydrated = options.merge(persisted, useComposerDraftStore.getState());
    expect(hydrated.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files).toEqual([
      {
        type: "file",
        id: "file-1",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 6,
        file: null,
        uploadedAttachmentId: "pending-report-pdf",
        source: { _tag: "pasted-text" },
      },
    ]);
  });

  it("persists a pending file as a needs-reattach marker instead of dropping it", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(threadRef, [makeFile("file-pending")]);

    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const options = persistApi.getOptions();
    const persisted = partializeComposerDraftStoreState(useComposerDraftStore.getState());

    expect(persisted.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files).toEqual(
      [
        {
          id: "file-pending",
          name: "report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 6,
        },
      ],
    );

    const hydrated = options.merge(persisted, useComposerDraftStore.getState());
    const hydratedFiles =
      hydrated.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files;
    expect(hydratedFiles).toEqual([
      {
        type: "file",
        id: "file-pending",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 6,
        file: null,
      },
    ]);
    expect(hydratedFiles?.every(composerFileNeedsReattach)).toBe(true);
  });

  it("marks only the matching byte-less upload as missing", () => {
    const store = useComposerDraftStore.getState();
    const hydrated: ComposerFileAttachment = {
      ...makeFile("file-hydrated"),
      file: null,
      uploadedAttachmentId: "pending-old",
    };
    const local: ComposerFileAttachment = {
      ...makeFile("file-local"),
      name: "local.txt",
      mimeType: "text/plain",
    };
    store.addFiles(threadRef, [hydrated, local]);
    store.setFileUpload(threadRef, hydrated.id, "pending-new");
    store.setFileUpload(threadRef, local.id, "pending-local");

    expect(store.markFileUploadMissing(threadRef, hydrated.id, "pending-old")).toBe(false);
    expect(store.markFileUploadMissing(threadRef, local.id, "pending-local")).toBe(false);

    expect(store.getComposerDraft(threadRef)?.files).toMatchObject([
      {
        id: hydrated.id,
        uploadedAttachmentId: "pending-new",
      },
      {
        id: local.id,
        file: local.file,
        uploadedAttachmentId: "pending-local",
      },
    ]);

    expect(store.markFileUploadMissing(threadRef, hydrated.id, "pending-new")).toBe(true);
    const marker = store.getComposerDraft(threadRef)?.files[0];
    expect(marker && composerFileNeedsReattach(marker)).toBe(true);
    expect(marker?.uploadedAttachmentId).toBeUndefined();
  });

  it("removes generic files when the composer is cleared", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(threadRef, [makeFile("file-clear")]);

    store.clearComposerContent(threadRef);

    expect(store.getComposerDraft(threadRef)).toBeNull();
  });

  it("removes generic files when a prompt is moved into the stash", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "Review the report");
    store.addFiles(threadRef, [makeFile("file-stash")]);

    store.clearComposerPromptAndImages(threadRef);

    expect(store.getComposerDraft(threadRef)).toBeNull();
  });

  it("enforces the combined file and image limit across separate updates", () => {
    const store = useComposerDraftStore.getState();
    const images = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) =>
      makeImage({
        id: `image-${index}`,
        name: `image-${index}.png`,
        previewUrl: `blob:image-${index}`,
      }),
    );
    store.addImages(threadRef, images);
    store.addFiles(threadRef, [
      makeFile("file-accepted"),
      { ...makeFile("file-overflow"), name: "other.pdf" },
    ]);
    expect(
      store.addImage(
        threadRef,
        makeImage({ id: "image-overflow", name: "overflow.png", previewUrl: "blob:overflow" }),
      ),
    ).toBe(false);

    const draft = store.getComposerDraft(threadRef);
    expect(draft?.images).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1);
    expect(draft?.files.map((file) => file.id)).toEqual(["file-accepted"]);
  });

  it("replaces a needs-reattach marker when the same file is picked again", () => {
    const store = useComposerDraftStore.getState();
    const marker: ComposerFileAttachment = { ...makeFile("file-marker"), file: null };
    store.addFiles(threadRef, [marker]);
    expect(store.getComposerDraft(threadRef)?.files.every(composerFileNeedsReattach)).toBe(true);

    const repicked = makeFile("file-repicked");
    store.addFiles(threadRef, [repicked]);

    const files = store.getComposerDraft(threadRef)?.files;
    expect(files?.map((file) => file.id)).toEqual(["file-repicked"]);
    expect(files?.[0]?.file).not.toBeNull();
    expect(files?.some(composerFileNeedsReattach)).toBe(false);
  });

  it("replaces a legacy video marker after its MIME type is normalized", () => {
    const store = useComposerDraftStore.getState();
    const marker: ComposerFileAttachment = {
      type: "file",
      id: "file-marker",
      name: "clip.mkv",
      mimeType: "application/octet-stream",
      sizeBytes: 6,
      file: null,
    };
    store.addFiles(threadRef, [marker]);

    const file = new File(["report"], marker.name, { type: "video/x-matroska" });
    const repicked: ComposerFileAttachment = {
      type: "file",
      id: "file-repicked",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    };
    store.addFiles(threadRef, [repicked, { ...repicked, id: "file-repicked-duplicate" }]);

    const files = store.getComposerDraft(threadRef)?.files;
    expect(files?.map((entry) => entry.id)).toEqual(["file-repicked"]);
    expect(files?.some(composerFileNeedsReattach)).toBe(false);
  });

  it("replaces a needs-reattach marker with a stash-restored uploaded file", () => {
    const store = useComposerDraftStore.getState();
    const marker: ComposerFileAttachment = { ...makeFile("file-marker"), file: null };
    store.addFiles(threadRef, [marker]);
    expect(store.getComposerDraft(threadRef)?.files.every(composerFileNeedsReattach)).toBe(true);

    const restored: ComposerFileAttachment = {
      ...makeFile("file-restored"),
      file: null,
      uploadedAttachmentId: "pending-stash-pdf",
    };
    store.addFiles(threadRef, [restored]);

    const files = store.getComposerDraft(threadRef)?.files;
    expect(files?.map((file) => file.id)).toEqual(["file-restored"]);
    expect(files?.[0]?.uploadedAttachmentId).toBe("pending-stash-pdf");
    expect(files?.some(composerFileNeedsReattach)).toBe(false);
  });

  it("still dedupes a re-pick against a file that does not need reattaching", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(threadRef, [makeFile("file-original")]);

    store.addFiles(threadRef, [makeFile("file-duplicate")]);

    expect(store.getComposerDraft(threadRef)?.files.map((file) => file.id)).toEqual([
      "file-original",
    ]);
  });

  it("restores files with matching metadata without replacing unsent bytes", () => {
    const store = useComposerDraftStore.getState();
    const unsent = makeFile("unsent");
    const restored = {
      ...unsent,
      id: "restored",
      file: new File(["edited"], unsent.name, { type: unsent.mimeType }),
    };
    store.addFiles(threadRef, [unsent]);
    store.addFiles(threadRef, [restored, restored], { allowDuplicates: true });

    const files = store.getComposerDraft(threadRef)?.files;
    expect(files?.map((file) => file.id)).toEqual(["unsent", "restored"]);
    expect(files?.[0]?.file).toBe(unsent.file);
    expect(files?.[1]?.file).toBe(restored.file);
  });

  it("keeps same-name videos with different MIME types", () => {
    const store = useComposerDraftStore.getState();
    const mp4 = new File(["report"], "clip", { type: "video/mp4" });
    const webm = new File(["report"], "clip", { type: "video/webm" });

    store.addFiles(threadRef, [
      {
        type: "file",
        id: "video-mp4",
        name: mp4.name,
        mimeType: mp4.type,
        sizeBytes: mp4.size,
        file: mp4,
      },
      {
        type: "file",
        id: "video-webm",
        name: webm.name,
        mimeType: webm.type,
        sizeBytes: webm.size,
        file: webm,
      },
    ]);

    expect(store.getComposerDraft(threadRef)?.files.map((file) => file.id)).toEqual([
      "video-mp4",
      "video-webm",
    ]);
  });

  it("keeps the remaining file slot available after a duplicate is skipped", () => {
    const store = useComposerDraftStore.getState();
    store.addImages(
      threadRef,
      Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 2 }, (_, index) =>
        makeImage({
          id: `image-${index}`,
          name: `image-${index}.png`,
          previewUrl: `blob:image-${index}`,
        }),
      ),
    );
    store.addFiles(threadRef, [makeFile("file-original")]);
    store.addFiles(threadRef, [
      makeFile("file-duplicate"),
      { ...makeFile("file-unique"), name: "unique.pdf" },
    ]);

    expect(store.getComposerDraft(threadRef)?.files.map((file) => file.id)).toEqual([
      "file-original",
      "file-unique",
    ]);
  });
});

describe("composerDraftStore syncPersistedAttachments", () => {
  const threadId = ThreadId.make("thread-sync-persisted");
  const threadRef = scopeThreadRef(threadId);

  beforeEach(() => {
    removeLocalStorageItem(COMPOSER_DRAFT_STORAGE_KEY);
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      landingDraftThreadKey: null,
      stickyModel: null,
    });
  });

  afterEach(() => {
    removeLocalStorageItem(COMPOSER_DRAFT_STORAGE_KEY);
  });

  it("treats malformed persisted draft storage as empty", async () => {
    const image = makeImage({
      id: "img-persisted",
      previewUrl: "blob:persisted",
    });
    useComposerDraftStore.getState().addImage(threadRef, image);
    setLocalStorageItem(
      COMPOSER_DRAFT_STORAGE_KEY,
      {
        version: 2,
        state: {
          draftsByThreadId: {
            [threadId]: {
              attachments: "not-an-array",
            },
          },
        },
      },
      Schema.Unknown,
    );

    useComposerDraftStore.getState().syncPersistedAttachments(threadRef, [
      {
        id: image.id,
        name: image.name,
        mimeType: image.mimeType,
        sizeBytes: image.sizeBytes,
        dataUrl: image.previewUrl,
      },
    ]);
    await Promise.resolve();

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.persistedAttachments).toEqual([]);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.nonPersistedImageIds).toEqual([image.id]);
  });
});

describe("composerDraftStore terminal contexts", () => {
  const threadId = ThreadId.make("thread-dedupe");
  const threadRef = scopeThreadRef(threadId);

  beforeEach(() => {
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      landingDraftThreadKey: null,
      stickyModel: null,
    });
  });

  it("deduplicates identical terminal contexts by selection signature", () => {
    const first = makeTerminalContext({ id: "ctx-1" });
    const duplicate = makeTerminalContext({ id: "ctx-2" });

    useComposerDraftStore.getState().addTerminalContexts(threadRef, [first, duplicate]);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.terminalContexts.map((context) => context.id)).toEqual(["ctx-1"]);
  });

  it("inserts terminal selections at the caret without overwriting the updated prompt", () => {
    const store = useComposerDraftStore.getState();
    const context = makeTerminalContext({ id: "caret-context" });
    const reference = formatTerminalContextReference(context);
    store.setPrompt(threadRef, "before after");
    const unregister = store.setContextInsertionHandler(threadRef, () => {
      store.setPrompt(threadRef, `before ${reference} after`);
      return true;
    });
    store.addTerminalContexts(threadRef, [context]);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`before ${reference} after`);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.terminalContexts).toHaveLength(1);
    unregister?.();
  });

  it.each([false, true])(
    "appends terminal selections with insertAtCaret=%s when not placed",
    (insertAtCaret) => {
      const store = useComposerDraftStore.getState();
      const context = makeTerminalContext({ id: "append-context" });
      const handler = vi.fn(() => false);
      const unregister = store.setContextInsertionHandler(threadRef, handler);
      store.setPrompt(threadRef, "before");
      store.addTerminalContexts(threadRef, [context], { insertAtCaret });
      expect(handler).toHaveBeenCalledTimes(insertAtCaret ? 1 : 0);
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(
        `before ${formatTerminalContextReference(context)} `,
      );
      unregister?.();
    },
  );

  it("normalizes legacy terminal ids before storing and removing their references", () => {
    const store = useComposerDraftStore.getState();
    store.setTerminalContexts(threadRef, [makeTerminalContext({ id: "old terminal:one" })]);
    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID)!;
    const id = draft.terminalContexts[0]!.id;
    expect(id).toMatch(/^[a-z0-9_-]+$/i);
    expect(draft.prompt).toContain(`/terminal/terminal_${id})`);
    store.removeTerminalContext(threadRef, id);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });

  it.each(["replace", "remove", "clear"])("removes terminal links on %s", (operation) => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "Explain");
    store.addTerminalContext(threadRef, makeTerminalContext({ id: "ctx-1" }));
    if (operation === "replace") store.setTerminalContexts(threadRef, []);
    else if (operation === "remove") store.removeTerminalContext(threadRef, "ctx-1");
    else store.clearTerminalContexts(threadRef);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("Explain");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.terminalContexts).toEqual([]);
  });

  it("clears terminal contexts when clearing composer content", () => {
    useComposerDraftStore
      .getState()
      .addTerminalContext(threadRef, makeTerminalContext({ id: "ctx-1" }));

    useComposerDraftStore.getState().clearComposerContent(threadRef);

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });

  it("inserts terminal contexts at the requested inline prompt position", () => {
    const first = makeTerminalContext({ id: "ctx-1" });
    const second = makeTerminalContext({
      id: "ctx-2",
      terminalLabel: "Terminal 2",
      lineStart: 9,
      lineEnd: 10,
    });
    const firstInsertion = insertInlineContextReference(
      "alpha beta",
      6,
      terminalContextReference(first),
    );
    const secondInsertion = insertInlineContextReference(
      firstInsertion.prompt,
      0,
      terminalContextReference(second),
    );

    expect(
      useComposerDraftStore
        .getState()
        .insertTerminalContext(threadRef, firstInsertion.prompt, first, 0),
    ).toBe(true);
    expect(
      useComposerDraftStore
        .getState()
        .insertTerminalContext(threadRef, secondInsertion.prompt, second, 0),
    ).toBe(true);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.prompt).toBe(
      `${formatTerminalContextReference(second)} alpha ${formatTerminalContextReference(first)} beta`,
    );
    expect(draft?.terminalContexts.map((context) => context.id)).toEqual(["ctx-2", "ctx-1"]);
  });

  it("persists terminal context snapshot text", () => {
    useComposerDraftStore
      .getState()
      .addTerminalContext(threadRef, makeTerminalContext({ id: "ctx-persist" }));

    const persistedState = partializeComposerDraftStoreState(
      useComposerDraftStore.getState(),
    ) as unknown as {
      draftsByThreadKey?: Record<string, { terminalContexts?: Array<Record<string, unknown>> }>;
    };

    expect(
      persistedState.draftsByThreadKey?.[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]
        ?.terminalContexts?.[0],
      "Expected terminal context metadata to be persisted.",
    ).toMatchObject({
      id: "ctx-persist",
      terminalId: "default",
      terminalLabel: "Terminal 1",
      lineStart: 4,
      lineEnd: 5,
    });
    expect(
      persistedState.draftsByThreadKey?.[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]
        ?.terminalContexts?.[0]?.text,
    ).toBe(makeTerminalContext({ id: "ctx-persist" }).text);
  });

  it("keeps legacy terminal contexts without saved snapshot text unavailable", () => {
    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const mergedState = persistApi.getOptions().merge(
      {
        draftsByThreadId: {
          [threadId]: {
            prompt: INLINE_TERMINAL_CONTEXT_PLACEHOLDER,
            attachments: [],
            terminalContexts: [
              {
                id: "ctx-rehydrated",
                threadId,
                createdAt: "2026-03-13T12:00:00.000Z",
                terminalId: "default",
                terminalLabel: "Terminal 1",
                lineStart: 4,
                lineEnd: 5,
              },
            ],
          },
        },
        draftThreadsByThreadId: {},
        projectDraftThreadIdByProjectKey: {},
      },
      useComposerDraftStore.getInitialState(),
    );

    expect(mergedState.draftsByThreadKey[threadKeyFor(threadId)]?.prompt).toBe(
      "[Terminal 1 lines 4-5](do-code-context://v1/terminal/terminal_ctx-rehydrated)",
    );
    expect(mergedState.draftsByThreadKey[threadKeyFor(threadId)]?.terminalContexts).toMatchObject([
      {
        id: "ctx-rehydrated",
        terminalId: "default",
        terminalLabel: "Terminal 1",
        lineStart: 4,
        lineEnd: 5,
        text: "",
      },
    ]);
  });

  it("sanitizes malformed persisted drafts during merge", () => {
    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const mergedState = persistApi.getOptions().merge(
      {
        draftsByThreadId: {
          [threadId]: {
            prompt: "",
            attachments: "not-an-array",
            terminalContexts: "not-an-array",
            provider: "bogus-provider",
            modelOptions: "not-an-object",
          },
        },
        draftThreadsByThreadId: "not-an-object",
        projectDraftThreadIdByProjectKey: "not-an-object",
      },
      useComposerDraftStore.getInitialState(),
    );

    expect(mergedState.draftsByThreadKey[threadKeyFor(threadId)]).toBeUndefined();
    expect(mergedState.draftThreadsByThreadKey).toEqual({});
    expect(mergedState.landingDraftThreadKey).toBeNull();
  });
});

describe("composerDraftStore context persistence", () => {
  const threadRef = scopeThreadRef(ThreadId.make("context-persistence"));
  const annotation: PreviewAnnotationPayload = {
    id: "retry-note",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    comment: "Keep the cart after a failed payment",
    elements: [],
    regions: [{ id: "error-region", rect: { x: 10, y: 20, width: 100, height: 50 } }],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt: "2026-09-06T10:00:00.000Z",
  };

  beforeEach(resetComposerDraftStore);

  it("preserves snapshots and inline positions through repeated persistence and hydration", () => {
    const terminal = {
      ...makeTerminalContext({ id: "checkout-console" }),
      threadId: threadRef.threadId,
    };
    const store = useComposerDraftStore.getState();
    store.addTerminalContext(threadRef, terminal);
    store.addPreviewAnnotation(threadRef, annotation);
    const terminalLink = formatTerminalContextReference(terminal);
    const prompt = `Inspect ${terminalLink}. Apply [Retry note](do-code-context://v1/preview-annotation/preview-annotation_retry-note). Compare ${terminalLink} again.`;
    store.setPrompt(threadRef, prompt);
    let state = useComposerDraftStore.getState();
    const merge = useComposerDraftStore.persist.getOptions().merge!;

    for (let reload = 0; reload < 3; reload++) {
      state = merge(
        JSON.parse(JSON.stringify(partializeComposerDraftStoreState(state))),
        useComposerDraftStore.getInitialState(),
      );
      const draft = state.draftsByThreadKey[scopedThreadKey(threadRef)];
      expect(draft?.prompt).toBe(prompt);
      expect(draft?.terminalContexts).toEqual([terminal]);
      expect(draft?.previewAnnotations).toEqual([annotation]);
    }
  });

  it("retains annotation-only drafts and filters malformed annotations", () => {
    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const state = merge(
      {
        draftsByThreadKey: {
          [scopedThreadKey(threadRef)]: {
            prompt: "",
            attachments: [],
            previewAnnotations: [annotation, { id: "invalid" }, null],
          },
        },
      },
      useComposerDraftStore.getInitialState(),
    );
    const draft = state.draftsByThreadKey[scopedThreadKey(threadRef)];
    expect(draft?.previewAnnotations).toEqual([annotation]);
    expect(draft?.prompt).toContain(
      "do-code-context://v1/preview-annotation/preview-annotation_retry-note",
    );
  });
});

describe("composerDraftStore review comments", () => {
  const threadId = ThreadId.make("thread-review-comment");
  const threadRef = scopeThreadRef(threadId);
  const comment = {
    id: "comment-1",
    sectionId: "file:src/app.ts",
    sectionTitle: "File comment",
    filePath: "src/app.ts",
    startIndex: 1,
    endIndex: 2,
    rangeLabel: "L2 to L3",
    text: "Keep this configurable.",
    diff: "@@ -2,2 +2,2 @@\n two\n three",
  } as const;

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("upserts and removes review comments by id", () => {
    const store = useComposerDraftStore.getState();
    store.addReviewComment(threadRef, comment);
    store.addReviewComment(threadRef, { ...comment, text: "Updated comment." });

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.reviewComments).toEqual([
      { ...comment, text: "Updated comment." },
    ]);

    store.removeReviewComment(threadRef, comment.id);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });

  it("persists review comments and clears them with composer content", () => {
    const store = useComposerDraftStore.getState();
    store.addReviewComment(threadRef, comment);
    const persisted = partializeComposerDraftStoreState(
      useComposerDraftStore.getState(),
    ) as unknown as {
      draftsByThreadKey?: Record<string, { reviewComments?: Array<Record<string, unknown>> }>;
    };

    expect(
      persisted.draftsByThreadKey?.[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]
        ?.reviewComments?.[0],
    ).toMatchObject(comment);

    store.clearComposerContent(threadRef);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });

  it("stores review comments against a new-thread draft id", () => {
    const draftId = DraftId.make("draft-review-comment");
    useComposerDraftStore.getState().addReviewComment(draftId, comment);

    expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.reviewComments).toEqual([
      comment,
    ]);
  });
});

describe("composerDraftStore thread contexts", () => {
  const threadId = ThreadId.make("thread-with-context");
  const threadRef = scopeThreadRef(threadId);
  const attached = threadContextRecord(
    scopeThreadRef(ThreadId.make("attached-thread")),
    "Fix [login] flow",
  );

  beforeEach(resetComposerDraftStore);

  it("attaches once per thread, appends one chip, and survives persistence", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "Compare with");
    store.addThreadContexts(threadRef, [attached]);
    store.addThreadContexts(threadRef, [attached, { ...attached, title: "renamed" }]);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.threadContexts).toEqual([attached]);
    expect(attached.label).toBe("Fix login flow");
    expect(draft?.prompt).toBe(
      `Compare with [${attached.label}](do-code-context://v1/thread/${attached.contextId}) `,
    );

    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const hydrated = merge(
      JSON.parse(
        JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
      ),
      useComposerDraftStore.getInitialState(),
    );
    expect(hydrated.draftsByThreadKey[scopedThreadKey(threadRef)]?.threadContexts).toEqual([
      attached,
    ]);
    expect(hydrated.draftsByThreadKey[scopedThreadKey(threadRef)]?.prompt).toBe(draft?.prompt);
  });

  it("drops the chip with the record and removes an otherwise empty draft", () => {
    const store = useComposerDraftStore.getState();
    store.addThreadContexts(threadRef, [attached]);
    store.setThreadContexts(threadRef, []);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });
});

describe("composerDraftStore project draft thread mapping", () => {
  const projectId = ProjectId.make("project-a");
  const otherProjectId = ProjectId.make("project-b");
  const threadId = ThreadId.make("thread-a");
  const otherThreadId = ThreadId.make("thread-b");
  const draftId = DraftId.make("draft-a");
  const otherDraftId = DraftId.make("draft-b");

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("stores and reads project draft thread ids via actions", () => {
    const store = useComposerDraftStore.getState();
    expect(store.getLandingDraftSession()).toBeNull();
    expect(store.getDraftThread(draftId)).toBeNull();

    store.setLandingDraftThreadId(draftId, {
      threadId,
      branch: "feature/test",
      worktreePath: "/tmp/worktree-test",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(useComposerDraftStore.getState().getLandingDraftSession()).toMatchObject({
      threadId,
      branch: "feature/test",
      worktreePath: "/tmp/worktree-test",
      envMode: "worktree",
      interactionMode: "default",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
      branch: "feature/test",
      worktreePath: "/tmp/worktree-test",
      envMode: "worktree",
      interactionMode: "default",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("keeps the draft a new thread opens through persistence", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    const persisted = partializeComposerDraftStoreState(useComposerDraftStore.getState());
    expect(persisted.landingDraftThreadKey).toBe(draftId);
    const merged = useComposerDraftStore.persist.getOptions().merge!(
      persisted,
      useComposerDraftStore.getInitialState(),
    );
    expect(merged.landingDraftThreadKey).toBe(draftId);
    expect(merged.draftThreadsByThreadKey[draftId]?.threadId).toBe(threadId);
  });

  it("opens the newest of the drafts an older version kept for each project", () => {
    const legacyDraft = (id: ThreadId, createdAt: string) => ({
      threadId: id,
      projectId,
      logicalProjectKey: "primary:/scratch",
      createdAt,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      envMode: "local",
      startFromOrigin: false,
      promotedTo: null,
    });
    const merged = useComposerDraftStore.persist.getOptions().merge!(
      {
        draftsByThreadKey: {},
        draftThreadsByThreadKey: {
          [draftId]: legacyDraft(threadId, "2026-01-01T00:00:00.000Z"),
          [otherDraftId]: legacyDraft(otherThreadId, "2026-02-01T00:00:00.000Z"),
        },
        logicalProjectDraftThreadKeyByLogicalProjectKey: {
          "primary:/scratch": draftId,
          [otherProjectId]: otherDraftId,
        },
      } as never,
      useComposerDraftStore.getInitialState(),
    );
    expect(merged.landingDraftThreadKey).toBe(otherDraftId);
    expect(Object.keys(merged.draftThreadsByThreadKey).toSorted()).toEqual(
      [draftId, otherDraftId].toSorted(),
    );
  });

  it("rotates a failed bootstrap thread id without losing its draft", () => {
    const store = useComposerDraftStore.getState();
    const retryThreadId = ThreadId.make("thread-retry");
    store.setLandingDraftThreadId(draftId, {
      threadId,
      branch: "feature/test",
      worktreePath: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      envMode: "worktree",
      startFromOrigin: true,
      interactionMode: "plan",
    });
    store.setPrompt(draftId, "keep this prompt");
    markPromotedDraftThreadByRef(scopeThreadRef(threadId));

    store.setLandingDraftThreadId(draftId, {
      threadId: retryThreadId,
      createdAt: "2026-01-01T00:01:00.000Z",
    });

    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
      threadId: retryThreadId,
      branch: "feature/test",
      worktreePath: null,
      createdAt: "2026-01-01T00:01:00.000Z",
      envMode: "worktree",
      startFromOrigin: true,
      interactionMode: "plan",
      promotedTo: null,
    });
    expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe(
      "keep this prompt",
    );
  });

  it("clears only matching project draft mapping entries", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    store.setPrompt(draftId, "hello");

    store.clearDraftThread(otherDraftId);
    expect(useComposerDraftStore.getState().getLandingDraftSession()?.threadId).toBe(threadId);

    store.clearDraftThread(draftId);
    expect(useComposerDraftStore.getState().getLandingDraftSession()).toBeNull();
    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toBeNull();
    expect(draftByKey(draftId)).toBeUndefined();
  });

  it("revokes draft image blob URLs when clearing a matching project draft thread by id", () => {
    const store = useComposerDraftStore.getState();
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    const revokeSpy = vi.fn<(url: string) => void>();
    URL.revokeObjectURL = revokeSpy;

    try {
      store.setLandingDraftThreadId(draftId, { threadId });
      store.addImage(
        draftId,
        makeImage({ id: "img-project-clear-by-id", previewUrl: "blob:clear-by-id" }),
      );

      store.clearDraftThread(draftId);

      expect(useComposerDraftStore.getState().getLandingDraftSession()).toBeNull();
      expect(useComposerDraftStore.getState().getDraftThread(draftId)).toBeNull();
      expect(revokeSpy).toHaveBeenCalledWith("blob:clear-by-id");
    } finally {
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it("clears empty composer drafts when remapping a project to a new draft thread", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });

    store.setLandingDraftThreadId(otherDraftId, { threadId: otherThreadId });

    expect(useComposerDraftStore.getState().getLandingDraftSession()?.threadId).toBe(otherThreadId);
    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toBeNull();
    expect(draftByKey(draftId)).toBeUndefined();
  });

  it("keeps a draft with an open page when remapping a project to a new draft thread", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    applyPreviewServerSnapshot(scopeThreadRef(threadId), {
      threadId,
      tabId: "tab-link",
      navStatus: { _tag: "Success", url: "https://example.com/", title: "Example" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-10-09T00:00:00.000Z",
    });
    try {
      store.setLandingDraftThreadId(otherDraftId, { threadId: otherThreadId });

      expect(useComposerDraftStore.getState().getDraftThread(draftId)?.threadId).toBe(threadId);
      const persisted = partializeComposerDraftStoreState(useComposerDraftStore.getState());
      expect(persisted.draftThreadsByThreadKey[draftId]?.threadId).toBe(threadId);
    } finally {
      resetPreviewStateForTests();
    }
  });

  it("keeps invested composer drafts alive unmapped when remapping a project to a new draft thread", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    store.setPrompt(draftId, "keep me around");

    store.setLandingDraftThreadId(otherDraftId, { threadId: otherThreadId });

    expect(useComposerDraftStore.getState().getLandingDraftSession()?.threadId).toBe(otherThreadId);
    expect(useComposerDraftStore.getState().getDraftThread(draftId)?.threadId).toBe(threadId);
    expect(draftByKey(draftId)?.prompt).toBe("keep me around");
  });

  it("clears draft registration independently", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    store.setPrompt(draftId, "remove me");
    store.clearDraftThread(draftId);
    expect(useComposerDraftStore.getState().getLandingDraftSession()).toBeNull();
    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toBeNull();
    expect(draftByKey(draftId)).toBeUndefined();
  });

  it("marks a promoted draft by scoped ref without deleting composer state", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    store.setPrompt(draftId, "promote me");

    markPromotedDraftThreadByRef(scopeThreadRef(threadId));

    expect(useComposerDraftStore.getState().getLandingDraftSession()).toBeNull();
    expect(useComposerDraftStore.getState().getDraftThread(draftId)?.promotedTo).toEqual(
      scopeThreadRef(threadId),
    );
    expect(draftByKey(draftId)?.prompt).toBe("promote me");
  });

  it("reads local draft composer state through a scoped thread ref", () => {
    const store = useComposerDraftStore.getState();
    const threadRef = scopeThreadRef(threadId);

    store.setLandingDraftThreadId(draftId, { threadId });
    store.setPrompt(draftId, "scoped access");

    expect(store.getComposerDraft(draftId)?.prompt).toBe("scoped access");
    expect(store.getComposerDraft(threadRef)?.prompt).toBe("scoped access");
  });

  it("does not clear composer drafts for existing server threads during promotion cleanup", () => {
    const store = useComposerDraftStore.getState();
    const threadRef = scopeThreadRef(threadId);
    store.setPrompt(threadRef, "keep me");

    markPromotedDraftThreadByRef(scopeThreadRef(threadId));

    expect(useComposerDraftStore.getState().getDraftThread(threadRef)).toBeNull();
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("keep me");
  });

  it("promotes a draft without changing another thread's draft", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    store.setPrompt(draftId, "promote me");
    store.setLandingDraftThreadId(otherDraftId, { threadId: otherThreadId });
    store.setPrompt(otherDraftId, "keep me");

    markPromotedDraftThreadByRef(scopeThreadRef(threadId));

    expect(useComposerDraftStore.getState().getDraftThread(draftId)?.promotedTo).toEqual(
      scopeThreadRef(threadId),
    );
    expect(draftByKey(draftId)?.prompt).toBe("promote me");
    expect(useComposerDraftStore.getState().getLandingDraftSession()?.threadId).toBe(otherThreadId);
    expect(draftByKey(otherDraftId)?.prompt).toBe("keep me");
  });

  it("keeps background submission pending until navigation or failure releases it", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    const ref = scopeThreadRef(threadId);
    const key = scopedThreadKey(ref);
    beginBackgroundDraftSubmissionByRef(ref);
    expect(useComposerDraftStore.getState().backgroundSubmissionThreadKeys[key]).toBe(true);
    clearBackgroundDraftSubmissionByRef(ref);
    expect(useComposerDraftStore.getState().backgroundSubmissionThreadKeys[key]).toBeUndefined();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)).not.toBeNull();
    beginBackgroundDraftSubmissionByRef(ref);
    finalizePromotedDraftThreadByRef(ref);
    expect(useComposerDraftStore.getState().backgroundSubmissionThreadKeys[key]).toBeUndefined();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)).toBeNull();
  });

  it("restores a failed draft without changing the fresh draft", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    const sentDraft = useComposerDraftStore.getState().getDraftSession(draftId)!;
    markPromotedDraftThreadByRef(scopeThreadRef(threadId));
    const freshId = DraftId.make("fresh-background-draft");
    store.setLandingDraftThreadId(freshId, { threadId: ThreadId.make("fresh-thread") });
    store.setPrompt(freshId, "new work");
    store.setDraftThreadContext(draftId, { branch: "retry-base" });
    restoreFailedDraftThread(draftId, sentDraft, ThreadId.make("retry-thread"));
    store.setPrompt(draftId, "retry work");
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toBeNull();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.threadId).toBe(
      "retry-thread",
    );
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.branch).toBe("retry-base");
    expect(draftByKey(freshId)?.prompt).toBe("new work");
    expect(draftByKey(draftId)?.prompt).toBe("retry work");
  });

  it("moves composer edits made during promotion to the canonical thread", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    markPromotedDraftThreadByRef(scopeThreadRef(threadId));
    store.setPrompt(draftId, "typed during setup");

    finalizePromotedDraftThreadByRef(scopeThreadRef(threadId));

    expect(useComposerDraftStore.getState().getLandingDraftSession()).toBeNull();
    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toBeNull();
    expect(draftByKey(draftId)).toBeUndefined();
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("typed during setup");
  });

  it("finalizes a matching materialized draft even when promotion was not pre-marked", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    store.setPrompt(draftId, "promote me");

    finalizePromotedDraftThreadByRef(scopeThreadRef(threadId));

    expect(useComposerDraftStore.getState().getLandingDraftSession()).toBeNull();
    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toBeNull();
    expect(draftByKey(draftId)).toBeUndefined();
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("promote me");
  });

  it("updates branch context on an existing draft thread", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, {
      threadId,
      branch: "main",
      worktreePath: null,
    });
    store.setDraftThreadContext(draftId, {
      branch: "feature/next",
      worktreePath: "/tmp/feature-next",
    });
    expect(useComposerDraftStore.getState().getLandingDraftSession()?.threadId).toBe(threadId);
    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
      branch: "feature/next",
      worktreePath: "/tmp/feature-next",
      envMode: "worktree",
    });
  });

  it("stores the start-from-origin choice with the draft thread", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, {
      threadId,
      envMode: "worktree",
      startFromOrigin: true,
    });

    expect(useComposerDraftStore.getState().getDraftThread(draftId)?.startFromOrigin).toBe(true);

    store.setDraftThreadContext(draftId, { startFromOrigin: false });

    expect(useComposerDraftStore.getState().getDraftThread(draftId)?.startFromOrigin).toBe(false);
  });

  it("preserves existing branch and worktree when setProjectDraftThreadId receives undefined", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, {
      threadId,
      branch: "main",
      worktreePath: "/tmp/main-worktree",
    });
    const runtimeUndefinedOptions = {
      branch: undefined,
      worktreePath: undefined,
    } as unknown as {
      branch?: string | null;
      worktreePath?: string | null;
    };
    store.setLandingDraftThreadId(draftId, runtimeUndefinedOptions);

    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
      branch: "main",
      worktreePath: "/tmp/main-worktree",
      envMode: "worktree",
    });
  });

  it("preserves worktree env mode without a worktree path", () => {
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, {
      threadId,
      branch: "feature/base",
      worktreePath: null,
      envMode: "worktree",
    });
    const runtimeUndefinedOptions = {
      branch: undefined,
      worktreePath: undefined,
      envMode: undefined,
    } as unknown as {
      branch?: string | null;
      worktreePath?: string | null;
      envMode?: "local" | "worktree";
    };
    store.setLandingDraftThreadId(draftId, runtimeUndefinedOptions);

    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
      branch: "feature/base",
      worktreePath: null,
      envMode: "worktree",
    });
  });
});

function modelReconciliationHarness(
  threadId: ThreadId,
  initialStatus: EnvironmentShellStatus = "live",
) {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  onTestFinished(() => registry.dispose());
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  const selectedThreadId = ThreadId.make("another-selected-thread");
  const thread = makeThreadFixture({
    model: { model: "acme/thinker", thinking: "medium" },
  });
  const statusAtom = Atom.make<EnvironmentShellStatus>(initialStatus);
  const threadsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([
    { ...thread, id: threadId },
    { ...thread, id: selectedThreadId },
  ]);
  const serverAtom = Atom.make<PageServerState>({
    isReady: true,
    server: { label: "Environment", httpBaseUrl: "https://example.test" },
  });
  const shells = createThreadShellAtoms({
    serverAtom,
    threadsAtom,
  });
  const selectedShell = shells.threadShellAtom({ threadId: selectedThreadId });
  onTestFinished(registry.mount(selectedShell));
  onTestFinished(
    subscribeComposerDraftModelReconciliation({
      registry,
      threadShellAtom: shells.threadShellAtom,
      threadRefsAtom: shells.threadRefsAtom,
      shellStatusAtom: statusAtom,
    }),
  );
  flush();
  return {
    flush,
    setStatus(status: EnvironmentShellStatus) {
      registry.set(statusAtom, status);
      flush();
    },
    update(
      changes: Partial<EnvironmentThreadShell> & {
        readonly status?: NonNullable<EnvironmentThreadShell["runtime"]>["status"];
      },
      status?: EnvironmentShellStatus,
    ) {
      const [first, ...rest] = registry.get(threadsAtom);
      const { status: runStatus, ...fields } = changes;
      const runtime =
        runStatus === undefined
          ? first!.runtime
          : ({ ...first!.runtime, status: runStatus } as EnvironmentThreadShell["runtime"]);
      registry.set(threadsAtom, [{ ...first!, ...fields, runtime }, ...rest]);
      if (status !== undefined) registry.set(statusAtom, status);
      flush();
      expect(registry.get(selectedShell)?.id).toBe(selectedThreadId);
    },
    model: () => registry.get(shells.threadShellAtom({ threadId }))!.model,
  };
}

describe("composerDraftStore model", () => {
  const threadId = ThreadId.make("thread-model-options");
  const threadRef = scopeThreadRef(threadId);
  const thinker: ModelChoice = { model: "acme/thinker", thinking: "high" };

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("stores a model pick in the draft, explicit only when the picker made it", () => {
    const store = useComposerDraftStore.getState();
    store.setModel(threadRef, { model: "acme/plain" });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toMatchObject({
      model: { model: "acme/plain" },
    });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelExplicit).toBeUndefined();

    store.setModel(threadRef, thinker, { explicit: true });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toMatchObject({
      model: thinker,
      modelExplicit: true,
    });
    // A seeding write takes the explicit mark away again.
    store.setModel(threadRef, thinker);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelExplicit).toBeUndefined();
  });

  it("keeps the draft's thinking when a model is picked without one, unless told not to", () => {
    const store = useComposerDraftStore.getState();
    store.setModel(threadRef, thinker);
    store.setModel(threadRef, { model: "acme/other" });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.model).toEqual({
      model: "acme/other",
      thinking: "high",
    });
    store.setModel(threadRef, { model: "acme/third" }, { replaceThinking: true });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.model).toEqual({ model: "acme/third" });
  });

  it("persists the pick and its explicit mark through storage round-trips", async () => {
    vi.useFakeTimers();
    try {
      useComposerDraftStore.getState().setModel(threadRef, thinker, { explicit: true });
      await vi.advanceTimersByTimeAsync(300);

      resetComposerDraftStore();
      await useComposerDraftStore.persist.rehydrate();
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toMatchObject({
        model: thinker,
        modelExplicit: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("sets thinking on the draft's model, or on the model shown when the draft has none", () => {
    const store = useComposerDraftStore.getState();
    store.setThinking(threadRef, "low", { model: "acme/shown" });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toMatchObject({
      model: { model: "acme/shown", thinking: "low" },
      modelExplicit: true,
    });
    store.setModel(threadRef, { model: "acme/picked" }, { replaceThinking: true });
    store.setThinking(threadRef, "high", { model: "acme/picked" });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.model).toEqual({
      model: "acme/picked",
      thinking: "high",
    });
    // Without sticky persistence, nothing is remembered for new drafts.
    expect(useComposerDraftStore.getState().stickyModel).toBeNull();
    expect(useComposerDraftStore.getState().stickyThinkingByModel).toEqual({});
  });

  it("remembers thinking per model, and on the sticky model, when asked to", () => {
    const store = useComposerDraftStore.getState();
    store.setStickyModel({ model: "acme/sticky" });
    store.setThinking(threadRef, "high", { model: "acme/thinker", persistSticky: true });
    expect(useComposerDraftStore.getState()).toMatchObject({
      stickyModel: { model: "acme/sticky", thinking: "high" },
      stickyThinkingByModel: { "acme/thinker": "high" },
    });
    store.setThinking(threadRef, "low", { model: "acme/other", persistSticky: true });
    expect(useComposerDraftStore.getState().stickyThinkingByModel).toEqual({
      "acme/thinker": "high",
      "acme/other": "low",
    });
  });

  it("starts the sticky model from the draft's model when none is remembered yet", () => {
    const store = useComposerDraftStore.getState();
    store.setModel(threadRef, { model: "acme/draft" });
    store.setThinking(threadRef, "medium", { model: "acme/draft", persistSticky: true });
    expect(useComposerDraftStore.getState().stickyModel).toEqual({
      model: "acme/draft",
      thinking: "medium",
    });
  });

  it("keeps the sticky thinking when a model is picked without one", () => {
    const store = useComposerDraftStore.getState();
    store.setStickyModel(thinker);
    store.setStickyModel({ model: "acme/next" });
    expect(useComposerDraftStore.getState().stickyModel).toEqual({
      model: "acme/next",
      thinking: "high",
    });
    store.setStickyModel(null);
    expect(useComposerDraftStore.getState().stickyModel).toEqual({
      model: "acme/next",
      thinking: "high",
    });
  });

  it("applies the sticky model to a new draft, dropping a non-explicit stale pick", () => {
    const draftId = DraftId.make("draft-sticky");
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId: ThreadId.make("thread-sticky") });
    store.setModel(draftId, { model: "acme/stale" }, { explicit: true });
    store.applyStickyState(draftId);
    expect(store.getComposerDraft(draftId)).toBeNull();

    store.setStickyModel(thinker);
    store.applyStickyState(draftId);
    expect(useComposerDraftStore.getState().getComposerDraft(draftId)).toMatchObject({
      model: thinker,
    });
    expect(
      useComposerDraftStore.getState().getComposerDraft(draftId)?.modelExplicit,
    ).toBeUndefined();
  });

  it("retains a pick matching cached state until the live shell confirms it", () => {
    const h = modelReconciliationHarness(threadId, "cached");
    const pick = h.model();
    useComposerDraftStore.getState().setModel(threadRef, pick, { explicit: true });
    h.flush();
    const before = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(before?.model).toEqual(pick);

    for (const status of ["empty", "cached"] as const) {
      h.setStatus(status);
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    }
    h.update({ model: { ...pick, model: "remote-model" } }, "live");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    h.update({ model: pick }, "cached");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    h.setStatus("live");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });

  it("drops a pick only once the thread runs that model with that thinking", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "keep this unsent follow-up");
    store.addImage(threadRef, makeImage({ id: "image", previewUrl: "blob:keep-image" }));
    store.setInteractionMode(threadRef, "plan");
    store.setModel(threadRef, thinker, { explicit: true });
    const before = draftFor(threadId)!;
    const h = modelReconciliationHarness(threadId);

    for (const model of [
      { model: "acme/thinker" },
      { model: "acme/thinker", thinking: "low" as const },
    ]) {
      h.update({ model });
      expect(draftFor(threadId)).toEqual(before);
    }
    h.update({ status: "running", model: thinker });
    expect(draftFor(threadId)).toEqual({ ...before, model: null, modelExplicit: undefined });
  });
});

describe("composerDraftStore storage of version 9", () => {
  beforeEach(async () => {
    resetComposerDraftStore();
    await useComposerDraftStore.persist.clearStorage();
  });

  afterEach(async () => {
    await useComposerDraftStore.persist.clearStorage();
  });

  // As main's store wrote it (setPrompt, setModelSelection, setProviderModelOptions with
  // persistSticky, applyStickyState, setStickyModelSelection), before drafts kept Do Code's own
  // model choice.
  const VERSION_9 = {
    state: {
      draftsByThreadKey: {
        "thread-abc": {
          prompt: "half written reply",
          attachments: [],
          modelSelectionByProvider: {
            "do-code": {
              instanceId: "do-code",
              model: "anthropic/claude-opus-4-5",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          },
          activeProvider: "do-code",
          modelSelectionExplicit: true,
        },
        "draft-1": {
          prompt: "new thread idea",
          attachments: [],
          modelSelectionByProvider: {
            "do-code": {
              instanceId: "do-code",
              model: "anthropic/claude-opus-4-5",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          },
          activeProvider: "do-code",
        },
        "thread-xyz": { prompt: "plain draft, no model", attachments: [] },
        "thread-old-provider": {
          prompt: "from Do Code's days",
          attachments: [],
          modelSelectionByProvider: {
            codex: { instanceId: "codex", model: "gpt-5.4" },
          },
          activeProvider: "codex",
          modelSelectionExplicit: true,
        },
      },
      draftThreadsByThreadKey: {
        "draft-1": {
          threadId: "thread-new",
          createdAt: "2026-11-10T10:00:00.000Z",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          envMode: "local",
          startFromOrigin: false,
          promotedTo: null,
          projectId: "scratch",
        },
      },
      landingDraftThreadKey: "draft-1",
      stickyModelSelectionByProvider: {
        "do-code": {
          instanceId: "do-code",
          model: "openai/gpt-5.1",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      },
      stickyOptionsByModelByProvider: {
        "do-code": {
          "anthropic/claude-opus-4-5": [{ id: "reasoningEffort", value: "high" }],
        },
      },
      stickyActiveProvider: "do-code",
    },
    version: 9,
  };

  it("keeps every draft and turns Do Code's model selections into model choices", async () => {
    vi.useFakeTimers();
    try {
      useComposerDraftStore.persist
        .getOptions()
        .storage?.setItem(COMPOSER_DRAFT_STORAGE_KEY, VERSION_9 as never);
      await vi.advanceTimersByTimeAsync(300);
      await useComposerDraftStore.persist.rehydrate();
    } finally {
      vi.useRealTimers();
    }
    const state = useComposerDraftStore.getState();

    expect(state.draftsByThreadKey["thread-abc"]).toMatchObject({
      prompt: "half written reply",
      model: { model: "anthropic/claude-opus-4-5", thinking: "high" },
      modelExplicit: true,
    });
    expect(state.draftsByThreadKey["draft-1"]).toMatchObject({
      prompt: "new thread idea",
      model: { model: "anthropic/claude-opus-4-5", thinking: "high" },
    });
    expect(state.draftsByThreadKey["draft-1"]?.modelExplicit).toBeUndefined();
    expect(state.draftsByThreadKey["thread-xyz"]).toMatchObject({
      prompt: "plain draft, no model",
      model: null,
    });
    // Another provider's pick (none is offered now) goes; the words stay.
    expect(state.draftsByThreadKey["thread-old-provider"]).toMatchObject({
      prompt: "from Do Code's days",
      model: null,
    });
    expect(state.draftThreadsByThreadKey["draft-1"]).toMatchObject({ threadId: "thread-new" });
    expect(state.landingDraftThreadKey).toBe("draft-1");
    expect(state.stickyModel).toEqual({ model: "openai/gpt-5.1", thinking: "high" });
    expect(state.stickyThinkingByModel).toEqual({ "anthropic/claude-opus-4-5": "high" });
  });
});

describe("composerDraftStore interaction settings", () => {
  const threadId = ThreadId.make("thread-settings");
  const threadRef = scopeThreadRef(threadId);

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("stores interaction mode overrides in the composer draft", () => {
    const store = useComposerDraftStore.getState();

    store.setInteractionMode(threadRef, "plan");

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.interactionMode).toBe("plan");
  });

  it("removes empty settings-only drafts when overrides are cleared", () => {
    const store = useComposerDraftStore.getState();

    store.setInteractionMode(threadRef, "plan");
    store.setInteractionMode(threadRef, null);

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });
});

function createMockStorage() {
  const store = new Map<string, string>();
  return {
    getItem: vi.fn((name: string) => store.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => {
      store.set(name, value);
    }),
    removeItem: vi.fn((name: string) => {
      store.delete(name);
    }),
  };
}

describe("composer draft persistence", () => {
  it("defers attachment reads and serialization until typing stops, then restores the last draft", async () => {
    await useComposerDraftStore.persist.clearStorage();
    vi.useFakeTimers();
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      resetComposerDraftStore();
      const heavyThreadId = ThreadId.make("heavy-draft");
      const typingThreadId = ThreadId.make("typing-draft");
      const heavyRef = scopeThreadRef(heavyThreadId);
      const typingRef = scopeThreadRef(typingThreadId);
      const heavyKey = scopedThreadKey(heavyRef);
      useComposerDraftStore.getState().setPrompt(heavyRef, "Keep this image");
      const attachments = [
        {
          id: "heavy-image",
          name: "image.png",
          mimeType: "image/png",
          sizeBytes: 49_152,
          dataUrl: `data:image/png;base64,${"AQID".repeat(16_384)}`,
        },
      ];
      let attachmentReads = 0;
      useComposerDraftStore.setState((state) => ({
        draftsByThreadKey: {
          ...state.draftsByThreadKey,
          [heavyKey]: {
            ...state.draftsByThreadKey[heavyKey]!,
            get persistedAttachments() {
              attachmentReads += 1;
              return attachments;
            },
          },
        },
      }));
      attachmentReads = 0;
      stringify.mockClear();

      for (let index = 1; index <= 20; index++) {
        useComposerDraftStore.getState().setPrompt(typingRef, `Draft ${index}`);
      }
      expect(attachmentReads).toBe(0);
      expect(stringify).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(300);
      expect(attachmentReads).toBe(1);
      // Once for the store's value, then once for each part it is kept as
      // (composerDraftKeeping.ts): the rest, each draft's words, the heavy draft's pictures.
      expect(stringify).toHaveBeenCalledTimes(5);

      resetComposerDraftStore();
      await useComposerDraftStore.persist.rehydrate();
      expect(draftFor(typingThreadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("Draft 20");
      expect(draftFor(heavyThreadId, TEST_ENVIRONMENT_ID)?.persistedAttachments).toEqual(
        attachments,
      );
    } finally {
      stringify.mockRestore();
      await useComposerDraftStore.persist.clearStorage();
      vi.useRealTimers();
      resetComposerDraftStore();
    }
  });
});

describe("createDeferredStorage", () => {
  const serialize = vi.fn((value: string) => `s:${value}`);

  beforeEach(() => {
    vi.useFakeTimers();
    serialize.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("delegates getItem immediately", () => {
    const base = createMockStorage();
    base.getItem.mockReturnValueOnce("value");
    const storage = createDeferredStorage(base, serialize);

    expect(storage.getItem("key")).toBe("value");
    expect(base.getItem).toHaveBeenCalledWith("key");
  });

  it("neither serializes nor writes until the debounce fires", () => {
    const base = createMockStorage();
    const storage = createDeferredStorage(base, serialize);

    storage.setItem("key", "v1");
    expect(serialize).not.toHaveBeenCalled();
    expect(base.setItem).not.toHaveBeenCalled();

    vi.advanceTimersByTime(299);
    expect(serialize).not.toHaveBeenCalled();
    expect(base.setItem).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(base.setItem).toHaveBeenCalledWith("key", "s:v1");
  });

  it("serializes and writes only the last value when setItem is called rapidly", () => {
    const base = createMockStorage();
    const storage = createDeferredStorage(base, serialize);

    storage.setItem("key", "v1");
    storage.setItem("key", "v2");
    storage.setItem("key", "v3");

    vi.advanceTimersByTime(300);
    expect(serialize).toHaveBeenCalledTimes(1);
    expect(base.setItem).toHaveBeenCalledTimes(1);
    expect(base.setItem).toHaveBeenCalledWith("key", "s:v3");
  });

  it("removeItem cancels a pending setItem write", () => {
    const base = createMockStorage();
    const storage = createDeferredStorage(base, serialize);

    storage.setItem("key", "v1");
    storage.removeItem("key");

    vi.advanceTimersByTime(300);
    expect(serialize).not.toHaveBeenCalled();
    expect(base.setItem).not.toHaveBeenCalled();
    expect(base.removeItem).toHaveBeenCalledWith("key");
  });

  it("flush serializes and writes the pending value immediately", () => {
    const base = createMockStorage();
    const storage = createDeferredStorage(base, serialize);

    storage.setItem("key", "v1");
    expect(base.setItem).not.toHaveBeenCalled();

    storage.flush();
    expect(base.setItem).toHaveBeenCalledWith("key", "s:v1");

    vi.advanceTimersByTime(300);
    expect(serialize).toHaveBeenCalledTimes(1);
    expect(base.setItem).toHaveBeenCalledTimes(1);
  });

  it("flush is a no-op when nothing is pending", () => {
    const base = createMockStorage();
    const storage = createDeferredStorage(base, serialize);

    storage.flush();
    expect(base.setItem).not.toHaveBeenCalled();
  });

  it("flush after removeItem is a no-op", () => {
    const base = createMockStorage();
    const storage = createDeferredStorage(base, serialize);

    storage.setItem("key", "v1");
    storage.removeItem("key");
    storage.flush();

    expect(base.setItem).not.toHaveBeenCalled();
  });

  it("setItem works normally after removeItem cancels a pending write", () => {
    const base = createMockStorage();
    const storage = createDeferredStorage(base, serialize);

    storage.setItem("key", "v1");
    storage.removeItem("key");
    storage.setItem("key", "v2");

    vi.advanceTimersByTime(300);
    expect(base.setItem).toHaveBeenCalledTimes(1);
    expect(base.setItem).toHaveBeenCalledWith("key", "s:v2");
  });
});

describe("composerDraftStore inline context references", () => {
  const threadId = ThreadId.make("thread-inline-context");
  const threadRef = scopeThreadRef(threadId);
  const reviewComment = {
    id: "rc-1",
    sectionId: "file:a/b.ts",
    sectionTitle: "File comment",
    filePath: "a/b.ts",
    startIndex: 3,
    endIndex: 3,
    rangeLabel: "L4",
    text: "Why?",
    diff: "const x = 1;",
  };
  const reviewLink = "[b.ts L4](do-code-context://v1/review-comment/review-comment_rc-1)";
  const annotation = {
    id: "ann-1",
    pageUrl: "http://localhost:3000/",
    pageTitle: "Home",
    comment: "Bigger",
    elements: [],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const annotationLink =
    "[Bigger](do-code-context://v1/preview-annotation/preview-annotation_ann-1)";

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("appends a link when a review comment is added and strips it on removal", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "look");
    store.addReviewComment(threadRef, reviewComment);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`look ${reviewLink} `);
    store.addReviewComment(threadRef, { ...reviewComment, text: "edited" });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`look ${reviewLink} `);
    store.removeReviewComment(threadRef, "rc-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("look");
  });

  it("can add another reference while upserting one backing review record", () => {
    const store = useComposerDraftStore.getState();
    store.addReviewComment(threadRef, reviewComment);
    const insertionHandler = vi.fn(() => true);
    store.setContextInsertionHandler(threadRef, insertionHandler);
    store.addReviewComment(
      threadRef,
      { ...reviewComment, text: "edited" },
      {
        allowDuplicateReference: true,
        insertAtCaret: false,
      },
    );

    expect(insertionHandler).not.toHaveBeenCalled();
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`${reviewLink} ${reviewLink} `);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.reviewComments).toEqual([
      { ...reviewComment, text: "edited" },
    ]);
  });

  it("keeps bulk-set review records and their inline references in sync", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "Explain this pull request.");
    store.setReviewComments(threadRef, [reviewComment]);

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(
      `Explain this pull request. ${reviewLink} `,
    );
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.reviewComments).toEqual([reviewComment]);

    store.setReviewComments(threadRef, []);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("Explain this pull request.");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.reviewComments).toEqual([]);
  });

  it("hands new review comments to a registered caret handler instead of appending", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "look");
    const seen: string[] = [];
    store.setContextInsertionHandler(threadRef, (references) => {
      seen.push(...references.map((reference) => reference.contextId));
      return true;
    });
    store.addReviewComment(threadRef, reviewComment);
    expect(seen).toEqual(["review-comment_rc-1"]);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("look");
    store.setContextInsertionHandler(threadRef, null);
    store.addReviewComment(threadRef, { ...reviewComment, id: "rc-2" });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(
      "look [b.ts L4](do-code-context://v1/review-comment/review-comment_rc-2) ",
    );
  });

  it("does not overwrite a prompt update made by the caret handler", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "before after");
    store.setContextInsertionHandler(threadRef, (references) => {
      const reference = references[0];
      if (!reference) return false;
      useComposerDraftStore
        .getState()
        .setPrompt(
          threadRef,
          `before [${reference.label}](do-code-context://v1/${reference.kind}/${reference.contextId}) after`,
        );
      return true;
    });

    store.addReviewComment(threadRef, reviewComment);

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`before ${reviewLink} after`);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.reviewComments).toEqual([reviewComment]);
    store.setContextInsertionHandler(threadRef, null);
  });

  it("appends a link when a preview annotation is added and strips it on removal", () => {
    const store = useComposerDraftStore.getState();
    store.addPreviewAnnotation(threadRef, annotation);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`${annotationLink} `);
    store.removePreviewAnnotation(threadRef, "ann-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });

  it("keeps bulk-set preview annotations and their inline references in sync", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "Explain this preview.");
    store.setPreviewAnnotations(threadRef, [annotation]);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(
      `Explain this preview. ${annotationLink} `,
    );
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.previewAnnotations).toEqual([annotation]);

    const edited = { ...annotation, comment: "Updated comment" };
    store.setPreviewAnnotations(threadRef, [edited]);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(
      `Explain this preview. ${annotationLink} `,
    );
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.previewAnnotations).toEqual([edited]);

    store.setPreviewAnnotations(threadRef, []);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("Explain this preview.");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.previewAnnotations).toEqual([]);
  });

  it("removes an annotation-only draft when bulk-cleared", () => {
    const store = useComposerDraftStore.getState();
    store.setPreviewAnnotations(threadRef, [annotation]);
    store.setPreviewAnnotations(threadRef, []);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });

  it("keeps links for retained context when clearing text and attachments", () => {
    const store = useComposerDraftStore.getState();
    store.addReviewComment(threadRef, reviewComment);
    store.addPreviewAnnotation(threadRef, annotation);
    store.clearComposerPromptAndImages(threadRef);
    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.prompt).toContain(reviewLink);
    expect(draft?.prompt).toContain(annotationLink);
    expect(draft?.reviewComments).toEqual([reviewComment]);
    expect(draft?.previewAnnotations).toEqual([annotation]);
  });

  it("rehydrates annotation-only drafts with their references", () => {
    const merged = useComposerDraftStore.persist.getOptions().merge!(
      {
        draftsByThreadKey: {
          [threadKeyFor(threadId)]: {
            prompt: "",
            attachments: [],
            previewAnnotations: [annotation],
          },
        },
      },
      useComposerDraftStore.getInitialState(),
    );
    expect(merged.draftsByThreadKey[threadKeyFor(threadId)]?.previewAnnotations).toEqual([
      annotation,
    ]);
    expect(merged.draftsByThreadKey[threadKeyFor(threadId)]?.prompt).toContain(annotationLink);
  });

  it("adds links for persisted review comments that predate references", () => {
    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const mergedState = persistApi.getOptions().merge(
      {
        draftsByThreadId: {
          [threadId]: {
            prompt: "old draft",
            attachments: [],
            reviewComments: [reviewComment],
          },
        },
        draftThreadsByThreadId: {},
        projectDraftThreadIdByProjectKey: {},
      },
      useComposerDraftStore.getInitialState(),
    );
    expect(mergedState.draftsByThreadKey[threadKeyFor(threadId)]?.prompt).toBe(
      `old draft ${reviewLink} `,
    );
  });
});

describe("composerDraftStore attachment references", () => {
  const threadId = ThreadId.make("thread-attachment-refs");
  const threadRef = scopeThreadRef(threadId);
  const fileLink = "[notes.txt](do-code-context://v1/file/file_file-1)";
  const imageLink = "[shot.png](do-code-context://v1/image/image_img-1)";

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("reports which attachments it accepted so only those get chips", () => {
    const store = useComposerDraftStore.getState();
    const file = {
      type: "file" as const,
      id: "file-1",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 3,
      file: null,
      uploadedAttachmentId: "p",
    };
    expect(store.addFiles(threadRef, [file])).toEqual(["file-1"]);
    expect(store.addFiles(threadRef, [{ ...file, id: "file-2" }])).toEqual([]);
    const image = makeImage({ id: "img-1", previewUrl: "blob:img-1", name: "shot.png" });
    expect(store.addImages(threadRef, [image])).toEqual(["img-1"]);
    expect(
      store.addImages(threadRef, [
        makeImage({ id: "img-2", previewUrl: "blob:img-2", name: "shot.png" }),
      ]),
    ).toEqual([]);
  });

  it("strips references when an image or file is removed", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, `see ${imageLink} and ${fileLink} ok`);
    store.addImages(threadRef, [
      makeImage({ id: "img-1", previewUrl: "blob:img-1", name: "shot.png" }),
    ]);
    store.addFiles(threadRef, [
      {
        type: "file",
        id: "file-1",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
        file: null,
        uploadedAttachmentId: "pending-1",
      },
    ]);
    store.removeImage(threadRef, "img-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`see and ${fileLink} ok`);
    store.removeFile(threadRef, "file-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("see and ok");
  });

  it("moves a needs-reattach marker's chip to the re-picked file", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "see [notes.txt](do-code-context://v1/file/file_marker-1) ok");
    store.addFiles(threadRef, [
      {
        type: "file",
        id: "marker-1",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
        file: null,
      },
    ]);
    const acceptedIds = store.addFiles(threadRef, [
      {
        type: "file",
        id: "fresh-1",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
        file: new File(["abc"], "notes.txt", { type: "text/plain" }),
      },
    ]);
    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(acceptedIds).toEqual([]);
    expect(draft?.files.map((file) => file.id)).toEqual(["fresh-1"]);
    expect(draft?.prompt).toBe("see [notes.txt](do-code-context://v1/file/file_fresh-1) ok");
  });

  it("restores a file-only draft with a reference and preserves it through prompt edits", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(
      threadRef,
      [
        {
          type: "file",
          id: "restored",
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 3,
          file: null,
          uploadedAttachmentId: "uploaded",
        },
      ],
      { appendReference: true },
    );
    const restored = draftFor(threadId, TEST_ENVIRONMENT_ID)!;
    expect(restored.prompt).toBe("[notes.txt](do-code-context://v1/file/file_restored) ");
    store.setPrompt(threadRef, `${restored.prompt}explain this`);
    const edited = draftFor(threadId, TEST_ENVIRONMENT_ID)!;
    expect(edited.files.map((file) => file.id)).toEqual(["restored"]);
    expect(edited.prompt).toContain("do-code-context://v1/file/file_restored");
  });

  it.each(["old.file:1", "file-1"])(
    "rewrites persisted attachment references before removal: %s",
    (id) => {
      const merged = useComposerDraftStore.persist.getOptions().merge!(
        {
          draftsByThreadKey: {
            [threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]: {
              prompt: `before [notes.txt](do-code-context://v1/file/${id}) after`,
              attachments: [],
              files: [{ id, name: "notes.txt", mimeType: "text/plain", sizeBytes: 3 }],
            },
          },
        },
        useComposerDraftStore.getInitialState(),
      );
      useComposerDraftStore.setState(merged);
      const draft = draftFor(threadId, TEST_ENVIRONMENT_ID)!;
      expect(draft.prompt.match(/do-code-context:/g)).toHaveLength(1);
      expect(draft.prompt).not.toContain(`/file/${id})`);
      useComposerDraftStore.getState().removeFile(threadRef, id);
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("before after");
    },
  );

  it.each(["", "Fix this"])("migrates saved element context with prompt %j", (prompt) => {
    const element = {
      id: "old-element",
      threadId,
      pickedAt: "2026-01-01T00:00:00Z",
      pageUrl: "https://example.com",
      pageTitle: "Example",
      tagName: "button",
      selector: "#save",
      htmlPreview: "<button>Save</button>",
      componentName: "SaveButton",
      source: null,
      styles: "color: red;",
    };
    const merged = useComposerDraftStore.persist.getOptions().merge!(
      {
        draftsByThreadKey: {
          [threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]: {
            prompt,
            attachments: [],
            elementContexts: [element],
          },
        },
      },
      useComposerDraftStore.getInitialState(),
    );
    const draft = merged.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]!;
    expect(draft.previewAnnotations[0]?.elements[0]?.element).toMatchObject({
      htmlPreview: element.htmlPreview,
      styles: element.styles,
      selector: element.selector,
    });
    expect(draft.prompt).toContain("do-code-context://v1/preview-annotation/");
    expect(draft.prompt).toContain(prompt);
  });

  it("appends chips for persisted files that predate references", () => {
    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const mergedState = persistApi.getOptions().merge(
      {
        draftsByThreadId: {
          [threadId]: {
            prompt: "old",
            attachments: [],
            files: [{ id: "file-1", name: "notes.txt", mimeType: "text/plain", sizeBytes: 3 }],
          },
        },
        draftThreadsByThreadId: {},
        projectDraftThreadIdByProjectKey: {},
      },
      useComposerDraftStore.getInitialState(),
    );
    expect(mergedState.draftsByThreadKey[threadKeyFor(threadId)]?.prompt).toBe(`old ${fileLink} `);
  });

  it("migrates legacy image references without doubling their image marker", () => {
    const merged = useComposerDraftStore.persist.getOptions().merge!(
      {
        draftsByThreadKey: {
          [threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]: {
            prompt: "see ![shot.png](do-code-context://v1/image/img-1) after",
            attachments: [
              {
                id: "img-1",
                name: "shot.png",
                mimeType: "image/png",
                sizeBytes: 1,
                dataUrl: "data:image/png;base64,YQ==",
              },
            ],
          },
        },
      },
      useComposerDraftStore.getInitialState(),
    );
    expect(merged.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.prompt).toBe(
      "see ![shot.png](do-code-context://v1/image/image_img-1) after",
    );
  });

  it("preserves canonical references when another producer ID matches their namespace", () => {
    const prompt =
      "![x.png](do-code-context://v1/image/image_x) ![image_x.png](do-code-context://v1/image/image_image_x)";
    const merged = useComposerDraftStore.persist.getOptions().merge!(
      {
        draftsByThreadKey: {
          [threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]: {
            prompt,
            attachments: ["x", "image_x"].map((id) => ({
              id,
              name: `${id}.png`,
              mimeType: "image/png",
              sizeBytes: 1,
              dataUrl: "data:image/png;base64,YQ==",
            })),
          },
        },
      },
      useComposerDraftStore.getInitialState(),
    );
    expect(merged.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.prompt).toBe(
      prompt,
    );
  });
});

describe("composerDraftStore legacy environment keys", () => {
  beforeEach(resetComposerDraftStore);
  afterEach(() => {
    removeLocalStorageItem(COMPOSER_DRAFT_STORAGE_KEY);
    resetComposerDraftStore();
  });

  it("reads a draft kept under its thread's old `<environment>:<thread>` key", () => {
    const threadId = ThreadId.make("thread-legacy-key");
    const persisted = {
      draftsByThreadKey: {
        [`do-code-0e51a7f5-6098-44e5-b8df-91d9e71562f2:${threadId}`]: {
          prompt: "kept across",
          attachments: [],
        },
      },
      draftThreadsByThreadKey: {},
      landingDraftThreadKey: null,
    };
    const merge = useComposerDraftStore.persist.getOptions().merge!;
    useComposerDraftStore.setState(merge(persisted, useComposerDraftStore.getState()));
    expect(draftFor(threadId)?.prompt).toBe("kept across");
  });
});

describe("composerDraftStore drafts saved by earlier builds", () => {
  const draftId = DraftId.make("draft-saved-earlier");
  const threadId = ThreadId.make("thread-saved-earlier");
  // What the previous build kept: a new thread's draft with the workspace's project id.
  const savedDraftThread = {
    threadId,
    projectId: "scratch",
    createdAt: "2026-10-01T00:00:00.000Z",
    interactionMode: "default",
    branch: "feature/kept",
    worktreePath: null,
    envMode: "local",
    startFromOrigin: false,
    promotedTo: null,
  };

  beforeEach(resetComposerDraftStore);
  afterEach(async () => {
    vi.useRealTimers();
    await useComposerDraftStore.persist.clearStorage();
    resetComposerDraftStore();
  });

  const storage = () => useComposerDraftStore.persist.getOptions().storage!;
  const saved = () =>
    storage().getItem(COMPOSER_DRAFT_STORAGE_KEY) as {
      state: {
        draftThreadsByThreadKey: Record<
          string,
          { projectId?: string; promotedTo?: { threadId: string } | null }
        >;
      };
    } | null;
  const draftText = (key: string) =>
    useComposerDraftStore.getState().getComposerDraft(key as DraftId)?.prompt;

  async function loadSaved(state: unknown, version = 9) {
    vi.useFakeTimers();
    storage().setItem(COMPOSER_DRAFT_STORAGE_KEY, { state, version } as never);
    await vi.advanceTimersByTimeAsync(300);
    resetComposerDraftStore();
    await useComposerDraftStore.persist.rehydrate();
    return useComposerDraftStore.getState();
  }

  it("loads an unsent new-thread draft kept with its project id, as the draft a new thread opens", async () => {
    const state = await loadSaved({
      draftsByThreadKey: { [draftId]: { prompt: "not sent yet", attachments: [] } },
      draftThreadsByThreadKey: { [draftId]: savedDraftThread },
      landingDraftThreadKey: draftId,
    });
    expect(state.landingDraftThreadKey).toBe(draftId);
    expect(state.getLandingDraftSession()).toMatchObject({
      draftId,
      threadId,
      branch: "feature/kept",
    });
    expect(state.getLandingDraftSession()).not.toHaveProperty("projectId");
    expect(draftText(draftId)).toBe("not sent yet");
  });

  it("loads drafts kept under `do-code-<uuid>:` and `primary:` keys under their ids", async () => {
    const serverThread = ThreadId.make("thread-kept-under-environment");
    const otherThread = ThreadId.make("thread-kept-under-primary");
    const state = await loadSaved({
      draftsByThreadKey: {
        [`do-code-0e51a7f5-6098-44e5-b8df-91d9e71562f2:${serverThread}`]: {
          prompt: "from the old key",
          attachments: [],
        },
        [`primary:${otherThread}`]: { prompt: "from the primary key", attachments: [] },
        [`primary:${draftId}`]: { prompt: "the draft's text", attachments: [] },
      },
      draftThreadsByThreadKey: { [`primary:${draftId}`]: savedDraftThread },
      landingDraftThreadKey: `primary:${draftId}`,
    });
    expect(draftFor(serverThread)?.prompt).toBe("from the old key");
    expect(draftFor(otherThread)?.prompt).toBe("from the primary key");
    expect(draftText(draftId)).toBe("the draft's text");
    expect(state.landingDraftThreadKey).toBe(draftId);
    expect(state.getLandingDraftSession()?.threadId).toBe(threadId);
  });

  it("loads a draft thread kept without a project id", async () => {
    const { projectId: _projectId, ...withoutProject } = savedDraftThread;
    const state = await loadSaved({
      draftsByThreadKey: { [draftId]: { prompt: "no project", attachments: [] } },
      draftThreadsByThreadKey: { [draftId]: withoutProject },
      landingDraftThreadKey: draftId,
    });
    expect(state.getLandingDraftSession()?.threadId).toBe(threadId);
    expect(draftText(draftId)).toBe("no project");
  });

  it("still writes the project id the previous build requires", async () => {
    vi.useFakeTimers();
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    store.setPrompt(draftId, "for an older tab");
    await vi.advanceTimersByTimeAsync(300);
    expect(saved()?.state.draftThreadsByThreadKey[draftId]?.projectId).toBe("scratch");
  });

  it("writes a sent draft at once, so a tab opening a new thread does not reuse it", async () => {
    vi.useFakeTimers();
    const store = useComposerDraftStore.getState();
    store.setLandingDraftThreadId(draftId, { threadId });
    store.setPrompt(draftId, "sent from this tab");
    await vi.advanceTimersByTimeAsync(300);
    store.setPrompt(draftId, "");
    markPromotedDraftThreadByRef(scopeThreadRef(threadId));
    // No time passes: another tab loading now must read the promotion.
    expect(saved()?.state.draftThreadsByThreadKey[draftId]?.promotedTo?.threadId).toBe(threadId);
  });
});

it("keeps quotes, comments, and source IDs through persistence and removes them on clear", async () => {
  await useComposerDraftStore.persist.clearStorage();
  vi.useFakeTimers();
  try {
    const threadId = ThreadId.make("citation-draft");
    const threadRef = scopeThreadRef(threadId);
    const citation = {
      version: 1 as const,
      threadId: ThreadId.make("source-thread"),
      messageId: MessageId.make("source-message"),
      text: "Preserve the selected text after reload.",
      comment: "Why is this important?\nPlease show an example.",
      start: 12,
      end: 52,
      prefix: "Before. ",
      suffix: " After.",
    };
    const prompt = `Explain ${serializeAssistantCitation(citation)} further.`;
    useComposerDraftStore.getState().setPrompt(threadRef, prompt);
    await vi.advanceTimersByTimeAsync(300);
    resetComposerDraftStore();
    await useComposerDraftStore.persist.rehydrate();
    const restored = draftFor(threadId)?.prompt ?? "";
    expect(restored).toBe(prompt);
    expect(collectAssistantCitations(restored).map((entry) => entry.citation)).toEqual([citation]);
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    expect(collectAssistantCitations(draftFor(threadId)?.prompt ?? "")).toEqual([]);
  } finally {
    await useComposerDraftStore.persist.clearStorage();
    vi.useRealTimers();
  }
});
