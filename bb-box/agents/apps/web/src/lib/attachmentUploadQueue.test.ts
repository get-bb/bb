import { EnvironmentId } from "@bb-box/agents-shared/types";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { fileContextReference } from "./composerContextRecords";
import { formatInlineContextReference } from "./composerContextReferences";

import {
  composerFileNeedsReattach,
  DraftId,
  partializeComposerDraftStoreState,
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
} from "../composerDraftStore";

const mocks = vi.hoisted(() => ({
  createAssetUrl: vi.fn(),
  createUploadUrl: Symbol("create-upload-url"),
  executeAtomQuery: vi.fn(),
  removeUpload: Symbol("remove-upload"),
  runAtomCommand: vi.fn(),
  readEnvironmentScope: vi.fn(),
  readPreparedConnection: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("../toasts", () => ({ toastManager: { add: mocks.toast } }));

vi.mock("~/model/state/atomCommand", () => ({
  executeAtomQuery: mocks.executeAtomQuery,
  runAtomCommand: mocks.runAtomCommand,
  squashAtomCommandFailure: (result: { readonly error: unknown }) =>
    result.error,
}));

vi.mock("../rpc/atomRegistry", async () => {
  const { AtomRegistry } = await import("effect/reactivity");
  return { appAtomRegistry: AtomRegistry.make() };
});

vi.mock("../state/connection", () => ({
  get connectionStateAtom() {
    return connectionStates;
  },
}));

vi.mock("../state/pages", () => ({
  pageLink: mocks.createAssetUrl,
  isPageMissing: (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "PageMissing",
}));

// The page's uploads, said to `runAtomCommand` as the commands they were, so each test reads
// which place was asked for and which upload was let go of.
vi.mock("../state/uploads", () => ({
  placeUpload: (upload: unknown) =>
    mocks
      .runAtomCommand({}, mocks.createUploadUrl, upload, {
        reportFailure: false,
      })
      .then(
        (result: {
          readonly _tag: string;
          readonly error?: unknown;
          readonly value: {
            readonly attachmentId: string;
            readonly relativeUrl: string;
          };
        }) => {
          if (result._tag !== "Success") throw result.error;
          return {
            id: result.value.attachmentId,
            url: result.value.relativeUrl,
            expiresAt: 1,
          };
        },
      ),
  deleteUpload: (attachmentId: string) => {
    void mocks.runAtomCommand(
      {},
      mocks.removeUpload,
      { attachmentId },
      { reportFailure: false, reportDefect: false },
    );
  },
}));

vi.mock("../state/session", () => ({
  readEnvironmentScope: mocks.readEnvironmentScope,
  readPreparedConnection: mocks.readPreparedConnection,
}));

import { CallError } from "@bb-box/agents-client/page";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  readAttachmentUpload,
  releaseAttachmentUpload,
  releaseDraftAttachment,
  releaseDraftAttachments,
  releasePersistedAttachmentUpload,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "./attachmentUploadQueue";

const TEST_SERVER_ID = EnvironmentId.make("primary");

/** One step of the queue: a place is asked for and answered (two microtasks). */
async function tick() {
  await Promise.resolve();
  await Promise.resolve();
}

type ProgressListener = (event: {
  readonly lengthComputable: boolean;
  readonly loaded: number;
  readonly total: number;
}) => void;

class TestXmlHttpRequest {
  static requests: TestXmlHttpRequest[] = [];

  status = 0;
  responseText = "";
  timeout = 0;
  method: string | null = null;
  url: string | null = null;
  readonly headers = new Map<string, string>();
  readonly listeners = new Map<string, () => void>();
  progressListener: ProgressListener | null = null;

  readonly upload = {
    addEventListener: (_event: string, listener: ProgressListener) => {
      this.progressListener = listener;
    },
  };

  constructor() {
    TestXmlHttpRequest.requests.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers.set(name, value);
  }

  addEventListener(event: string, listener: () => void): void {
    this.listeners.set(event, listener);
  }

  send(): void {}

  abort(): void {
    this.listeners.get("abort")?.();
  }

  progress(loaded: number, total: number): void {
    this.progressListener?.({ lengthComputable: true, loaded, total });
  }

  complete(status = 204, text = ""): void {
    this.status = status;
    this.responseText = text;
    this.listeners.get("load")?.();
  }
}

const firstEnvironment = EnvironmentId.make("environment-1");

function makeImage(id: string): ComposerImageAttachment {
  const file = new File([new Uint8Array([1, 2, 3])], `${id}.png`, {
    type: "image/png",
  });
  return {
    type: "image",
    id,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl: `blob:${id}`,
    file,
  };
}

function makeFile(id: string): ComposerFileAttachment {
  const file = new File([new Uint8Array([1, 2, 3])], `${id}.pdf`, {
    type: "application/pdf",
  });
  return {
    type: "file",
    id,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    file,
  };
}

const connectionStates = Atom.make({ phase: "connected" });

function setConnected(_environmentId: EnvironmentId, connected: boolean) {
  appAtomRegistry.set(connectionStates, {
    phase: connected ? "connected" : "backoff",
  });
}

describe("attachmentUploadQueue", () => {
  beforeEach(() => {
    setConnected(firstEnvironment, true);
    TestXmlHttpRequest.requests = [];
    mocks.createAssetUrl.mockReset();
    mocks.createAssetUrl.mockImplementation((target: unknown) => target);
    mocks.executeAtomQuery.mockReset();
    mocks.executeAtomQuery.mockResolvedValue({ _tag: "Success", value: {} });
    mocks.runAtomCommand.mockReset();
    mocks.readEnvironmentScope.mockReset().mockReturnValue(true);
    mocks.readPreparedConnection.mockReset();
    mocks.readPreparedConnection.mockReturnValue({
      httpBaseUrl: "https://environment.test/",
    });
    mocks.runAtomCommand.mockImplementation(
      async (
        _registry: unknown,
        command: unknown,
        target: { readonly name?: string },
      ) => {
        if (command === mocks.createUploadUrl) {
          const attachmentId = `pending-${TEST_SERVER_ID}-${target.name}`;
          return {
            _tag: "Success",
            value: {
              attachmentId,
              relativeUrl: `/api/attachments/upload/${attachmentId}`,
              expiresAt: 1,
            },
          };
        }
        return { _tag: "Success", value: undefined };
      },
    );
    vi.stubGlobal("XMLHttpRequest", TestXmlHttpRequest);
  });

  afterEach(() => {
    for (const imageId of Object.keys(
      useAttachmentUploadStore.getState().uploadsByImageId,
    )) {
      releaseAttachmentUpload(imageId);
    }
    vi.unstubAllGlobals();
  });

  it.each([false, true])(
    "retries a failed file once after reconnect, including a late HTTP failure: %s",
    async (lateFailure) => {
      const image = makeFile("reconnect");
      startAttachmentUpload({ image });
      await tick();
      const firstSettled = awaitAttachmentUploads([image.id]);
      setConnected(firstEnvironment, false);
      if (lateFailure) setConnected(firstEnvironment, true);
      TestXmlHttpRequest.requests[0]!.complete(503);
      await firstSettled;
      if (!lateFailure) setConnected(firstEnvironment, true);
      await tick();
      await tick();
      expect(TestXmlHttpRequest.requests).toHaveLength(2);
      const retrySettled = awaitAttachmentUploads([image.id]);
      TestXmlHttpRequest.requests[1]!.complete(503);
      await retrySettled;
      setConnected(firstEnvironment, true);
      await tick();
      expect(TestXmlHttpRequest.requests).toHaveLength(2);
      expect(readAttachmentUpload(image.id)?.status).toBe("failed");

      setConnected(firstEnvironment, false);
      setConnected(firstEnvironment, true);
      await tick();
      await tick();
      const finalSettled = awaitAttachmentUploads([image.id]);
      TestXmlHttpRequest.requests[2]!.complete();
      await finalSettled;
      expect(getUploadedAttachments({ images: [image] })).not.toBeNull();
      setConnected(firstEnvironment, false);
      setConnected(firstEnvironment, true);
      await tick();
      expect(TestXmlHttpRequest.requests).toHaveLength(3);
    },
  );

  it("does not retry for another environment or after the attachment is removed", async () => {
    const image = makeFile("removed");
    startAttachmentUpload({ image });
    await tick();
    const settled = awaitAttachmentUploads([image.id]);
    TestXmlHttpRequest.requests[0]!.complete(503);
    await settled;
    await tick();
    expect(TestXmlHttpRequest.requests).toHaveLength(1);
    setConnected(firstEnvironment, false);
    setConnected(firstEnvironment, true);
    releaseAttachmentUpload(image.id);
    await tick();
    expect(TestXmlHttpRequest.requests).toHaveLength(1);
    expect(readAttachmentUpload(image.id)).toBeUndefined();
  });

  it("does not transfer bytes or retry when access is revoked while minting an upload", async () => {
    const image = makeImage("revoke-before-bytes");
    let finishMint: (() => void) | undefined;
    mocks.runAtomCommand.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishMint = () =>
            resolve({
              _tag: "Success",
              value: {
                attachmentId: "pending-revoked",
                relativeUrl: "/api/attachments/upload/pending-revoked",
                expiresAt: 1,
              },
            });
        }),
    );
    startAttachmentUpload({ image });
    const settled = awaitAttachmentUploads([image.id]);
    mocks.readEnvironmentScope.mockReturnValue(false);
    finishMint!();
    await settled;

    expect(TestXmlHttpRequest.requests).toHaveLength(0);
    expect(readAttachmentUpload(image.id)).toMatchObject({
      status: "failed",
      reason: "This connection cannot upload attachments.",
      attachmentId: "pending-revoked",
    });
    retryAttachmentUpload({ image });
    expect(readAttachmentUpload(image.id)?.status).toBe("failed");
    releaseAttachmentUpload(image.id);
    expect(readAttachmentUpload(image.id)).toBeUndefined();
    expect(mocks.runAtomCommand).toHaveBeenCalledTimes(1);
  });

  it("does not mint queued uploads after access is revoked", async () => {
    const images = Array.from({ length: 4 }, (_, index) =>
      makeImage(`queued-${index}`),
    );
    for (const image of images) {
      startAttachmentUpload({ image });
    }
    await tick();
    expect(TestXmlHttpRequest.requests).toHaveLength(3);
    const settled = awaitAttachmentUploads(images.map((image) => image.id));
    mocks.readEnvironmentScope.mockReturnValue(false);
    for (const request of TestXmlHttpRequest.requests) {
      request.complete();
    }
    await settled;

    expect(mocks.runAtomCommand).toHaveBeenCalledTimes(3);
    expect(TestXmlHttpRequest.requests).toHaveLength(3);
    expect(readAttachmentUpload(images[3]!.id)).toMatchObject({
      status: "failed",
      reason: "This connection cannot upload attachments.",
    });
  });

  it("uploads images immediately and sends attachment references", async () => {
    const image = {
      ...makeImage("image-1"),
      source: {
        kind: "snap-shot" as const,
        capturedAt: "2026-08-24T11:00:00.000Z",
        appName: "Terminal",
        windowTitle: "Tests",
      },
    };
    startAttachmentUpload({ image });
    await tick();

    const request = TestXmlHttpRequest.requests[0]!;
    expect(request.method).toBe("POST");
    expect(request.url).toBe(
      "https://environment.test/api/attachments/upload/pending-primary-image-1.png",
    );
    request.progress(1, 3);
    expect(readAttachmentUpload(image.id)).toMatchObject({
      status: "uploading",
      progress: 1 / 3,
    });

    const settled = awaitAttachmentUploads([image.id]);
    request.complete();
    await settled;

    expect(getUploadedAttachments({ images: [image] })).toEqual([
      {
        type: "image",
        id: "pending-primary-image-1.png",
        name: "image-1.png",
        mimeType: "image/png",
        sizeBytes: 3,
        source: {
          kind: "snap-shot",
          capturedAt: "2026-08-24T11:00:00.000Z",
          appName: "Terminal",
          windowTitle: "Tests",
        },
      },
    ]);

    releaseDraftAttachments([image]);
    expect(readAttachmentUpload(image.id)).toBeUndefined();
    expect(mocks.runAtomCommand).toHaveBeenCalledWith(
      expect.anything(),
      mocks.removeUpload,
      { attachmentId: "pending-primary-image-1.png" },
      expect.anything(),
    );
  });

  it("uploads generic files and sends file attachment references", async () => {
    const file = {
      ...makeFile("report"),
      source: { _tag: "pasted-text" as const },
    };
    startAttachmentUpload({ image: file });
    await tick();

    expect(mocks.runAtomCommand).toHaveBeenCalledWith(
      expect.anything(),
      mocks.createUploadUrl,
      {
        type: "file",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 3,
      },
      expect.anything(),
    );

    const settled = awaitAttachmentUploads([file.id]);
    TestXmlHttpRequest.requests[0]!.complete();
    await settled;

    expect(getUploadedAttachments({ images: [file] })).toEqual([
      {
        type: "file",
        id: "pending-primary-report.pdf",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 3,
        source: { _tag: "pasted-text" },
      },
    ]);
  });

  it("uses the fallback MIME type for both the upload claim and request header", async () => {
    const bytes = new File([new Uint8Array([1, 2, 3])], "unknown.bin");
    const file: ComposerFileAttachment = {
      type: "file",
      id: "file-without-browser-mime",
      name: bytes.name,
      mimeType: "application/octet-stream",
      sizeBytes: bytes.size,
      file: bytes,
    };

    startAttachmentUpload({ image: file });
    await tick();

    expect(mocks.runAtomCommand).toHaveBeenCalledWith(
      expect.anything(),
      mocks.createUploadUrl,
      {
        type: "file",
        name: "unknown.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 3,
      },
      expect.anything(),
    );
    expect(TestXmlHttpRequest.requests[0]?.headers.get("Content-Type")).toBe(
      "application/octet-stream",
    );

    const settled = awaitAttachmentUploads([file.id]);
    TestXmlHttpRequest.requests[0]!.complete();
    await settled;
  });

  it("persists a background completion's ids to the draft with no composer mounted", async () => {
    const draftId = DraftId.make("draft-background-upload");
    const file = makeFile("background");
    const draftStore = useComposerDraftStore.getState();
    draftStore.addFiles(draftId, [file]);
    try {
      startAttachmentUpload({
        image: file,
        draftTarget: draftId,
      });
      await tick();

      const settled = awaitAttachmentUploads([file.id]);
      TestXmlHttpRequest.requests[0]!.complete();
      await settled;

      expect(
        useComposerDraftStore.getState().getComposerDraft(draftId)?.files,
      ).toMatchObject([
        {
          id: file.id,
          uploadedAttachmentId: "pending-primary-background.pdf",
        },
      ]);
    } finally {
      useComposerDraftStore.getState().clearComposerContent(draftId);
    }
  });

  it("persists a retried question upload without a mounted composer", async () => {
    const draftId = DraftId.make("question-retry-upload");
    const file = makeFile("question-retry");
    const store = useComposerDraftStore.getState();
    store.addFiles(draftId, [file]);
    try {
      startAttachmentUpload({ image: file, draftTarget: draftId });
      await tick();
      let settled = awaitAttachmentUploads([file.id]);
      TestXmlHttpRequest.requests[0]!.complete(500);
      await settled;
      expect(
        store.getComposerDraft(draftId)?.files[0]?.uploadedAttachmentId,
      ).toBeUndefined();
      retryAttachmentUpload({ image: file, draftTarget: draftId });
      await tick();
      settled = awaitAttachmentUploads([file.id]);
      TestXmlHttpRequest.requests[1]!.complete();
      await settled;
      expect(store.getComposerDraft(draftId)?.files[0]).toMatchObject({
        uploadedAttachmentId: "pending-primary-question-retry.pdf",
      });
    } finally {
      store.clearComposerContent(draftId);
    }
  });

  it("verifies an uploaded file reference before restoring it", async () => {
    const file: ComposerFileAttachment = {
      ...makeFile("restored"),
      file: null,
      uploadedAttachmentId: "pending-restored-pdf",
    };

    startAttachmentUpload({ image: file });
    await awaitAttachmentUploads([file.id]);

    expect(readAttachmentUpload(file.id)).toEqual({
      status: "ready",
      attachmentId: "pending-restored-pdf",
    });
    expect(mocks.createAssetUrl).toHaveBeenCalledWith({
      resource: { _tag: "attachment", attachmentId: "pending-restored-pdf" },
    });
    expect(TestXmlHttpRequest.requests).toHaveLength(0);
  });

  it("turns an expired persisted file into a marker that a re-pick can replace", async () => {
    const draftId = DraftId.make("draft-expired-upload");
    const file: ComposerFileAttachment = {
      ...makeFile("expired"),
      file: null,
      uploadedAttachmentId: "pending-expired-pdf",
    };
    mocks.executeAtomQuery.mockResolvedValueOnce({
      _tag: "Failure",
      error: { _tag: "PageMissing" },
    });
    useComposerDraftStore.getState().addFiles(draftId, [file]);

    try {
      startAttachmentUpload({
        image: file,
        draftTarget: draftId,
      });
      await awaitAttachmentUploads([file.id]);

      const marker = useComposerDraftStore.getState().getComposerDraft(draftId)
        ?.files[0];
      expect(readAttachmentUpload(file.id)).toBeUndefined();
      expect(marker?.uploadedAttachmentId).toBeUndefined();
      expect(marker && composerFileNeedsReattach(marker)).toBe(true);

      const replacementBytes = new File(
        [new Uint8Array([1, 2, 3])],
        file.name,
        {
          type: file.mimeType,
        },
      );
      const replacement: ComposerFileAttachment = {
        type: "file",
        id: "expired-repicked",
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        file: replacementBytes,
      };
      useComposerDraftStore.getState().addFiles(draftId, [replacement]);
      expect(
        useComposerDraftStore.getState().getComposerDraft(draftId)?.files,
      ).toMatchObject([{ id: replacement.id, file: replacementBytes }]);

      startAttachmentUpload({
        image: replacement,
        draftTarget: draftId,
      });
      await tick();
      const settled = awaitAttachmentUploads([replacement.id]);
      TestXmlHttpRequest.requests[0]!.complete();
      await settled;

      expect(
        useComposerDraftStore.getState().getComposerDraft(draftId)?.files,
      ).toMatchObject([
        {
          id: replacement.id,
          uploadedAttachmentId: "pending-primary-expired.pdf",
        },
      ]);
      const removeCalls = mocks.runAtomCommand.mock.calls.filter(
        ([, command]) => command === mocks.removeUpload,
      );
      expect(removeCalls).toEqual([]);
    } finally {
      useComposerDraftStore.getState().clearComposerContent(draftId);
    }
  });

  it("uploads the original file again when its persisted server upload expired", async () => {
    const file: ComposerFileAttachment = {
      ...makeFile("recoverable"),
      uploadedAttachmentId: "pending-expired-pdf",
    };
    mocks.executeAtomQuery.mockResolvedValueOnce({
      _tag: "Failure",
      error: { _tag: "PageMissing" },
    });

    startAttachmentUpload({ image: file });
    for (
      let hop = 0;
      hop < 20 && TestXmlHttpRequest.requests.length === 0;
      hop += 1
    ) {
      await tick();
    }

    const settled = awaitAttachmentUploads([file.id]);
    TestXmlHttpRequest.requests[0]!.complete();
    await settled;

    expect(readAttachmentUpload(file.id)).toMatchObject({
      status: "ready",
      attachmentId: "pending-primary-recoverable.pdf",
    });
  });

  it("removes a persisted upload when its draft is discarded during verification", async () => {
    const file: ComposerFileAttachment = {
      ...makeFile("checking"),
      file: null,
      uploadedAttachmentId: "pending-checking-pdf",
    };
    let resolveVerification: (result: {
      readonly _tag: "Success";
      readonly value: object;
    }) => void = () => {};
    mocks.executeAtomQuery.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveVerification = resolve;
      }),
    );

    startAttachmentUpload({ image: file });
    releaseDraftAttachment(file);
    resolveVerification({ _tag: "Success", value: {} });

    expect(mocks.runAtomCommand).toHaveBeenCalledWith(
      expect.anything(),
      mocks.removeUpload,
      { attachmentId: "pending-checking-pdf" },
      expect.anything(),
    );
  });

  it("keeps the persisted upload when retrying after a transient verification failure", async () => {
    const draftId = DraftId.make("draft-transient-verification");
    const file: ComposerFileAttachment = {
      ...makeFile("flaky"),
      file: null,
      uploadedAttachmentId: "pending-flaky-pdf",
    };
    mocks.executeAtomQuery.mockResolvedValueOnce({
      _tag: "Failure",
      error: new Error("socket closed"),
    });
    useComposerDraftStore.getState().addFiles(draftId, [file]);

    try {
      startAttachmentUpload({
        image: file,
        draftTarget: draftId,
      });
      await awaitAttachmentUploads([file.id]);
      expect(readAttachmentUpload(file.id)).toMatchObject({
        status: "failed",
        reason:
          "Uploaded file could not be verified. Retry when the server reconnects.",
      });
      expect(
        useComposerDraftStore.getState().getComposerDraft(draftId)?.files,
      ).toMatchObject([
        {
          uploadedAttachmentId: "pending-flaky-pdf",
        },
      ]);

      retryAttachmentUpload({
        image: file,
        draftTarget: draftId,
      });
      await awaitAttachmentUploads([file.id]);

      expect(readAttachmentUpload(file.id)).toEqual({
        status: "ready",
        attachmentId: "pending-flaky-pdf",
      });
      expect(
        useComposerDraftStore.getState().getComposerDraft(draftId)?.files,
      ).toMatchObject([
        {
          uploadedAttachmentId: "pending-flaky-pdf",
        },
      ]);
      const removeCalls = mocks.runAtomCommand.mock.calls.filter(
        ([, command]) => command === mocks.removeUpload,
      );
      expect(removeCalls).toEqual([]);
    } finally {
      useComposerDraftStore.getState().clearComposerContent(draftId);
    }
  });

  it("keeps the persisted upload when an environment switch cancels its verification", async () => {
    const file: ComposerFileAttachment = {
      ...makeFile("moving"),
      file: null,
      uploadedAttachmentId: "pending-moving-pdf",
    };
    let resolveVerification: (result: {
      readonly _tag: "Success";
      readonly value: object;
    }) => void = () => {};
    mocks.executeAtomQuery.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveVerification = resolve;
      }),
    );

    startAttachmentUpload({ image: file });
    startAttachmentUpload({ image: file });
    resolveVerification({ _tag: "Success", value: {} });
    await awaitAttachmentUploads([file.id]);

    const persistedRemoveCalls = mocks.runAtomCommand.mock.calls.filter(
      ([, command, target]) =>
        command === mocks.removeUpload &&
        (target as { readonly input: { readonly attachmentId: string } }).input
          .attachmentId === "pending-moving-pdf",
    );
    expect(persistedRemoveCalls).toEqual([]);
  });

  it("cancels persisted-upload verification when a stash discards its file", async () => {
    const file: ComposerFileAttachment = {
      ...makeFile("stashed-checking"),
      file: null,
      uploadedAttachmentId: "pending-stashed-checking-pdf",
    };
    let resolveVerification: (result: {
      readonly _tag: "Success";
      readonly value: object;
    }) => void = () => {};
    mocks.executeAtomQuery.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveVerification = resolve;
      }),
    );

    startAttachmentUpload({ image: file });
    releasePersistedAttachmentUpload({
      id: file.id,
      attachmentId: "pending-stashed-checking-pdf",
    });
    resolveVerification({ _tag: "Success", value: {} });
    await tick();

    expect(readAttachmentUpload(file.id)).toBeUndefined();
    expect(mocks.runAtomCommand).toHaveBeenCalledWith(
      expect.anything(),
      mocks.removeUpload,
      { attachmentId: "pending-stashed-checking-pdf" },
      expect.anything(),
    );
  });

  it("releases the persisted server upload when a hydrated draft is discarded after a reload", () => {
    const file: ComposerFileAttachment = {
      ...makeFile("hydrated"),
      file: null,
      uploadedAttachmentId: "pending-hydrated-pdf",
    };

    releaseDraftAttachment(file);

    expect(mocks.runAtomCommand).toHaveBeenCalledWith(
      expect.anything(),
      mocks.removeUpload,
      { attachmentId: "pending-hydrated-pdf" },
      expect.anything(),
    );
  });

  it("routes a live persisted upload through the queue release exactly once", async () => {
    const file: ComposerFileAttachment = {
      ...makeFile("live"),
      file: null,
      uploadedAttachmentId: "pending-live-pdf",
    };
    startAttachmentUpload({ image: file });
    await awaitAttachmentUploads([file.id]);
    expect(readAttachmentUpload(file.id)).toMatchObject({ status: "ready" });

    releaseDraftAttachment(file);

    expect(readAttachmentUpload(file.id)).toBeUndefined();
    const removeCalls = mocks.runAtomCommand.mock.calls.filter(
      ([, command]) => command === mocks.removeUpload,
    );
    expect(removeCalls).toEqual([
      [
        expect.anything(),
        mocks.removeUpload,
        { attachmentId: "pending-live-pdf" },
        expect.anything(),
      ],
    ]);
  });

  it("deletes a persisted server upload even when browser upload state is gone", () => {
    releasePersistedAttachmentUpload({
      id: "stashed-report",
      attachmentId: "pending-00000000-0000-4000-8000-000000000001-pdf",
    });

    expect(mocks.runAtomCommand).toHaveBeenCalledWith(
      expect.anything(),
      mocks.removeUpload,
      { attachmentId: "pending-00000000-0000-4000-8000-000000000001-pdf" },
      expect.anything(),
    );
  });

  it("retries rejected uploads", async () => {
    const image = makeImage("image-retry");
    startAttachmentUpload({ image });
    await tick();

    let settled = awaitAttachmentUploads([image.id]);
    TestXmlHttpRequest.requests[0]!.complete(500);
    await settled;
    expect(readAttachmentUpload(image.id)).toMatchObject({
      status: "failed",
      reason: "Upload rejected (500)",
    });

    retryAttachmentUpload({ image });
    await tick();
    settled = awaitAttachmentUploads([image.id]);
    TestXmlHttpRequest.requests[1]!.complete();
    await settled;

    expect(readAttachmentUpload(image.id)).toMatchObject({ status: "ready" });
  });

  it("releases an upload URL that resolves after its image was removed", async () => {
    const image = makeImage("image-cancelled");
    const minted = {
      _tag: "Success" as const,
      value: {
        attachmentId: "pending-primary-image-cancelled.png",
        relativeUrl: "/api/attachments/upload/cancelled",
        expiresAt: 1,
      },
    };
    let resolveMint: (result: typeof minted) => void = () => {};
    const pendingMint = new Promise<typeof minted>((resolve) => {
      resolveMint = resolve;
    });
    let resolveDelete: () => void = () => {};
    const deleted = new Promise<void>((resolve) => {
      resolveDelete = resolve;
    });
    mocks.runAtomCommand.mockImplementation(
      (_registry: unknown, command: unknown) => {
        if (command === mocks.createUploadUrl) {
          return pendingMint;
        }
        resolveDelete();
        return Promise.resolve({ _tag: "Success", value: undefined });
      },
    );

    startAttachmentUpload({ image });
    releaseAttachmentUpload(image.id);
    resolveMint(minted);
    await deleted;

    expect(TestXmlHttpRequest.requests).toEqual([]);
    expect(readAttachmentUpload(image.id)).toBeUndefined();
    expect(mocks.runAtomCommand).toHaveBeenCalledWith(
      expect.anything(),
      mocks.removeUpload,
      { attachmentId: minted.value.attachmentId },
      expect.anything(),
    );
  });

  // A refusal of the backend's (larger than the server takes, say) is said in its words.
  it("says a refused place in the backend's words, and posts nothing", async () => {
    mocks.toast.mockReset();
    const words = "That file is larger than the most this server takes.";
    mocks.runAtomCommand.mockResolvedValue({
      _tag: "Failure",
      error: new CallError("uploads.place", 400, words, "Invalid"),
    });
    const file = makeFile("big");
    startAttachmentUpload({ image: file });
    await awaitAttachmentUploads([file.id]);
    expect(readAttachmentUpload(file.id)).toMatchObject({
      status: "failed",
      reason: words,
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not attach big.pdf",
        description: words,
      }),
    );
    expect(TestXmlHttpRequest.requests).toEqual([]);
  });

  // The backend takes four of a person's uploads at once; a fifth (another tab's, say) is held
  // and posted again to the same place once one is done, never shown as a refusal.
  it("holds an upload the backend has too many of at once, and posts it again when another is done", async () => {
    mocks.toast.mockReset();
    const held = makeImage("held");
    const other = makeImage("other");
    startAttachmentUpload({ image: held });
    startAttachmentUpload({ image: other });
    await tick();
    expect(TestXmlHttpRequest.requests).toHaveLength(2);
    const first = TestXmlHttpRequest.requests[0]!;
    first.complete(
      429,
      "You are sending 4 files already. Send this one once one of them is done.",
    );
    await tick();
    expect(readAttachmentUpload(held.id)?.status).not.toBe("failed");
    expect(mocks.toast).not.toHaveBeenCalled();

    // Another upload settles: the held one is posted again, to the same place.
    const otherSettled = awaitAttachmentUploads([other.id]);
    TestXmlHttpRequest.requests[1]!.complete();
    await otherSettled;
    await tick();
    expect(TestXmlHttpRequest.requests).toHaveLength(3);
    expect(TestXmlHttpRequest.requests[2]!.url).toBe(first.url);
    const heldSettled = awaitAttachmentUploads([held.id]);
    TestXmlHttpRequest.requests[2]!.complete();
    await heldSettled;
    expect(readAttachmentUpload(held.id)).toMatchObject({ status: "ready" });
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  // agents: a file the backend refused is shown until it is taken off, but not kept with its
  // draft: after a reload it came back as one to "attach again", which would be refused again.
  it("keeps no file the backend refused with its draft, nor its place in the words", async () => {
    mocks.toast.mockReset();
    mocks.runAtomCommand.mockResolvedValueOnce({
      _tag: "Failure",
      error: new CallError(
        "uploads.place",
        422,
        "That is not a type this server takes.",
        "Invalid",
      ),
    });
    const draftId = DraftId.make("draft-refused-upload");
    const refused = makeFile("odd");
    const other = makeFile("other");
    const store = useComposerDraftStore.getState();
    store.addFiles(draftId, [refused, other]);
    // The words, with each file in its place.
    store.setPrompt(
      draftId,
      `Look at ${formatInlineContextReference(fileContextReference(refused))} and ${formatInlineContextReference(fileContextReference(other))}`,
    );
    try {
      startAttachmentUpload({ image: refused, draftTarget: draftId });
      await awaitAttachmentUploads([refused.id]);
      // Still shown, with why.
      expect(
        store.getComposerDraft(draftId)?.files.map((file) => file.id),
      ).toEqual([refused.id, other.id]);
      const kept = Object.values(
        partializeComposerDraftStoreState(useComposerDraftStore.getState())
          .draftsByThreadKey,
      );
      expect(
        kept.flatMap((draft) => (draft.files ?? []).map((file) => file.id)),
      ).toEqual([other.id]);
      // Tried again and taken: kept like any other.
      retryAttachmentUpload({ image: refused, draftTarget: draftId });
      await tick();
      const settled = awaitAttachmentUploads([refused.id]);
      TestXmlHttpRequest.requests.at(-1)!.complete();
      await settled;
      expect(
        Object.values(
          partializeComposerDraftStoreState(useComposerDraftStore.getState())
            .draftsByThreadKey,
        ).flatMap((draft) => (draft.files ?? []).map((file) => file.id)),
      ).toEqual([refused.id, other.id]);
      expect(kept.map((draft) => draft.prompt)).toEqual([
        `Look at and ${formatInlineContextReference(fileContextReference(other))}`,
      ]);
    } finally {
      store.clearComposerContent(draftId);
    }
  });

  it("says a refused post in the backend's words", async () => {
    mocks.toast.mockReset();
    const words =
      "You have 200 files waiting to be sent already. Send them, or take some off, first.";
    const file = makeFile("too-many");
    startAttachmentUpload({ image: file });
    await tick();
    const settled = awaitAttachmentUploads([file.id]);
    TestXmlHttpRequest.requests[0]!.complete(409, words);
    await settled;
    expect(readAttachmentUpload(file.id)).toMatchObject({
      status: "failed",
      reason: words,
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not attach too-many.pdf",
        description: words,
      }),
    );
  });
});
