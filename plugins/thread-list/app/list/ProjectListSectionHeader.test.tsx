// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  SidebarSplitLayout,
  SidebarThreadRowStatus,
} from "@get-bb/plugin/ui";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@get-bb/plugin/bb-only/testing/app";
import type { SectionThreadDndState } from "../dnd/useSectionThreadDnd.js";
import { makeSidebarThread } from "../model/fixtures.js";
import { SidebarScrollAreaProvider } from "../ui/sidebar.js";

installTestPluginRuntime();
const { TopLevelSidebarSection } = await import("./TopLevelSidebarSection.js");
const { SectionThreadDndProvider } =
  await import("../dnd/SectionThreadDndContext.js");

function Slot({ children }: { children: ReactNode }) {
  return <TooltipProvider>{children}</TooltipProvider>;
}

function renderTree(
  children: ReactNode,
  options: {
    splitLayout?: SidebarSplitLayout;
    rowStatuses?: Record<string, SidebarThreadRowStatus>;
  } = {},
) {
  return renderSlot(
    { component: Slot },
    { children },
    {
      sidebarSplitLayout: options.splitLayout,
      sidebarRowStatuses: options.rowStatuses ?? {},
    },
  );
}

function dndState(
  dragOverParentKey: string | null,
  activeThread: SectionThreadDndState["activeThread"],
  unchangedParentKey: string | null = null,
): SectionThreadDndState {
  return {
    activeItemId: activeThread?.id ?? null,
    isDragging: activeThread !== null,
    draggedThreadIds: null,
    activeThread,
    dragOverParentKey,
    unchangedParentKey,
    consumeClickSuppression: () => false,
    dndContextProps: {},
    itemIdsByParentKey: new Map(),
    onClickCapture: () => undefined,
    nestTarget: null,
    nestPreviewBeforeKey: null,
    reorderTarget: null,
    pinnedItemIds: [],
    pinnedReorderPending: false,
  };
}

function renderSectionWithDrag(state: SectionThreadDndState): string | null {
  const { container } = renderTree(
    <SectionThreadDndProvider value={state}>
      <TopLevelSidebarSection label="Design" dropParentKey="section:design">
        <div>Thread</div>
      </TopLevelSidebarSection>
    </SectionThreadDndProvider>,
  );
  const dropState = container
    .querySelector("[data-sidebar-drop-target]")
    ?.getAttribute("data-sidebar-drop-target");
  cleanup();
  return dropState ?? null;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TopLevelSidebarSection", () => {
  it("keeps the sticky heading in place when collapsing a partially scrolled section", () => {
    const scrollElement = document.createElement("div");
    scrollElement.scrollBy = vi.fn();
    const onToggleCollapsed = vi.fn();
    renderTree(
      <SidebarScrollAreaProvider scrollElement={scrollElement}>
        <TopLevelSidebarSection
          label="Design"
          collapseControl={{ isCollapsed: false, onToggleCollapsed }}
        >
          <div>Thread</div>
        </TopLevelSidebarSection>
      </SidebarScrollAreaProvider>,
    );
    const disclosure = screen.getByRole("button", {
      name: "Collapse Design section",
    });
    const header = disclosure.closest('[data-sidebar-sticky-tier="label"]');
    Object.defineProperty(header, "offsetTop", { value: 368 });

    fireEvent.click(disclosure);

    expect(onToggleCollapsed).toHaveBeenCalledOnce();
    expect(scrollElement.scrollBy).toHaveBeenCalledWith(0, -368);
  });

  it("toggles from the section name and still renames on double-click", () => {
    const onToggleCollapsed = vi.fn();
    const onRename = vi.fn();
    renderTree(
      <TopLevelSidebarSection
        label="Design"
        onRename={onRename}
        collapseControl={{ isCollapsed: true, onToggleCollapsed }}
      >
        <div>Thread</div>
      </TopLevelSidebarSection>,
    );
    const name = screen.getByText("Design");

    fireEvent.click(name);
    expect(onToggleCollapsed).toHaveBeenCalledOnce();
    expect(onRename).not.toHaveBeenCalled();

    fireEvent.doubleClick(name);
    expect(onRename).toHaveBeenCalledOnce();
  });

  it("lets shortcuts escape a focused disclosure while keeping activation local", () => {
    const onShortcut = vi.fn();
    const onToggleCollapsed = vi.fn();
    renderTree(
      <div onKeyDown={onShortcut}>
        <TopLevelSidebarSection
          label="Pinned"
          collapseControl={{ isCollapsed: false, onToggleCollapsed }}
        >
          <div>Pinned thread</div>
        </TopLevelSidebarSection>
      </div>,
    );
    const disclosure = screen.getByRole("button", {
      name: "Collapse Pinned section",
    });
    disclosure.focus();
    fireEvent.click(disclosure);
    expect(onToggleCollapsed).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(disclosure);

    for (const shortcut of [
      { key: "2", ctrlKey: true },
      { key: "2", metaKey: true },
      { key: "[", ctrlKey: true, shiftKey: true },
      { key: "]", ctrlKey: true, shiftKey: true },
    ]) {
      onShortcut.mockClear();
      fireEvent.keyDown(disclosure, shortcut);
      expect(onShortcut).toHaveBeenCalledOnce();
    }

    onShortcut.mockClear();
    expect(fireEvent.keyDown(disclosure, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(disclosure, { key: " " })).toBe(true);
    expect(onShortcut).not.toHaveBeenCalled();
    expect(onToggleCollapsed).toHaveBeenCalledOnce();
  });

  it("highlights the whole section only while it is the resolved drop parent", () => {
    const dragged = makeSidebarThread({
      id: "dragged",
      lastReadAt: 100,
      latestAttentionAt: 100,
      createdAt: 0,
      updatedAt: 100,
    });

    expect(renderSectionWithDrag(dndState(null, dragged))).toBeNull();
    expect(
      renderSectionWithDrag(dndState("section:other", dragged)),
    ).toBeNull();
    expect(renderSectionWithDrag(dndState("section:design", dragged))).toBe(
      "active",
    );
    expect(renderSectionWithDrag(dndState("section:design", null))).toBeNull();
  });

  it("marks the section a dragged thread already sits in as unchanged", () => {
    const dragged = makeSidebarThread({
      id: "dragged",
      lastReadAt: 100,
      latestAttentionAt: 100,
      createdAt: 0,
      updatedAt: 100,
    });

    expect(
      renderSectionWithDrag(dndState(null, dragged, "section:design")),
    ).toBe("unchanged");
    expect(
      renderSectionWithDrag(dndState(null, dragged, "section:other")),
    ).toBeNull();
    expect(
      renderSectionWithDrag(dndState(null, null, "section:design")),
    ).toBeNull();
  });

  it("rolls a hidden split thread up to a collapsed top-level section", () => {
    renderTree(
      <TopLevelSidebarSection
        label="Pinned"
        collapsedThreads={[
          makeSidebarThread({ id: "thread-one", isUnread: false }),
        ]}
        collapseControl={{ isCollapsed: true, onToggleCollapsed: vi.fn() }}
      >
        <div>Pinned thread</div>
      </TopLevelSidebarSection>,
      {
        splitLayout: {
          panes: [
            {
              paneId: "pane-thread",
              rect: { x: 0, y: 0, width: 0.5, height: 1 },
              threadId: "thread-one",
              isFocused: true,
            },
            {
              paneId: "pane-compose",
              rect: { x: 0.5, y: 0, width: 0.5, height: 1 },
              threadId: null,
              isFocused: false,
            },
          ],
        },
      },
    );

    expect(
      screen.getByRole("img", {
        name: "Pinned — contains a thread open in split",
      }),
    ).not.toBeNull();
    expect(screen.queryByText("Pinned thread")).toBeNull();
  });

  it("rolls up a hidden plugin status only while the section is collapsed", () => {
    const renderSection = (isCollapsed: boolean) => (
      <TopLevelSidebarSection
        label="Building"
        collapsedThreads={[
          makeSidebarThread({ id: "thread-one", isUnread: false }),
        ]}
        collapseControl={{ isCollapsed, onToggleCollapsed: vi.fn() }}
      >
        <div>Draft thread</div>
      </TopLevelSidebarSection>
    );
    const result = renderTree(renderSection(true), {
      rowStatuses: {
        "thread-one": {
          icon: "AiContentGenerator01",
          label: "Plugin improving draft",
          tone: "running",
        },
      },
    });

    const glyph = document.querySelector("[data-thread-status-glyph]");
    expect(glyph?.getAttribute("data-row-status")).toBe(
      "Plugin improving draft",
    );
    expect(glyph?.getAttribute("data-row-status-tone")).toBe("running");
    expect(screen.queryByText("Draft thread")).toBeNull();

    result.rerender(<Slot>{renderSection(false)}</Slot>);

    expect(document.querySelector("[data-thread-status-glyph]")).toBeNull();
    expect(screen.getByText("Draft thread")).not.toBeNull();
  });
});
