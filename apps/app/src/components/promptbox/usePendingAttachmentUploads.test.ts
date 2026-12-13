// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  createPendingAttachmentUploads,
  usePendingAttachmentUploads,
} from "./usePendingAttachmentUploads";

vi.mock("@/hooks/mutations/project-mutations", () => ({
  useUploadPromptAttachment: () => ({ mutateAsync: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("gives same-named previews distinct ids without the secure-context randomUUID API", () => {
  vi.stubGlobal("crypto", {
    getRandomValues: crypto.getRandomValues.bind(crypto),
  });
  const file = new File(["image"], "same-name.png", { type: "image/png" });

  const uploads = createPendingAttachmentUploads([file, file, file]);

  expect(new Set(uploads.map((upload) => upload.id)).size).toBe(3);
});

it("keeps a draft's in-flight uploads visible to a composer that mounts later, and only for that draft", async () => {
  const first = new File(["a"], "a.mov");
  const second = new File(["b"], "b.png");
  const draft = { storageKey: "draft-a", addAttachment: vi.fn() };
  const { result, unmount } = renderHook(() =>
    usePendingAttachmentUploads(draft, "proj-1"),
  );
  const { startBatch, getPendingCount } = result.current;
  const [started, more] = await act(() => {
    const batches = [startBatch([first]), startBatch([second])];
    expect(getPendingCount()).toBe(2);
    return batches;
  });
  unmount();

  const mounted = renderHook(
    (storageKey) =>
      usePendingAttachmentUploads({ ...draft, storageKey }, "proj-2"),
    { initialProps: "draft-b" },
  );
  expect(mounted.result.current.pendingUploads).toEqual([]);
  mounted.rerender(draft.storageKey);
  const files = () =>
    mounted.result.current.pendingUploads.map((upload) => upload.file);
  expect(files()).toEqual([first, second]);
  act(() => started?.finish());
  expect(files()).toEqual([second]);
  act(() => more?.finish());
  expect(files()).toEqual([]);
});
