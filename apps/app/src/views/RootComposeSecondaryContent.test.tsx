// @vitest-environment jsdom

import type { ComponentProps, ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  PaneContext,
  type PaneContextValue,
} from "@/components/panes/PaneContext";
import { RootComposeSecondaryContent } from "./RootComposeSecondaryContent";
import { panelGroupState } from "@/test/react-resizable-panels-stub";
import { secondaryPanelWidthPercentAtom } from "@/components/secondary-panel/threadSecondaryPanelAtoms";

type RootComposeSecondaryContentProps = ComponentProps<
  typeof RootComposeSecondaryContent
>;

interface RenderRootComposeArgs {
  isCompactViewport: boolean;
  isSecondaryPanelOpen: boolean;
  isTopRow?: boolean;
}

type TestDesktopWindow = {
  bbDesktop?: { platform: "macos" };
};

const noop = () => {};

function clearDesktopChrome(): void {
  delete (window as unknown as TestDesktopWindow).bbDesktop;
}

vi.mock(
  "react-resizable-panels",
  () => import("@/test/react-resizable-panels-stub"),
);

vi.mock("@bb/shared-ui/responsive-overlay", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<typeof import("@bb/shared-ui/responsive-overlay")>();

  const PersistentResponsiveDrawerShell = ({
    children,
    open,
  }: {
    children?: ReactNode;
    open: boolean;
  }) =>
    React.createElement(
      "div",
      {
        "data-open": String(open),
        "data-testid": "responsive-drawer-shell",
      },
      children,
    );

  return { ...actual, PersistentResponsiveDrawerShell };
});

vi.mock("@/components/secondary-panel/ThreadSecondaryPanel", async () => {
  const React = await import("react");

  const ThreadSecondaryPanel = ({
    browserDeck,
    isOpen,
    renderAsDrawer,
    showNewTabButton,
  }: {
    browserDeck?: ReactNode;
    isOpen: boolean;
    renderAsDrawer: boolean;
    showNewTabButton?: boolean;
  }) =>
    React.createElement(
      "section",
      {
        "data-open": String(isOpen),
        "data-show-new-tab-button": String(showNewTabButton),
        "data-testid": renderAsDrawer
          ? "drawer-secondary-panel"
          : "inline-secondary-panel",
      },
      browserDeck,
    );

  return { ThreadSecondaryPanel };
});

vi.mock("@/components/plugin/PluginHomepageSections", async () => {
  const React = await import("react");
  return {
    PluginHomepageSections: () =>
      React.createElement("div", { "data-testid": "plugin-homepage-sections" }),
  };
});

function createSecondaryPanel(
  isOpen: boolean,
): RootComposeSecondaryContentProps["secondaryPanel"] {
  return {
    activeTab: null,
    tabs: [],
    fixedTabs: [],
    isOpen,
    onCollapse: noop,
    onClose: noop,
    onTabReorder: noop,
    onOpenNewTab: noop,
    onPanelFocus: noop,
  };
}

function withPaneContext(
  children: ReactNode,
  isTopRow: boolean | undefined,
): ReactNode {
  if (isTopRow === undefined) return children;
  const value: PaneContextValue = {
    paneId: "pane-test",
    isFocused: true,
    isSplitPane: true,
    secondaryPanelHost: null,
    reservesWindowPanelToggle: false,
    onRequestClose: noop,
    isMaximized: false,
    onToggleMaximize: noop,
    isBoundedPane: true,
    isTopRow,
    ownsWindowTopLeft: isTopRow,
    navigateInPane: noop,
  };
  return <PaneContext.Provider value={value}>{children}</PaneContext.Provider>;
}

function renderRootCompose(args: RenderRootComposeArgs) {
  let renderArgs = args;
  const store = createStore();
  store.set(secondaryPanelWidthPercentAtom, 40);
  const renderContent = () =>
    withPaneContext(
      <Provider store={store}>
        <CompactViewportOverrideProvider
          isCompactViewport={renderArgs.isCompactViewport}
        >
          <RootComposeSecondaryContent
            compactScrollContent={null}
            isCompactHomeLayout={false}
            isSecondaryPanelOpen={renderArgs.isSecondaryPanelOpen}
            onToggleSecondaryPanel={() => undefined}
            projectId={null}
            secondaryPanel={createSecondaryPanel(
              renderArgs.isSecondaryPanelOpen,
            )}
          >
            <div data-testid="root-compose-content" />
          </RootComposeSecondaryContent>
        </CompactViewportOverrideProvider>
      </Provider>,
      renderArgs.isTopRow,
    );
  const view = render(renderContent());

  return {
    ...view,
    rerenderWith(nextArgs: Partial<RenderRootComposeArgs>) {
      renderArgs = { ...renderArgs, ...nextArgs };
      view.rerender(renderContent());
    },
  };
}

afterEach(() => {
  cleanup();
  clearDesktopChrome();
  panelGroupState.setLayout.mockReset();
});

describe("RootComposeSecondaryContent desktop layout", () => {
  it("mounts compact scroll content only while the compact home layout is active and keeps the composer mounted", () => {
    const compactContent = (
      <ul data-testid="compact-recents">
        {Array.from({ length: 1000 }, (_, index) => (
          <li key={index}>Thread {index}</li>
        ))}
      </ul>
    );
    const content = (isCompactViewport: boolean) => (
      <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
        <RootComposeSecondaryContent
          compactScrollContent={compactContent}
          isCompactHomeLayout={isCompactViewport}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={noop}
          projectId={null}
          secondaryPanel={createSecondaryPanel(false)}
        >
          <div data-testid="root-compose-content" />
        </RootComposeSecondaryContent>
      </CompactViewportOverrideProvider>
    );
    const view = render(content(false));
    const composer = screen.getByTestId("root-compose-content");

    expect(screen.queryByTestId("compact-recents")).toBeNull();
    expect(screen.getByTestId("plugin-homepage-sections")).not.toBeNull();

    view.rerender(content(true));

    expect(screen.getByTestId("compact-recents").children).toHaveLength(1000);
    expect(screen.getByTestId("root-compose-content")).toBe(composer);
    expect(screen.getByTestId("plugin-homepage-sections")).not.toBeNull();

    view.rerender(content(false));

    expect(screen.queryByTestId("compact-recents")).toBeNull();
    expect(screen.getByTestId("root-compose-content")).toBe(composer);
    expect(screen.getByTestId("plugin-homepage-sections")).not.toBeNull();
  });

  it("forwards root panel open and close state to the shared desktop layout", () => {
    const view = renderRootCompose({
      isCompactViewport: false,
      isSecondaryPanelOpen: false,
    });

    expect(panelGroupState.setLayout).toHaveBeenCalledTimes(1);
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith([100, 0]);
    panelGroupState.setLayout.mockClear();

    view.rerenderWith({ isSecondaryPanelOpen: true });
    expect(panelGroupState.setLayout).toHaveBeenCalledTimes(1);
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith([60, 40]);

    panelGroupState.setLayout.mockClear();
    view.rerenderWith({ isSecondaryPanelOpen: false });
    expect(panelGroupState.setLayout).toHaveBeenCalledTimes(1);
    expect(panelGroupState.setLayout).toHaveBeenLastCalledWith([100, 0]);
  });
});
