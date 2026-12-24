// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  applyThreadOpenPreservingThreads,
  createSinglePaneLayout,
} from "@/views/thread-detail/splitThreadNavigation";
import {
  countPanes,
  findPane,
  findPaneByThread,
  splitPane,
  type SplitLayout,
} from "@/lib/split-layout";

function singleNewThreadLayout(): SplitLayout {
  return {
    root: {
      type: "pane",
      paneId: "pane-1",
      content: { kind: "new-thread" },
    },
    focusedPaneId: "pane-1",
  };
}

describe("applyThreadOpenPreservingThreads", () => {
  it("focuses an already-open thread instead of splitting", () => {
    const base = splitPane(
      createSinglePaneLayout({ projectId: "proj-1", threadId: "thr-1" }),
      "pane-1",
      "right",
      { kind: "thread", projectId: "proj-1", threadId: "thr-2" },
    );

    const next = applyThreadOpenPreservingThreads(base, {
      projectId: "proj-1",
      threadId: "thr-1",
    });

    expect(countPanes(next.root)).toBe(2);
    expect(next.focusedPaneId).toBe("pane-1");
  });

  it("reuses an existing blank new-thread pane instead of splitting", () => {
    const base = splitPane(
      createSinglePaneLayout({ projectId: "proj-1", threadId: "thr-1" }),
      "pane-1",
      "right",
      { kind: "new-thread" },
    );
    const withThreadFocused: SplitLayout = {
      ...base,
      focusedPaneId: "pane-1",
    };

    const next = applyThreadOpenPreservingThreads(withThreadFocused, {
      projectId: "proj-1",
      threadId: "thr-2",
    });

    expect(countPanes(next.root)).toBe(2);
    expect(findPane(next.root, "pane-1")?.content).toEqual({
      kind: "thread",
      projectId: "proj-1",
      threadId: "thr-1",
    });
    const focused = findPane(next.root, next.focusedPaneId);
    expect(focused?.content).toEqual({
      kind: "thread",
      projectId: "proj-1",
      threadId: "thr-2",
    });
  });

  it("reuses a single new-thread pane in place", () => {
    const next = applyThreadOpenPreservingThreads(singleNewThreadLayout(), {
      projectId: "proj-1",
      threadId: "thr-1",
    });

    expect(countPanes(next.root)).toBe(1);
    expect(findPane(next.root, next.focusedPaneId)?.content).toEqual({
      kind: "thread",
      projectId: "proj-1",
      threadId: "thr-1",
    });
  });

  it("splits a new pane to the right instead of overwriting an active thread", () => {
    const base = createSinglePaneLayout({
      projectId: "proj-1",
      threadId: "thr-1",
    });

    const next = applyThreadOpenPreservingThreads(base, {
      projectId: "proj-1",
      threadId: "thr-2",
    });

    expect(countPanes(next.root)).toBe(2);
    expect(findPaneByThread(next.root, "proj-1", "thr-1")).not.toBeNull();
    const opened = findPaneByThread(next.root, "proj-1", "thr-2");
    expect(opened).not.toBeNull();
    expect(next.focusedPaneId).toBe(opened?.paneId);
  });
});
