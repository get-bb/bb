// @vitest-environment jsdom

import { ThreadRowNavigationProvider } from "../rows/threadRowNavigation.js";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import type { SidebarThread } from "../model/sidebar-thread.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import { SidebarRenameProvider } from "../rows/SidebarInlineRename.js";
import { makeSidebarThread } from "../model/fixtures.js";
import { sidebarGroupThreadLimitAtom } from "../preferences/atoms.js";

installTestPluginRuntime();
const { ProjectThreadTree } = await import("./ProjectRow.js");

function Slot({
  children,
  store,
}: {
  children: ReactNode;
  store: ReturnType<typeof createStore>;
}) {
  return (
    <Provider store={store}>
      <TooltipProvider>
        <ThreadRowNavigationProvider>
          <SidebarRenameProvider>{children}</SidebarRenameProvider>
        </ThreadRowNavigationProvider>
      </TooltipProvider>
    </Provider>
  );
}

function makePlainThreads(count: number): SidebarThread[] {
  return Array.from({ length: count }, (_, index) =>
    makeSidebarThread({
      id: `thr_item_${index}`,
      title: `Thread ${index}`,
      titleFallback: `Thread ${index}`,
      lastReadAt: 100,
      latestAttentionAt: 100,
      isUnread: false,
      createdAt: index,
      updatedAt: index,
    }),
  );
}

function renderThreadTree(
  threads: SidebarThread[],
  {
    groupThreadLimit = 5,
    selectedThreadId,
  }: {
    groupThreadLimit?: number | null;
    selectedThreadId?: string;
  } = {},
) {
  const store = createStore();
  store.set(sidebarGroupThreadLimitAtom, groupThreadLimit);
  const tree = (entries: SidebarThread[]) => (
    <ProjectThreadTree
      threadListState={{ status: "ready", threads: entries }}
      compareThreads={() => 0}
      selectedThreadId={selectedThreadId}
      collapsedThreadIds={new Set()}
      collapsedEnvironmentIds={new Set()}
      onToggleThreadCollapsed={vi.fn()}
      onToggleEnvironmentCollapsed={vi.fn()}
    />
  );
  const view = renderSlot(
    { component: Slot },
    { store, children: tree(threads) },
    { sidebarThreads: { threads } },
  );
  return {
    ...view,
    store,
    rerenderThreads: (entries: SidebarThread[]) =>
      view.rerender(<Slot store={store}>{tree(entries)}</Slot>),
  };
}

describe("ProjectThreadTree", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the unavailable state instead of rows when threads cannot load", () => {
    const store = createStore();
    renderSlot(
      { component: Slot },
      {
        store,
        children: (
          <ProjectThreadTree
            threadListState={{ status: "unavailable" }}
            compareThreads={() => 0}
            collapsedThreadIds={new Set()}
            collapsedEnvironmentIds={new Set()}
            onToggleThreadCollapsed={vi.fn()}
            onToggleEnvironmentCollapsed={vi.fn()}
          />
        ),
      },
    );

    expect(screen.getByText("Threads unavailable")).not.toBeNull();
  });

  it("renders the full list without controls when groupThreadLimit is null", () => {
    renderThreadTree(makePlainThreads(12), { groupThreadLimit: null });

    expect(screen.getByText("Thread 0")).not.toBeNull();
    expect(screen.getByText("Thread 11")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
  });

  it("renders every item without controls when the list fits the limit", () => {
    renderThreadTree(makePlainThreads(5), { groupThreadLimit: 5 });

    expect(screen.getByText("Thread 0")).not.toBeNull();
    expect(screen.getByText("Thread 4")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
  });

  it("keeps active and busy threads visible beyond the limit", () => {
    const threads = makePlainThreads(8);
    threads[6] = {
      ...threads[6],
      status: "active",
      runtimeStatus: "active",
    };
    threads[7] = {
      ...threads[7],
      activity: { ...threads[7].activity, backgroundAgents: 1 },
    };
    renderThreadTree(threads, { groupThreadLimit: 5 });

    expect(screen.getByText("Thread 4")).not.toBeNull();
    expect(screen.queryByText("Thread 5")).toBeNull();
    expect(screen.getByText("Thread 6")).not.toBeNull();
    expect(screen.getByText("Thread 7")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
  });

  it("keeps threads waiting for input visible beyond the limit", () => {
    const threads = makePlainThreads(7);
    threads[6] = {
      ...threads[6],
      hasPendingInteraction: true,
    };
    renderThreadTree(threads, { groupThreadLimit: 5 });

    expect(screen.getByText("Thread 4")).not.toBeNull();
    expect(screen.queryByText("Thread 5")).toBeNull();
    expect(screen.getByText("Thread 6")).not.toBeNull();
  });

  it("keeps unread finished threads visible beyond the limit", () => {
    const threads = makePlainThreads(7);
    threads[6] = {
      ...threads[6],
      lastReadAt: 100,
      latestAttentionAt: 200,
      isUnread: true,
    };
    renderThreadTree(threads, { groupThreadLimit: 5 });

    expect(screen.getByText("Thread 4")).not.toBeNull();
    expect(screen.queryByText("Thread 5")).toBeNull();
    expect(screen.getByText("Thread 6")).not.toBeNull();
  });

  it("keeps the selected thread visible beyond the limit", () => {
    renderThreadTree(makePlainThreads(7), {
      groupThreadLimit: 5,
      selectedThreadId: "thr_item_6",
    });

    expect(screen.getByText("Thread 4")).not.toBeNull();
    expect(screen.queryByText("Thread 5")).toBeNull();
    expect(screen.getByText("Thread 6")).not.toBeNull();
  });

  it("keeps a parent group visible when a nested thread needs attention", () => {
    const threads = makePlainThreads(8);
    threads[7] = {
      ...threads[7],
      parentThreadId: threads[6].id,
      hasPendingInteraction: true,
    };
    renderThreadTree(threads, { groupThreadLimit: 5 });

    expect(screen.queryByText("Thread 5")).toBeNull();
    expect(screen.getByText("Thread 6")).not.toBeNull();
    expect(screen.getByText("Thread 7")).not.toBeNull();
  });

  it("reveals groupThreadLimit items per Show more click and restores with Show less", () => {
    renderThreadTree(makePlainThreads(12), { groupThreadLimit: 5 });

    expect(screen.getByText("Thread 4")).not.toBeNull();
    expect(screen.queryByText("Thread 5")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Thread 9")).not.toBeNull();
    expect(screen.queryByText("Thread 10")).toBeNull();
    expect(screen.getByRole("button", { name: "Show more" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Show less" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Thread 11")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(screen.getByRole("button", { name: "Show less" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.getByText("Thread 4")).not.toBeNull();
    expect(screen.queryByText("Thread 5")).toBeNull();
    expect(screen.getByRole("button", { name: "Show more" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
  });

  it("does not spend Show more slots on attention items", () => {
    const threads = makePlainThreads(13);
    for (let index = 5; index <= 9; index += 1) {
      threads[index] = {
        ...threads[index],
        lastReadAt: 100,
        latestAttentionAt: 200,
        isUnread: true,
      };
    }
    renderThreadTree(threads, { groupThreadLimit: 5 });

    expect(screen.getByText("Thread 9")).not.toBeNull();
    expect(screen.queryByText("Thread 10")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Thread 10")).not.toBeNull();
    expect(screen.getByText("Thread 12")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("retains revealed groups when attention clears or the list is reordered", () => {
    const threads = makePlainThreads(12);
    threads[5] = { ...threads[5], hasPendingInteraction: true };
    const { rerenderThreads } = renderThreadTree(threads, {
      groupThreadLimit: 5,
    });
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Thread 10")).not.toBeNull();

    const readThreads = threads.map((thread) => ({
      ...thread,
      hasPendingInteraction: false,
    }));
    rerenderThreads(readThreads);
    expect(screen.getByText("Thread 10")).not.toBeNull();
    expect(screen.queryByText("Thread 11")).toBeNull();

    rerenderThreads([...readThreads].reverse());
    expect(screen.getByText("Thread 0")).not.toBeNull();
    expect(screen.getByText("Thread 5")).not.toBeNull();
    expect(screen.getByText("Thread 10")).not.toBeNull();
  });

  it("resets revealed items when groupThreadLimit changes", () => {
    const { store } = renderThreadTree(makePlainThreads(15), {
      groupThreadLimit: 5,
    });

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Thread 9")).not.toBeNull();

    act(() => store.set(sidebarGroupThreadLimitAtom, 6));
    expect(screen.getByText("Thread 5")).not.toBeNull();
    expect(screen.queryByText("Thread 6")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
  });

  it("focuses the first newly revealed thread for each keyboard expansion", () => {
    renderThreadTree(makePlainThreads(12), { groupThreadLimit: 5 });
    const showMore = screen.getByRole("button", { name: "Show more" });
    showMore.focus();
    fireEvent.click(showMore, { detail: 0 });
    expect(document.activeElement?.getAttribute("data-sidebar-thread-id")).toBe(
      "thr_item_5",
    );

    showMore.focus();
    fireEvent.click(showMore, { detail: 0 });
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(document.activeElement?.getAttribute("data-sidebar-thread-id")).toBe(
      "thr_item_10",
    );
  });

  it("does not move focus into the list for pointer expansion", () => {
    renderThreadTree(makePlainThreads(12), { groupThreadLimit: 5 });
    const showMore = screen.getByRole("button", { name: "Show more" });
    showMore.focus();
    fireEvent.click(showMore, { detail: 1 });
    expect(document.activeElement).toBe(showMore);
  });
});
