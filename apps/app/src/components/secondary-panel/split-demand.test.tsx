// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { startSplitPreloading } from "@/lib/split-prefetch";
import { PanelGroup } from "react-resizable-panels";
import {
  LazyBrowserTabDeck,
  LazyThreadSecondaryPanel,
  LazyThreadTerminalPanel,
} from "./lazySecondaryPanelComponents";

const imports = vi.hoisted(() => ({
  panel: vi.fn(),
  browser: vi.fn(),
  terminal: vi.fn(),
  terminalModules: vi.fn(),
  newTab: vi.fn(),
  preview: vi.fn(),
  tabs: vi.fn(),
}));
vi.mock("@/components/thread/terminal/terminal-modules", () => ({
  preloadTerminalModules: imports.terminalModules,
}));
vi.mock("@/components/thread/terminal/ThreadTerminalPanel", () => {
  imports.terminal();
  return { ThreadTerminalPanel: () => <p>Terminal mounted</p> };
});
vi.mock("./NewTabPage", () => {
  imports.newTab();
  return { NewTabPage: () => <p>New tab mounted</p> };
});
vi.mock("./FilePreview", () => {
  imports.preview();
  return { FilePreview: () => <p>Preview mounted</p> };
});
vi.mock("./ThreadSecondaryPanelTabContent", () => {
  imports.tabs();
  return {
    WorkspaceFilePreviewTabContent: () => null,
    HostFilePreviewTabContent: () => null,
    HostScopedFilePreviewTabContent: () => null,
    ProjectFilePreviewTabContent: () => null,
    ThreadStorageFilePreviewTabContent: () => null,
  };
});
vi.mock("./ThreadSecondaryPanel", () => {
  imports.panel();
  return { ThreadSecondaryPanel: () => <input aria-label="Panel draft" /> };
});
vi.mock("./BrowserTabDeck", () => {
  imports.browser();
  return { BrowserTabDeck: () => <p>Browser loaded</p> };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const noop = () => {};

function Surface({ open, browser }: { open: boolean; browser: boolean }) {
  return (
    <PanelGroup direction="horizontal">
      <LazyThreadSecondaryPanel
        activeTab={null}
        drawerFallback={null}
        fixedTabs={[]}
        isConversationCollapsed={false}
        isOpen={open}
        threadInfo={null}
        onClose={noop}
        onCollapse={noop}
        onOpenNewTab={noop}
        onPanelFocus={noop}
        onTabReorder={noop}
        onToggleConversationCollapse={noop}
        renderAsDrawer={false}
        tabs={[]}
      />
      <LazyBrowserTabDeck
        activeBrowserTabId={browser ? "browser-tab" : null}
        browserTabs={[
          {
            id: "browser-tab",
            kind: "browser",
            environmentId: "env",
            title: null,
            url: "https://example.com",
          },
        ]}
        canShowNativeBrowserView={false}
        environmentId="env"
        onUpdate={noop}
        onOpenInNewTab={null}
        threadId="thread"
      />
    </PanelGroup>
  );
}

it("defers speculative tab imports and leaves terminal imports on demand", async () => {
  const view = render(<Surface open={false} browser={false} />);
  await act(async () => {});
  expect(imports.panel).not.toHaveBeenCalled();
  vi.stubGlobal("requestIdleCallback", (callback: () => void) =>
    window.setTimeout(callback, 0),
  );
  startSplitPreloading();
  await waitFor(() => expect(imports.panel).toHaveBeenCalledOnce());
  expect(screen.queryByRole("textbox", { name: "Panel draft" })).toBeNull();
  expect(imports.browser).not.toHaveBeenCalled();

  const runIdle = vi.fn<(callback: () => void) => number>().mockReturnValue(1);
  vi.stubGlobal("requestIdleCallback", runIdle);
  view.rerender(<Surface open browser={false} />);
  await act(async () => vi.dynamicImportSettled());
  expect.soft(imports.browser).not.toHaveBeenCalled();
  expect.soft(imports.newTab).not.toHaveBeenCalled();
  expect.soft(imports.terminalModules).not.toHaveBeenCalled();

  const input = await screen.findByRole("textbox", { name: "Panel draft" });
  fireEvent.change(input, { target: { value: "unsaved" } });
  expect(imports.panel).toHaveBeenCalledOnce();
  await waitFor(() => expect(runIdle).toHaveBeenCalledOnce());
  await act(async () => runIdle.mock.calls[0]![0]());
  await waitFor(() => {
    for (const load of [
      imports.browser,
      imports.newTab,
      imports.preview,
      imports.tabs,
    ])
      expect(load).toHaveBeenCalledOnce();
  });
  expect(imports.terminal).not.toHaveBeenCalled();
  expect(imports.terminalModules).not.toHaveBeenCalled();
  expect(screen.queryByText("Browser loaded")).toBeNull();
  expect(screen.queryByText("Terminal mounted")).toBeNull();
  expect(screen.queryByText("New tab mounted")).toBeNull();
  expect(screen.queryByText("Preview mounted")).toBeNull();

  view.rerender(<Surface open browser />);
  expect(await screen.findByText("Browser loaded")).toBeTruthy();
  view.rerender(<Surface open={false} browser={false} />);
  view.rerender(<Surface open browser />);
  expect(screen.getByRole("textbox", { name: "Panel draft" })).toHaveProperty(
    "value",
    "unsaved",
  );
  expect(imports.panel).toHaveBeenCalledOnce();
  expect(imports.browser).toHaveBeenCalledOnce();

  LazyThreadTerminalPanel.intentProps.onFocus();
  await waitFor(() => expect(imports.terminal).toHaveBeenCalledOnce());
  expect(imports.terminalModules).toHaveBeenCalledOnce();
});
