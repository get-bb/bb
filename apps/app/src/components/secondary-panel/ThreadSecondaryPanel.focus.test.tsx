// @vitest-environment jsdom

import { useEffect, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Panel, PanelGroup } from "react-resizable-panels";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { SidebarProvider } from "@/components/ui/sidebar";
import { registerActiveComposerCandidate } from "@/lib/active-composer";
import {
  createThreadInfoFixedPanelTab,
  createWorkspaceFilePreviewFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  ThreadSecondaryPanel,
  type SecondaryPanelRenderableTab,
} from "./ThreadSecondaryPanel";

vi.mock(
  "react-resizable-panels",
  () => import("@/test/react-resizable-panels-stub"),
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const noop = () => {};
const infoFixedTab = createThreadInfoFixedPanelTab();

function createFileTab() {
  return createWorkspaceFilePreviewFixedPanelTab({
    environmentId: "env-1",
    projectId: "project-1",
    tab: {
      lineRange: null,
      path: "src/index.ts",
      source: { kind: "working-tree" },
      statusLabel: null,
    },
  });
}

function PanelFocusHarness({
  initialOpen = true,
  splitPanelStateId = "thread-1",
  showPanelInput = true,
  includeFocusablePanelContent = true,
  includeMainButton = true,
}: {
  initialOpen?: boolean;
  splitPanelStateId?: string;
  showPanelInput?: boolean;
  includeFocusablePanelContent?: boolean;
  includeMainButton?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(initialOpen);
  const [panelTab] = useState(() => createFileTab());

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key === "j"
      ) {
        event.preventDefault();
        setIsOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const tabs: readonly SecondaryPanelRenderableTab[] =
    includeFocusablePanelContent
      ? [
          {
            label: "index.ts",
            leadingVisual: null,
            onClose: noop,
            onSelect: noop,
            renderContent: () =>
              showPanelInput ? (
                <input aria-label="Panel search input" />
              ) : (
                <div>Static panel content</div>
              ),
            statusLabel: null,
            tab: panelTab,
          },
        ]
      : [];

  return (
    <SidebarProvider>
      <TooltipProvider>
        <PanelGroup direction="horizontal" data-split-resize-grid-root="">
          <Panel id="main" order={1}>
            <div>
              {includeMainButton ? (
                <button type="button">Outside action</button>
              ) : null}
              <div data-app-composer="">
                <textarea aria-label="Message composer" />
              </div>
            </div>
          </Panel>
          <ThreadSecondaryPanel
            activeTab={includeFocusablePanelContent ? panelTab : null}
            tabs={tabs}
            fixedTabs={
              includeFocusablePanelContent
                ? [
                    {
                      ariaLabel: "Show thread info panel",
                      label: "Info",
                      contentFillsRegion: true,
                      renderContent: () => <div>Thread info</div>,
                      leadingVisual: null,
                      onSelect: noop,
                      tab: infoFixedTab,
                      title: "Thread info",
                    },
                  ]
                : []
            }
            onTabReorder={noop}
            splitPanelStateId={splitPanelStateId}
            isOpen={isOpen}
            showConversationCollapseControl={false}
            showNewTabButton={includeFocusablePanelContent}
            inlinePanelToggle={
              includeFocusablePanelContent ? "button" : "hidden"
            }
            onPanelFocus={noop}
            onCollapse={() => setIsOpen(false)}
            onClose={() => setIsOpen(false)}
            onOpenNewTab={noop}
            isConversationCollapsed={false}
            onToggleConversationCollapse={noop}
            renderAsDrawer={false}
          />
        </PanelGroup>
      </TooltipProvider>
    </SidebarProvider>
  );
}

function renderHarness(props: Parameters<typeof PanelFocusHarness>[0] = {}) {
  const { queryClient, wrapper: Wrapper } = createQueryClientTestHarness();
  void queryClient;
  const renderWithProps = (
    nextProps: Parameters<typeof PanelFocusHarness>[0],
  ) => (
    <Wrapper>
      <PanelFocusHarness {...nextProps} />
    </Wrapper>
  );
  const view = render(renderWithProps(props));
  return {
    ...view,
    rerenderHarness: (nextProps: Parameters<typeof PanelFocusHarness>[0]) =>
      view.rerender(renderWithProps(nextProps)),
  };
}

function pressCtrlJ() {
  fireEvent.keyDown(document.activeElement ?? window, {
    key: "j",
    code: "KeyJ",
    ctrlKey: true,
  });
}

describe("ThreadSecondaryPanel focus restoration", () => {
  it("restores outside focus on Ctrl+J close and panel focus on Ctrl+J reopen", () => {
    renderHarness();

    const composer = screen.getByRole("textbox", { name: "Message composer" });
    const panelInput = screen.getByRole("textbox", {
      name: "Panel search input",
    });

    composer.focus();
    expect(document.activeElement).toBe(composer);

    panelInput.focus();
    expect(document.activeElement).toBe(panelInput);

    pressCtrlJ();
    expect(document.activeElement).toBe(composer);

    pressCtrlJ();
    expect(document.activeElement).toBe(panelInput);
  });

  it("handles browsers that drop activeElement to body when inert is set", () => {
    renderHarness();

    const composer = screen.getByRole("textbox", { name: "Message composer" });
    const panelInput = screen.getByRole("textbox", {
      name: "Panel search input",
    });

    composer.focus();
    panelInput.focus();
    panelInput.blur();
    expect(document.activeElement).toBe(document.body);

    pressCtrlJ();
    expect(document.activeElement).toBe(composer);

    pressCtrlJ();
    expect(document.activeElement).toBe(panelInput);
  });

  it("falls back to main pane focusable element when no prior outside focus was recorded", () => {
    renderHarness({ includeMainButton: false });

    const composer = screen.getByRole("textbox", { name: "Message composer" });
    const panelInput = screen.getByRole("textbox", {
      name: "Panel search input",
    });

    panelInput.focus();
    expect(document.activeElement).toBe(panelInput);

    pressCtrlJ();
    expect(document.activeElement).toBe(composer);
  });

  it("falls back to first focusable element inside the panel when the previous panel element unmounted", () => {
    const view = renderHarness({ showPanelInput: true });

    const composer = screen.getByRole("textbox", { name: "Message composer" });
    const panelInput = screen.getByRole("textbox", {
      name: "Panel search input",
    });

    composer.focus();
    panelInput.focus();

    pressCtrlJ();
    expect(document.activeElement).toBe(composer);

    view.rerenderHarness({ showPanelInput: false });

    pressCtrlJ();
    const aside = document.querySelector("aside");
    expect(aside?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(composer);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("does not steal focus on close or open when focus is already outside the panel", () => {
    renderHarness();

    const composer = screen.getByRole("textbox", { name: "Message composer" });
    composer.focus();
    expect(document.activeElement).toBe(composer);

    pressCtrlJ();
    expect(document.activeElement).toBe(composer);

    pressCtrlJ();
    expect(document.activeElement).toBe(composer);
  });

  it("clears pending panel focus restoration when splitPanelStateId changes", () => {
    const view = renderHarness({ splitPanelStateId: "thread-1" });

    const composer = screen.getByRole("textbox", { name: "Message composer" });
    const panelInput = screen.getByRole("textbox", {
      name: "Panel search input",
    });

    composer.focus();
    panelInput.focus();

    pressCtrlJ();
    expect(document.activeElement).toBe(composer);

    view.rerenderHarness({ splitPanelStateId: "thread-2" });

    pressCtrlJ();
    expect(document.activeElement).toBe(composer);
  });

  it("falls back to the active composer when no prior outside focus was recorded and a main button precedes it", () => {
    renderHarness({ includeMainButton: true });

    const composer = screen.getByRole("textbox", { name: "Message composer" });
    const composerShell = composer.parentElement as HTMLElement;
    const unregister = registerActiveComposerCandidate({
      shell: () => composerShell,
      surface: null,
      host: null,
      handle: () => null,
    });

    try {
      const panelInput = screen.getByRole("textbox", {
        name: "Panel search input",
      });
      panelInput.focus();
      expect(document.activeElement).toBe(panelInput);

      pressCtrlJ();
      expect(document.activeElement).toBe(composer);
    } finally {
      unregister();
    }
  });

  it("falls back to the panel container when reopening a panel with no focusable descendants", () => {
    const view = renderHarness({ showPanelInput: true });

    const composer = screen.getByRole("textbox", { name: "Message composer" });
    const panelInput = screen.getByRole("textbox", {
      name: "Panel search input",
    });

    composer.focus();
    panelInput.focus();

    pressCtrlJ();
    expect(document.activeElement).toBe(composer);

    view.rerenderHarness({ includeFocusablePanelContent: false });
    const aside = document.querySelector("aside");
    for (const button of aside?.querySelectorAll("button") ?? []) {
      button.disabled = true;
    }

    pressCtrlJ();
    expect(document.activeElement).toBe(aside);
  });
});
