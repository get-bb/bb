// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferredPromise } from "@bb/test-helpers";
import type { PromptDraftAttachment } from "@bb/client-core";
import { BbHttpError } from "@bb/sdk/browser";
import { PromptAttachmentSizeError } from "@/lib/prompt-attachment-size";
import {
  useDraftAttachmentUploads,
  useComposerAttachmentUploads,
} from "./useComposerAttachmentUploads";
import { getPromptDraftAccessor } from "@/hooks/usePromptDraftStorage";

const upload = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/mutations/project-mutations", () => ({
  useUploadPromptAttachment: () => ({ mutateAsync: upload }),
}));

afterEach(() => {
  cleanup();
  upload.mockReset();
});

const uploaded: PromptDraftAttachment = {
  type: "localFile",
  path: "uploads/old.txt",
  name: "old.txt",
  sizeBytes: 3,
};

function renderUploads() {
  const draft = { storageKey: "thread-a", addAttachment: vi.fn() };
  const hook = renderHook(useDraftAttachmentUploads, {
    initialProps: { draft, projectId: "proj-1" },
  });
  const attach = (...names: string[]) =>
    hook.result.current.handleAttachFiles(
      names.map((name) => new File([name], name)),
    );
  return { ...hook, draft, attach };
}

describe("useDraftAttachmentUploads", () => {
  it("adds a late upload only to its original draft and hides stale failures", async () => {
    const { draft, attach, result, rerender } = renderUploads();
    const next = { storageKey: "thread-b", addAttachment: vi.fn() };
    const first = createDeferredPromise<PromptDraftAttachment>();
    upload
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error("failed"));
    let pending: Promise<PromptDraftAttachment[]>;
    act(() => {
      pending = attach("old.txt", "failed.txt");
    });
    rerender({ draft: next, projectId: "proj-2" });
    expect(result.current.pendingUploads).toEqual([]);
    await act(async () => {
      first.resolve(uploaded);
      expect(await pending).toEqual([]);
    });
    expect(draft.addAttachment).toHaveBeenCalledWith(uploaded);
    expect(next.addAttachment).not.toHaveBeenCalled();
    expect(result.current.attachmentError).toBeNull();
    rerender({ draft, projectId: "proj-1" });
    expect(result.current.pendingUploads).toEqual([]);
    expect(result.current.attachmentError).toBeNull();
  });

  it("keeps the destination of all files when the same draft changes projects", async () => {
    const { draft, attach, result, rerender } = renderUploads();
    const first = createDeferredPromise<PromptDraftAttachment>();
    const second = { ...uploaded, path: "uploads/new.txt", name: "new.txt" };
    upload.mockReturnValueOnce(first.promise).mockResolvedValueOnce(second);
    let pending: Promise<PromptDraftAttachment[]>;
    act(() => {
      pending = attach("old.txt", "new.txt");
    });
    rerender({ draft: { ...draft }, projectId: "proj-2" });
    expect(result.current.pendingUploads).toHaveLength(2);
    await act(async () => {
      first.resolve(uploaded);
      expect(await pending).toEqual([uploaded, second]);
    });
    expect(upload).toHaveBeenNthCalledWith(2, {
      projectId: "proj-1",
      file: expect.objectContaining({ name: "new.txt" }),
    });
    expect(draft.addAttachment).toHaveBeenCalledWith(uploaded);
    expect(result.current.pendingUploads).toEqual([]);
  });

  it("isolates equal inline session numbers in different composers", async () => {
    const promptDraft = getPromptDraftAccessor({
      kind: "thread",
      threadId: "t",
      projectId: "p",
    });
    const renderComposer = () => {
      const session = { editSessionId: 1, setDraft: vi.fn() };
      const { result } = renderHook(() =>
        useComposerAttachmentUploads({
          projectId: "p",
          promptDraft,
          inlineEditSessionId: 1,
          inlineSessionRef: { current: session },
        }),
      );
      return { result, session };
    };
    const a = renderComposer();
    const b = renderComposer();
    const first = createDeferredPromise<PromptDraftAttachment>();
    upload.mockReturnValueOnce(first.promise);
    let pending: Promise<PromptDraftAttachment[]>;
    act(() => {
      pending = a.result.current.handleAttachInlineFiles([
        new File(["a"], "old.txt"),
      ]);
    });
    expect(a.result.current.inlinePendingUploads).toHaveLength(1);
    expect(b.result.current.inlinePendingUploads).toEqual([]);
    expect(a.result.current.bottomPendingUploads).toEqual([]);
    await act(async () => {
      first.resolve(uploaded);
      await pending;
    });
    expect(a.session.setDraft).toHaveBeenCalledOnce();
    expect(b.session.setDraft).not.toHaveBeenCalled();
  });

  it("continues after refusals and aggregates failed names with the server reason", async () => {
    const { draft, attach, result } = renderUploads();
    const message =
      "HEIC images are not supported. Convert the image to JPEG or PNG before attaching it.";
    upload
      .mockRejectedValueOnce(
        new BbHttpError({
          body: { code: "invalid_request", message },
          code: "invalid_request",
          message,
          status: 400,
        }),
      )
      .mockResolvedValueOnce(uploaded)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => {
      expect(await attach("IMG_0001.heic", "old.txt", "shot.png")).toEqual([
        uploaded,
      ]);
    });
    expect(draft.addAttachment).toHaveBeenCalledWith(uploaded);
    expect(result.current.pendingUploads).toEqual([]);
    expect(result.current.attachmentError).toBe(
      `Failed to attach IMG_0001.heic, shot.png: ${message}`,
    );
  });

  it("shows why an attachment is too large to upload", async () => {
    const { attach, result } = renderUploads();
    const message = "VID_0001.mp4 is 110MB, over the 35MB attachment limit";
    upload.mockRejectedValueOnce(new PromptAttachmentSizeError(message));
    await act(async () => {
      await attach("VID_0001.mp4");
    });
    expect(result.current.attachmentError).toBe(
      `Failed to attach VID_0001.mp4: ${message}`,
    );
  });

  it("names failed files without a reason when the failure is not a server refusal", async () => {
    const { attach, result } = renderUploads();
    upload.mockRejectedValueOnce(new Error("inline failed"));
    await act(async () => {
      await attach("inline.txt");
    });
    expect(result.current.attachmentError).toBe("Failed to attach: inline.txt");
  });
});
