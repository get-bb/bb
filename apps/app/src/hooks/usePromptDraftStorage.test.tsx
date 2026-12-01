import { appendQuoteAndAttachmentsToDraft } from "@get-bb/plugin-sdk/internal/composer-handle";
import type { ComposerAttachment } from "@get-bb/plugin-sdk";
// @vitest-environment jsdom

import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPromptDraftAccessor,
  sendPromptDraft,
  usePromptDraftController,
  usePromptDraftInputEmpty,
  usePromptDraftInputThreadIds,
  usePromptDraftSnapshot,
  usePromptDraftStorage,
} from "./usePromptDraftStorage";

const NEW_THREAD_DRAFT_KEY = "bb.promptbox.contents-draft-3";
const LEGACY_PROJECT_DRAFT_KEY = "bb.promptbox.contents-proj_prompt-draft-3";

function storedDraft(text: string): string {
  return JSON.stringify({ text, attachments: [] });
}

let scopeCounter = 0;
function uniqueScope() {
  scopeCounter += 1;
  return {
    kind: "thread" as const,
    projectId: `proj-quote-test-${scopeCounter}`,
    threadId: "thr-1",
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("usePromptDraftStorage", () => {
  it("keeps deferred text writes readable and serializes at the persist boundary", () => {
    vi.useFakeTimers();
    const scope = uniqueScope();
    const { result } = renderHook(() => usePromptDraftStorage(scope));

    act(() => {
      result.current.setTextAndMentions("large pending draft", []);
    });

    expect(result.current.text).toBe("large pending draft");
    expect(window.localStorage.getItem(result.current.storageKey)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(249);
    });
    expect(window.localStorage.getItem(result.current.storageKey)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(window.localStorage.getItem(result.current.storageKey)).toBe(
      storedDraft("large pending draft"),
    );
  });

  it("lets an immediate write replace a pending deferred write", () => {
    vi.useFakeTimers();
    const scope = uniqueScope();
    const { result } = renderHook(() => usePromptDraftStorage(scope));

    act(() => {
      result.current.setTextAndMentions("stale pending draft", []);
      result.current.setDraft({
        text: "immediate replacement",
        mentions: [],
        attachments: [],
      });
    });

    expect(window.localStorage.getItem(result.current.storageKey)).toBe(
      storedDraft("immediate replacement"),
    );
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(window.localStorage.getItem(result.current.storageKey)).toBe(
      storedDraft("immediate replacement"),
    );
  });

  it("keeps the in-memory draft when localStorage rejects the write", () => {
    const scope = uniqueScope();
    const { result } = renderHook(() => usePromptDraftStorage(scope));
    act(() => {
      result.current.setDraft({ text: "small", mentions: [], attachments: [] });
    });
    expect(window.localStorage.getItem(result.current.storageKey)).toBe(
      storedDraft("small"),
    );

    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      act(() => {
        result.current.setDraft({
          text: "too large for storage",
          mentions: [],
          attachments: [],
        });
      });
    } finally {
      setItem.mockRestore();
    }

    expect(window.localStorage.getItem(result.current.storageKey)).toBe(
      storedDraft("small"),
    );
    expect(result.current.text).toBe("too large for storage");
    expect(result.current.getCurrent().text).toBe("too large for storage");
    expect(getPromptDraftAccessor(scope).getCurrent().text).toBe(
      "too large for storage",
    );
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("flushes a deferred write when the page is hidden", () => {
    vi.useFakeTimers();
    const scope = uniqueScope();
    const { result } = renderHook(() => usePromptDraftStorage(scope));

    act(() => {
      result.current.setTextAndMentions("flush before leaving", []);
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(window.localStorage.getItem(result.current.storageKey)).toBe(
      storedDraft("flush before leaving"),
    );
  });

  it("subscribes to draft presence for a batch of threads", () => {
    const projectId = "proj-batch-drafts";
    const threadRefs = [
      { id: "thr-batch-a", projectId },
      { id: "thr-batch-b", projectId },
    ];
    const { result } = renderHook(() => ({
      draft: usePromptDraftStorage({
        kind: "thread",
        projectId,
        threadId: "thr-batch-b",
      }),
      inputThreadIds: usePromptDraftInputThreadIds(threadRefs),
    }));

    expect([...result.current.inputThreadIds]).toEqual([]);

    act(() => {
      result.current.draft.setDraft({
        text: "Unsubmitted",
        mentions: [],
        attachments: [],
      });
    });

    expect([...result.current.inputThreadIds]).toEqual(["thr-batch-b"]);

    act(() => result.current.draft.clear());
    expect([...result.current.inputThreadIds]).toEqual([]);
  });

  it("does not re-read storage or re-render the batch when a draft edit keeps presence", () => {
    const projectId = "proj-batch-keystrokes";
    const threadRefs = Array.from({ length: 30 }, (_, index) => ({
      id: `thr-batch-${index}`,
      projectId,
    }));
    const composer = getPromptDraftAccessor({
      kind: "thread",
      projectId,
      threadId: "thr-batch-3",
    });
    let batchRenders = 0;
    const { result, rerender } = renderHook(
      ({ threads }) => {
        batchRenders += 1;
        return usePromptDraftInputThreadIds(threads);
      },
      { initialProps: { threads: threadRefs } },
    );
    act(() => {
      composer.setDraft({ text: "first", mentions: [], attachments: [] });
    });
    expect([...result.current]).toEqual(["thr-batch-3"]);
    const presenceBeforeRerender = result.current;

    const getItem = vi.spyOn(Storage.prototype, "getItem");
    const presenceReads = () =>
      getItem.mock.calls.filter(([key]) => String(key).includes(projectId))
        .length;
    rerender({ threads: threadRefs.map((thread) => ({ ...thread })) });
    expect(presenceReads()).toBe(0);
    expect(result.current).toBe(presenceBeforeRerender);

    const rendersBefore = batchRenders;
    act(() => {
      composer.setDraft({
        text: "first keystroke",
        mentions: [],
        attachments: [],
      });
    });
    expect(presenceReads()).toBeLessThanOrEqual(1);
    expect(batchRenders).toBe(rendersBefore);

    act(() => {
      composer.setDraft({ text: "", mentions: [], attachments: [] });
    });
    expect([...result.current]).toEqual([]);
    expect(batchRenders).toBe(rendersBefore + 1);
    getItem.mockRestore();
  });

  it("follows reordered, re-scoped, and removed threads in a draft presence batch", () => {
    const thread = { id: "thr-batch-moved", projectId: "proj-batch-first" };
    const other = { id: "thr-batch-other", projectId: "proj-batch-first" };
    const firstDraft = getPromptDraftAccessor({
      kind: "thread",
      projectId: thread.projectId,
      threadId: thread.id,
    });
    firstDraft.setDraft({ text: "first", mentions: [], attachments: [] });
    const { result, rerender } = renderHook(
      ({ threads }) => usePromptDraftInputThreadIds(threads),
      { initialProps: { threads: [thread, other] } },
    );
    expect([...result.current]).toEqual([thread.id]);

    rerender({ threads: [other, thread] });
    expect([...result.current]).toEqual([thread.id]);

    const moved = { ...thread, projectId: "proj-batch-second" };
    rerender({ threads: [other, moved] });
    expect([...result.current]).toEqual([]);
    act(() => {
      getPromptDraftAccessor({
        kind: "thread",
        projectId: moved.projectId,
        threadId: moved.id,
      }).setDraft({ text: "second", mentions: [], attachments: [] });
    });
    expect([...result.current]).toEqual([thread.id]);

    rerender({ threads: [other] });
    expect([...result.current]).toEqual([]);
    act(() => firstDraft.clear());
    expect([...result.current]).toEqual([]);
  });

  it("uses project-agnostic storage for new-thread prompt contents", () => {
    window.localStorage.setItem(
      LEGACY_PROJECT_DRAFT_KEY,
      storedDraft("project draft"),
    );
    window.localStorage.setItem(
      NEW_THREAD_DRAFT_KEY,
      storedDraft("global draft"),
    );

    const { result } = renderHook(() =>
      usePromptDraftStorage({ kind: "new-thread" }),
    );

    expect(result.current.storageKey).toBe(NEW_THREAD_DRAFT_KEY);
    expect(result.current.text).toBe("global draft");

    act(() => {
      result.current.setDraft({
        text: "updated global draft",
        mentions: [],
        attachments: [],
      });
    });

    expect(window.localStorage.getItem(NEW_THREAD_DRAFT_KEY)).toBe(
      storedDraft("updated global draft"),
    );
    expect(window.localStorage.getItem(LEGACY_PROJECT_DRAFT_KEY)).toBe(
      storedDraft("project draft"),
    );
  });

  it("keeps thread follow-up drafts scoped to the thread", () => {
    const { result } = renderHook(() =>
      usePromptDraftStorage({
        kind: "thread",
        projectId: "proj_prompt",
        threadId: "thr_followup",
      }),
    );

    expect(result.current.storageKey).toBe(
      "bb.promptbox.contents-proj_prompt-thr_followup-3",
    );
  });

  it("keeps automation edit drafts scoped to the automation", () => {
    const { result } = renderHook(() =>
      usePromptDraftStorage({
        kind: "automation-edit",
        automationId: "auto_watchdog",
      }),
    );

    expect(result.current.storageKey).toBe(
      "bb.promptbox.contents-automation-edit-auto_watchdog-3",
    );
  });
});

function addQuote(
  source: ReturnType<typeof getPromptDraftAccessor>,
  text: string,
  attachments?: readonly ComposerAttachment[],
) {
  const composer = createCoreComposerActions({ ...source, focus: () => {} });
  composer.replace((current) =>
    appendQuoteAndAttachmentsToDraft(current, text, attachments ?? []),
  );
}

describe("composer quote persistence", () => {
  it("keeps an imperative draft-action consumer unsubscribed from composer writes", () => {
    const scope = uniqueScope();
    let consumerRenders = 0;
    let draftActions: ReturnType<typeof getPromptDraftAccessor> | undefined;

    function DraftActionConsumer() {
      consumerRenders += 1;
      draftActions = getPromptDraftAccessor(scope);
      return null;
    }

    render(<DraftActionConsumer />);
    const rendersBeforeTyping = consumerRenders;
    const composer = renderHook(() => usePromptDraftStorage(scope));

    act(() => {
      composer.result.current.setTextAndMentions("typed reply", []);
    });

    expect(consumerRenders).toBe(rendersBeforeTyping);
    expect(draftActions?.storageKey).toBe(composer.result.current.storageKey);

    act(() => {
      if (draftActions) addQuote(draftActions, "selected text");
    });

    expect(composer.result.current.text).toBe("typed reply\n> selected text\n");
    expect(consumerRenders).toBe(rendersBeforeTyping);
  });

  it("adds quote attachments to the draft and persists them", () => {
    const scope = uniqueScope();
    const { result } = renderHook(() => usePromptDraftStorage(scope));

    act(() =>
      addQuote(result.current, "review this", [
        {
          type: "localFile",
          path: "uploads/spec.md",
          name: "spec.md",
          sizeBytes: 0,
        },
      ]),
    );

    expect(result.current.text).toBe("> review this\n");
    expect(result.current.attachments).toEqual([
      {
        type: "localFile",
        path: "uploads/spec.md",
        name: "spec.md",
        sizeBytes: 0,
      },
    ]);
    expect(
      window.localStorage.getItem(result.current.storageKey ?? ""),
    ).toContain("uploads/spec.md");
  });

  it("syncs an added quote live across two instances of the same scope", () => {
    const scope = uniqueScope();
    const first = renderHook(() => usePromptDraftStorage(scope));
    const second = renderHook(() => usePromptDraftStorage(scope));

    act(() => addQuote(first.result.current, "shared selection"));

    expect(second.result.current.text).toBe("> shared selection\n");
  });
});

describe("usePromptDraftController", () => {
  it("returns stable methods and never re-renders its caller on draft writes", () => {
    const scope = uniqueScope();
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      const controller = usePromptDraftController(scope);
      return { controller, inputEmpty: usePromptDraftInputEmpty(controller) };
    });
    const initialController = result.current.controller;
    const rendersBefore = renders;

    act(() => initialController.setTextAndMentions("h", []));
    const rendersAfterFirstKey = renders;
    for (const text of ["he", "hel", "hell", "hello"]) {
      act(() => initialController.setTextAndMentions(text, []));
    }

    expect(rendersAfterFirstKey).toBe(rendersBefore + 1);
    expect(renders).toBe(rendersAfterFirstKey);
    expect(result.current.inputEmpty).toBe(false);
    expect(result.current.controller).toBe(initialController);
    expect(initialController.getCurrent().text).toBe("hello");
  });

  it("follows the live draft through the snapshot hook", () => {
    const scope = uniqueScope();
    const { result } = renderHook(() =>
      usePromptDraftSnapshot(usePromptDraftController(scope)),
    );

    act(() =>
      getPromptDraftAccessor(scope).setDraft({
        text: "typed",
        mentions: [],
        attachments: [],
      }),
    );

    expect(result.current.text).toBe("typed");
  });
});

describe("sendPromptDraft", () => {
  const submitted = {
    text: "message being sent",
    mentions: [],
    attachments: [
      { type: "localFile" as const, path: "uploads/a.txt", name: "a.txt" },
    ],
  };

  it("clears the draft and leaves it cleared when the send succeeds", async () => {
    const draft = getPromptDraftAccessor(uniqueScope());
    draft.setDraft(submitted);

    await sendPromptDraft(draft, submitted, async () => {
      expect(draft.getCurrent().text).toBe("");
    });

    expect(draft.getCurrent().text).toBe("");
  });

  it("merges a failed send back ahead of text typed while it was pending", async () => {
    const draft = getPromptDraftAccessor(uniqueScope());
    draft.setDraft(submitted);

    await expect(
      sendPromptDraft(draft, submitted, async () => {
        draft.setTextAndMentions("next thought", []);
        throw new Error("Simulated transport failure");
      }),
    ).rejects.toThrow("Simulated transport failure");

    expect(draft.getCurrent()).toEqual({
      ...submitted,
      text: "message being sent\n\nnext thought",
    });
  });

  it("does not restore a draft it never cleared", async () => {
    const draft = getPromptDraftAccessor(uniqueScope());
    draft.setDraft({
      text: "changed before send",
      mentions: [],
      attachments: [],
    });

    await expect(
      sendPromptDraft(draft, submitted, async () => {
        throw new Error("Simulated transport failure");
      }),
    ).rejects.toThrow("Simulated transport failure");

    expect(draft.getCurrent().text).toBe("changed before send");
  });
});
