// @vitest-environment jsdom

import {
  act,
  cleanup,
  renderHook,
  fireEvent,
  render as renderWithoutHost,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLocalAttachmentPreviews,
  registerLocalAttachmentPreview,
} from "@/lib/attachment-local-previews";
import { getPromptDraftAccessor } from "@/hooks/usePromptDraftStorage";
import { useDraftAttachmentUploads } from "@/components/thread/composer/useComposerAttachmentUploads";
import { createDeferredPromise } from "@bb/test-helpers";
import type { PromptDraftAttachment } from "@bb/client-core";
import { loadAttachmentPreview } from "@/test/fixtures/composer-plugin-modules";
import { ComposerRendererTestHost } from "@/test/fixtures/composer-renderer";

const upload = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/mutations/project-mutations", () => ({
  useUploadPromptAttachment: () => ({ mutateAsync: upload }),
}));

vi.mock("@/hooks/usePromptMentions", async () =>
  (await import("@/test/fixtures/composer-search")).fakePromptMentionsModule(),
);
vi.mock("@/hooks/useCommandSuggestions", async () =>
  (
    await import("@/test/fixtures/composer-search")
  ).fakeCommandSuggestionsModule(),
);

const AttachmentPreview = await loadAttachmentPreview();

const render = (
  ui: Parameters<typeof renderWithoutHost>[0],
  options?: Parameters<typeof renderWithoutHost>[1],
) => renderWithoutHost(ui, { wrapper: ComposerRendererTestHost, ...options });

describe("AttachmentPreview", () => {
  const revoked: string[] = [];
  let created = 0;

  beforeEach(() => {
    created = 0;
    revoked.length = 0;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: () => `blob:local-${++created}`,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: (url: string) => {
        revoked.push(url);
      },
    });
  });

  afterEach(() => {
    cleanup();
    clearLocalAttachmentPreviews();
    Reflect.deleteProperty(URL, "createObjectURL");
    Reflect.deleteProperty(URL, "revokeObjectURL");
  });

  it("shows a local preview before upload completion and releases it on settlement", () => {
    const file = new File(["image"], "pending.png", { type: "image/png" });
    const props = {
      attachments: [],
      expandedImagePath: null,
      onExpandedImagePathChange: vi.fn(),
    };
    const { getByRole, queryByRole, rerender } = render(
      <AttachmentPreview
        {...props}
        pendingUploads={[{ id: "upload-1", file }]}
      />,
    );
    const status = getByRole("status", { name: "Uploading pending.png" });
    expect(status.querySelector("img")?.getAttribute("src")).toBe(
      "blob:local-1",
    );
    expect(status.textContent).toContain("Uploading");
    expect(queryByRole("button", { name: "Remove pending.png" })).toBeNull();

    rerender(<AttachmentPreview {...props} />);
    expect(queryByRole("status")).toBeNull();
    expect(revoked).toEqual(["blob:local-1"]);
  });

  it.each(["proj", "other"])(
    "keeps screenshots in pick order when the second finishes first (second project: %s)",
    async (secondProject) => {
      const draft = getPromptDraftAccessor({
        kind: "plugin-follow-up",
        key: "shots",
      });
      const { result, rerender } = renderHook(
        (projectId) => useDraftAttachmentUploads({ draft, projectId }),
        { initialProps: "proj" },
      );
      const first = createDeferredPromise<PromptDraftAttachment>();
      const shot = (name: string): PromptDraftAttachment => ({
        type: "localImage",
        name,
        path: "uploads/" + name,
      });
      const a = shot("a.png");
      const b = shot("b.png");
      const attach = (name: string) =>
        result.current.handleAttachFiles([
          new File(["image"], name, { type: "image/png" }),
        ]);
      upload.mockReturnValueOnce(first.promise).mockResolvedValueOnce(b);
      let pending: Promise<PromptDraftAttachment[]>;
      act(() => {
        pending = attach(a.name);
      });
      rerender(secondProject);
      await act(async () => {
        await attach(b.name);
      });
      expect(upload).toHaveBeenLastCalledWith({
        projectId: secondProject,
        file: expect.objectContaining({ name: b.name }),
      });
      const { getByRole } = render(
        <AttachmentPreview
          attachments={draft.getCurrent().attachments}
          pendingUploads={result.current.pendingUploads}
          expandedImagePath={null}
          onExpandedImagePathChange={vi.fn()}
        />,
      );
      const uploading = getByRole("status", { name: "Uploading a.png" });
      const ready = getByRole("button", { name: "b.png" });
      expect(
        uploading.compareDocumentPosition(ready) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      await act(async () => {
        first.resolve(a);
        expect(await pending).toEqual([a]);
      });
      expect(draft.getCurrent().attachments).toEqual([a, b]);
      draft.clear();
    },
  );

  it("keeps upload feedback in the collapsed composer and releases previews on unmount", () => {
    const props = {
      attachments: [],
      pendingUploads: [
        {
          id: "upload-1",
          file: new File(["image"], "pending.png", { type: "image/png" }),
        },
      ],
      expandedImagePath: null,
      onExpandedImagePathChange: vi.fn(),
    };
    const { getByRole, rerender, unmount } = render(
      <AttachmentPreview {...props} compact />,
    );
    const uploading = getByRole("status", { name: "1 uploading" });
    expect(uploading.textContent).toBe("1");
    expect(uploading.querySelector('[data-icon="Paperclip"]')).not.toBeNull();
    const attachments = [
      {
        type: "localImage" as const,
        path: "done.png",
        name: "done.png",
        sizeBytes: 5,
      },
    ];
    rerender(
      <AttachmentPreview {...props} attachments={attachments} compact />,
    );
    const mixed = getByRole("status", { name: "1 attachment, 1 uploading" });
    expect(mixed.textContent).toBe("2");
    rerender(
      <AttachmentPreview
        {...props}
        attachments={attachments}
        pendingUploads={[]}
        compact
      />,
    );
    const settled = getByRole("img", { name: "1 attachment" });
    expect(settled.querySelector('[data-icon="Loading"]')).toBeNull();
    rerender(<AttachmentPreview {...props} />);
    expect(
      getByRole("status", { name: "Uploading pending.png" }).querySelector(
        "img",
      ),
    ).not.toBeNull();
    unmount();
    expect(revoked).toEqual(["blob:local-1"]);
  });

  it("renders a just-picked image from its local object URL", () => {
    registerLocalAttachmentPreview(
      "photo-1-abc.png",
      new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
    );
    registerLocalAttachmentPreview(
      "notes-1-abc.txt",
      new Blob(["hi"], { type: "text/plain" }),
    );
    const onRemoveAttachment = vi.fn();
    const { getAllByRole, getByLabelText } = render(
      <AttachmentPreview
        attachmentProjectId="proj_1"
        attachments={[
          {
            type: "localImage",
            path: "photo-1-abc.png",
            name: "photo.png",
            mimeType: "image/png",
            sizeBytes: 3,
          },
          {
            type: "localImage",
            path: "restored-2-def.png",
            sourceProjectId: "proj_source",
            name: "restored.png",
            mimeType: "image/png",
            sizeBytes: 3,
          },
        ]}
        expandedImagePath={null}
        onExpandedImagePathChange={() => {}}
        onRemoveAttachment={onRemoveAttachment}
      />,
    );
    const images = getAllByRole("img");
    expect(images.map((image) => image.getAttribute("src"))).toEqual([
      "blob:local-1",
      "/api/v1/projects/proj_source/attachments/content?path=restored-2-def.png",
    ]);
    expect(
      images.every((image) => image.getAttribute("decoding") === "async"),
    ).toBe(true);

    fireEvent.click(getByLabelText("Remove photo.png"));
    expect(onRemoveAttachment).toHaveBeenCalledWith("photo-1-abc.png");
  });

  it("keeps composer focus when a touch on remove synthesizes mousedown", () => {
    const onRemoveAttachment = vi.fn();
    const { getByRole } = render(
      <AttachmentPreview
        attachments={[
          {
            type: "localImage",
            path: "screenshot.png",
            name: "screenshot.png",
            mimeType: "image/png",
            sizeBytes: 3,
          },
          {
            type: "localFile",
            path: "diff.patch",
            name: "diff.patch",
            mimeType: "text/plain",
            sizeBytes: 3,
          },
        ]}
        expandedImagePath={null}
        onExpandedImagePathChange={() => {}}
        onRemoveAttachment={onRemoveAttachment}
      />,
    );

    for (const name of ["Remove screenshot.png", "Remove diff.patch"]) {
      const removeButton = getByRole("button", { name });
      expect(fireEvent.mouseDown(removeButton, { button: 0 })).toBe(false);
      fireEvent.click(removeButton, { detail: 1 });
    }
    expect(onRemoveAttachment.mock.calls).toEqual([
      ["screenshot.png"],
      ["diff.patch"],
    ]);
  });
});
