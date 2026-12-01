// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  getPromptDraftAccessor,
  usePromptDraftInputThreadIds,
} from "./usePromptDraftStorage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

it.each([false, true])(
  "keeps presence subscriptions stable across metadata updates (has draft: %s)",
  (hasDraft) => {
    const projectId = `presence-metadata-${hasDraft}`;
    const threads = Array.from({ length: 24 }, (_, index) => ({
      id: `presence-${index}`,
      projectId,
      title: "Original title",
    }));
    if (hasDraft) {
      getPromptDraftAccessor({
        kind: "thread",
        projectId,
        threadId: "presence-7",
      }).setDraft({ text: "Pending message", mentions: [], attachments: [] });
    }
    const { result, rerender } = renderHook(
      ({ entries }) => usePromptDraftInputThreadIds(entries),
      { initialProps: { entries: threads } },
    );
    expect([...result.current]).toEqual(hasDraft ? ["presence-7"] : []);
    const beforeUpdate = result.current;
    const storageReads = vi.spyOn(Storage.prototype, "getItem");

    rerender({
      entries: threads.map((thread) => ({ ...thread, title: "Updated title" })),
    });

    expect.soft(storageReads).not.toHaveBeenCalled();
    expect.soft(result.current).toBe(beforeUpdate);
  },
);

it("tracks reordered, replaced, and removed draft scopes", () => {
  const firstScope = {
    kind: "thread" as const,
    projectId: "presence-first-project",
    threadId: "presence-shared-id",
  };
  const firstDraft = getPromptDraftAccessor(firstScope);
  firstDraft.setDraft({ text: "First project", mentions: [], attachments: [] });
  const firstThread = {
    id: firstScope.threadId,
    projectId: firstScope.projectId,
  };
  const otherThread = {
    id: "presence-other-id",
    projectId: firstScope.projectId,
  };
  const { result, rerender } = renderHook(
    ({ entries }) => usePromptDraftInputThreadIds(entries),
    { initialProps: { entries: [firstThread, otherThread] } },
  );
  expect([...result.current]).toEqual([firstScope.threadId]);

  rerender({ entries: [otherThread, firstThread] });
  expect([...result.current]).toEqual([firstScope.threadId]);

  const replacement = { ...firstThread, projectId: "presence-second-project" };
  rerender({ entries: [otherThread, replacement] });
  expect([...result.current]).toEqual([]);
  act(() => {
    getPromptDraftAccessor({
      ...firstScope,
      projectId: replacement.projectId,
    }).setDraft({
      text: "Second project",
      mentions: [],
      attachments: [],
    });
  });
  expect([...result.current]).toEqual([firstScope.threadId]);

  rerender({ entries: [otherThread] });
  const afterRemoval = result.current;
  act(() => firstDraft.clear());
  expect(result.current).toBe(afterRemoval);
  expect([...result.current]).toEqual([]);
});
