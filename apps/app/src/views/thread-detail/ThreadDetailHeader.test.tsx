// @vitest-environment jsdom

import { CORE_PLUGIN_ID } from "@bb/domain";
import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement, ReactNode, Ref } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { ThreadDetailHeader } from "./ThreadDetailHeader";
import { PaneContext, type PaneContextValue } from "./PaneContext";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import { sdk } from "@/lib/sdk";
import { createBbDesktopApi } from "@/test/bb-desktop-test-utils";
import { MACOS_TITLE_BAR_TRAILING_TOGGLE_CLASS } from "@/lib/bb-desktop";
import { SidebarProvider } from "@/components/ui/sidebar";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import {
  ThreadActionCollectors,
  resetThreadActionRegistryForTest,
} from "@/lib/thread-actions/thread-action-registry";
import type { ThreadDetailHeaderActionsMenuArgs } from "./ThreadDetailHeader";
import { useRenameController } from "@bb/shared-ui/inline-rename";
import {
  RENAME_PRESENTATION_CASES,
  type RenamePresentationOutcome,
} from "@bb/shared-ui/inline-rename-presentation-cases";
import { RenameControllerProvider } from "@/components/sidebar/SidebarInlineRename";
import { holdSidebarThreads } from "@/test/fixtures/related-threads";
import type {
  ExperimentalThreadHeaderTitleProps,
  PluginThreadActionRegistration,
} from "@get-bb/plugin-sdk";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "@/lib/plugin-app-definition";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";

const mocks = vi.hoisted(() => ({
  renameThreadAsync: vi.fn(),
}));

vi.mock("@/components/thread/ThreadActionsProvider", () => ({
  useThreadActions: () => ({
    renameThreadAsync: mocks.renameThreadAsync,
  }),
}));

vi.mock("@/components/layout/AppPageHeader", () => ({
  HEADER_ICON_BUTTON_CLASS: "header-icon-button",
  HEADER_PANE_ACTION_ICON_BUTTON_CLASS: "header-pane-action-button",
  AppPageHeader: ({
    actions,
    center,
    className,
    headerRef,
  }: {
    actions?: ReactNode;
    center?: ReactNode;
    className?: string;
    headerRef?: Ref<HTMLElement>;
  }) => (
    <header ref={headerRef} className={className}>
      {center}
      {actions}
    </header>
  ),
}));

const viewportState = vi.hoisted(() => ({
  isCompactViewport: false,
  isPointerCoarse: false,
  nativeGlass: false,
}));

vi.mock("@/lib/native-chrome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/native-chrome")>()),
  useNativeGlassChrome: () => viewportState.nativeGlass,
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      keybindings: [
        {
          command: "thread.rename",
          desktopOnly: false,
          shortcut: {
            key: "r",
            mod: true,
            meta: false,
            control: false,
            alt: false,
            shift: true,
          },
          when: { all: ["mainSurface"], none: ["modalOpen"] },
        },
      ],
    },
  }),
}));

vi.mock("@bb/shared-ui/hooks/use-compact-viewport", () => ({
  useIsCompactViewport: () => viewportState.isCompactViewport,
}));

vi.mock("@bb/shared-ui/hooks/use-pointer-coarse", () => ({
  usePointerCoarse: () => viewportState.isPointerCoarse,
}));

function RenameHost({ children }: { children: ReactNode }) {
  const controller = useRenameController();
  return (
    <RenameControllerProvider controller={controller}>
      {children}
    </RenameControllerProvider>
  );
}

const THREAD_ID = "thr_header";
const HEADER_THREAD = makeThreadListEntry({
  id: THREAD_ID,
  projectId: "proj_header",
});

function render(ui: ReactElement) {
  const queryClient = new QueryClient();
  holdSidebarThreads(queryClient, [
    HEADER_THREAD,
    makeThreadListEntry({ ...HEADER_THREAD, id: "thr_other" }),
  ]);
  function Host({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <RenameHost>{children}</RenameHost>
      </QueryClientProvider>
    );
  }
  return renderUi(ui, { wrapper: Host });
}
const COMMIT_HEADER_ACTION: PluginThreadActionRegistration<unknown> = {
  id: "commit",
  placement: "header",
  group: "git",
  title: "Commit",
  icon: "GitBranch",
  item: () => ({ label: "Commit", icon: "GitBranch", run: () => {} }),
};

function headerAction(
  id: string,
  order: number,
  disabled: boolean,
  run: () => void,
): PluginThreadActionRegistration<unknown> {
  return {
    id,
    placement: "header",
    group: "release",
    order,
    title: id,
    icon: "Rocket",
    item: () => ({ label: id, icon: "Rocket", disabled, run }),
  };
}

function HeaderActionCollectors({
  registrations = [COMMIT_HEADER_ACTION],
}: {
  registrations?: readonly PluginThreadActionRegistration<unknown>[];
}) {
  return (
    <MemoryRouter>
      <ThreadActionCollectors
        coreRegistrations={registrations.map((registration) => ({
          ...registration,
          pluginId: CORE_PLUGIN_ID,
          generation: 0,
        }))}
        requestRename={vi.fn()}
      />
    </MemoryRouter>
  );
}

const PANE_CONTEXT: PaneContextValue = {
  paneId: "main",
  isFocused: true,
  isSplitPane: false,
  secondaryPanelHost: null,
  reservesWindowPanelToggle: false,
  onRequestClose: null,
  isMaximized: false,
  onToggleMaximize: null,
  isBoundedPane: false,
  isTopRow: true,
  ownsWindowTopLeft: true,
  navigateInPane: vi.fn(),
};

afterEach(() => {
  cleanup();
  resetThreadActionRegistryForTest();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  viewportState.isCompactViewport = false;
  viewportState.isPointerCoarse = false;
  viewportState.nativeGlass = false;
  mocks.renameThreadAsync.mockReset();
  vi.restoreAllMocks();
  window.localStorage.clear();
  delete window.bbDesktop;
});

describe("ThreadDetailHeader", () => {
  it("leaves the open right-panel collapse control to the panel header", () => {
    render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          environmentId={null}
          actionsMenu={null}
          isSecondaryPanelOpen
          onToggleSecondaryPanel={vi.fn()}
          thread={HEADER_THREAD}
          threadTitle="Panel state"
        />
      </PaneContext.Provider>,
    );

    expect(
      screen.queryByRole("button", { name: "Hide right panel" }),
    ).toBeNull();
  });

  it("keeps one right-panel toggle mounted and hides it while the panel is open", () => {
    const header = (isSecondaryPanelOpen: boolean) => (
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          environmentId={null}
          actionsMenu={null}
          isSecondaryPanelOpen={isSecondaryPanelOpen}
          onToggleSecondaryPanel={vi.fn()}
          thread={HEADER_THREAD}
          threadTitle="Panel state"
        />
      </PaneContext.Provider>
    );
    const view = render(header(false));
    const toggle = screen.getByRole("button", { name: "Show right panel" });
    expect(toggle.hasAttribute("inert")).toBe(false);

    view.rerender(header(true));

    expect(toggle.isConnected).toBe(true);
    expect(toggle.classList.contains("hidden")).toBe(true);
    expect(toggle.hasAttribute("inert")).toBe(true);
    expect(toggle.getAttribute("aria-label")).toBe("Show right panel");

    view.rerender(header(false));

    expect(toggle.isConnected).toBe(true);
    expect(toggle.classList.contains("hidden")).toBe(false);
    expect(toggle.hasAttribute("inert")).toBe(false);
  });

  it("retains the compact trigger while the open shelf hides page actions", () => {
    viewportState.isCompactViewport = true;

    render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          environmentId={null}
          actionsMenu={null}
          isSecondaryPanelOpen
          onToggleSecondaryPanel={vi.fn()}
          thread={HEADER_THREAD}
          threadTitle="Panel state"
        />
      </PaneContext.Provider>,
    );

    const trigger = screen.getByRole("button", {
      name: "Hide right panel",
    });
    expect(trigger.closest("[data-thread-header-pane-actions]")).not.toBeNull();
  });

  it.each([
    { expectedIcon: "PanelRight", isCompactViewport: true },
    { expectedIcon: "PanelRight", isCompactViewport: false },
  ])(
    "shows the $expectedIcon glyph on the right-panel trigger",
    ({ expectedIcon, isCompactViewport }) => {
      viewportState.isCompactViewport = isCompactViewport;

      render(
        <PaneContext.Provider value={PANE_CONTEXT}>
          <ThreadDetailHeader
            environmentId={null}
            actionsMenu={null}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            thread={HEADER_THREAD}
            threadTitle="Panel state"
          />
        </PaneContext.Provider>,
      );

      const showButton = screen.getByRole("button", {
        name: "Show right panel",
      });
      expect(
        showButton.querySelector(`[data-icon="${expectedIcon}"]`),
      ).not.toBeNull();
    },
  );

  it("keeps thread Full Screen in a split header while its panel is open", () => {
    render(
      <PaneContext.Provider
        value={{
          ...PANE_CONTEXT,
          isSplitPane: true,
          secondaryPanelHost: { clear: vi.fn(), publish: vi.fn() },
          onToggleMaximize: vi.fn(),
        }}
      >
        <ThreadDetailHeader
          environmentId={null}
          actionsMenu={null}
          isSecondaryPanelOpen
          onToggleSecondaryPanel={vi.fn()}
          thread={HEADER_THREAD}
          threadTitle="Split panel state"
        />
      </PaneContext.Provider>,
    );

    expect(
      screen.getByRole("button", { name: /Maximize pane/ }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Hide right panel" }),
    ).toBeNull();
  });

  it("moves secondary controls into overflow for narrow split panes", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      bottom: 40,
      height: 40,
      left: 0,
      right: 360,
      top: 0,
      width: 360,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const splitContext: PaneContextValue = {
      ...PANE_CONTEXT,
      isFocused: true,
      isSplitPane: true,
      beginPaneDrag: vi.fn(),
    };

    render(
      <>
        <HeaderActionCollectors />
        <PaneContext.Provider value={splitContext}>
          <ThreadDetailHeader
            environmentId={null}
            actionsMenu={({ includeResponsiveActions, headerActions }) => (
              <>
                <span>Thread menu</span>
                {includeResponsiveActions ? (
                  <span>Responsive menu actions</span>
                ) : null}
                {includeResponsiveActions
                  ? headerActions.map(({ key, action }) => (
                      <span key={key}>{`menu: ${action.label}`}</span>
                    ))
                  : null}
              </>
            )}
            isSecondaryPanelOpen={false}
            onClosePane={vi.fn()}
            onToggleSecondaryPanel={vi.fn()}
            thread={HEADER_THREAD}
            threadTitle="Narrow split"
            workspaceOpenButton={<button>Open workspace</button>}
          />
        </PaneContext.Provider>
      </>,
    );

    expect(screen.queryByText("Open workspace")).toBeNull();
    expect(screen.queryByText("Commit")).toBeNull();
    expect(screen.getByText("Thread menu")).not.toBeNull();
    expect(screen.getByText("Responsive menu actions")).not.toBeNull();
    expect(screen.getByText("menu: Commit")).not.toBeNull();
    const closePane = screen.getByRole("button", { name: "Close pane" });
    expect(closePane.classList).toContain("header-pane-action-button");
    const closeIcon = closePane.querySelector('[data-icon="CloseThreadPane"]');
    expect(closeIcon).not.toBeNull();
    expect(
      [...(closeIcon?.querySelectorAll("path") ?? [])].map((path) =>
        path.getAttribute("d"),
      ),
    ).toEqual(["M18.9991 19L5 5.00098", "M19 5L5.00092 18.999"]);
  });

  it("keeps the first native glass header actions in the header and the rest in the menu", () => {
    viewportState.isCompactViewport = true;
    viewportState.nativeGlass = true;
    const ids = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
    render(
      <>
        <HeaderActionCollectors
          registrations={ids.map((id, index) =>
            headerAction(id, index, false, vi.fn()),
          )}
        />
        <PaneContext.Provider value={PANE_CONTEXT}>
          <ThreadDetailHeader
            environmentId={null}
            actionsMenu={({ headerActions }) => (
              <>
                {headerActions.map(({ key, action }) => (
                  <span key={key}>{`menu: ${action.label}`}</span>
                ))}
              </>
            )}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            thread={HEADER_THREAD}
            threadTitle="Glass header"
          />
        </PaneContext.Provider>
      </>,
    );

    const glass = [
      ...document.querySelectorAll("[data-native-chrome-placeholder]"),
    ].map((element) => element.getAttribute("aria-label"));
    expect(glass).toEqual(expect.arrayContaining(ids.slice(0, 4)));
    expect(glass).not.toEqual(expect.arrayContaining(["echo"]));
    expect(screen.getByText("menu: echo")).not.toBeNull();
    expect(screen.getByText("menu: foxtrot")).not.toBeNull();
    expect(screen.queryByText("menu: alpha")).toBeNull();
  });

  it("keeps responsive controls inline and out of the menu for wide split panes", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      bottom: 40,
      height: 40,
      left: 0,
      right: 720,
      top: 0,
      width: 720,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const splitContext: PaneContextValue = {
      ...PANE_CONTEXT,
      isFocused: true,
      isSplitPane: true,
      beginPaneDrag: vi.fn(),
    };

    render(
      <>
        <HeaderActionCollectors />
        <PaneContext.Provider value={splitContext}>
          <ThreadDetailHeader
            environmentId={null}
            actionsMenu={({ includeResponsiveActions, headerActions }) => (
              <>
                <span>Thread menu</span>
                {includeResponsiveActions ? (
                  <span>Responsive menu actions</span>
                ) : null}
                {includeResponsiveActions
                  ? headerActions.map(({ key, action }) => (
                      <span key={key}>{`menu: ${action.label}`}</span>
                    ))
                  : null}
              </>
            )}
            isSecondaryPanelOpen={false}
            onClosePane={vi.fn()}
            onToggleSecondaryPanel={vi.fn()}
            thread={HEADER_THREAD}
            threadTitle="Wide split"
            workspaceOpenButton={<button>Open workspace</button>}
          />
        </PaneContext.Provider>
      </>,
    );

    expect(screen.getByText("Open workspace")).not.toBeNull();
    expect(screen.getByText("Commit")).not.toBeNull();
    expect(screen.getByText("Thread menu")).not.toBeNull();
    expect(screen.queryByText("Responsive menu actions")).toBeNull();
    expect(screen.queryByText("menu: Commit")).toBeNull();
  });

  it("keeps each of several header actions independently enabled in one split button", async () => {
    const runs = { Ship: vi.fn(), Review: vi.fn(), Deploy: vi.fn() };
    render(
      <>
        <HeaderActionCollectors
          registrations={[
            headerAction("Deploy", 3, false, runs.Deploy),
            headerAction("Ship", 1, true, runs.Ship),
            headerAction("Review", 2, true, runs.Review),
          ]}
        />
        <PaneContext.Provider value={PANE_CONTEXT}>
          <ThreadDetailHeader
            environmentId={null}
            actionsMenu={null}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            thread={HEADER_THREAD}
            threadTitle="Several header actions"
          />
        </PaneContext.Provider>
      </>,
    );

    const ship = await screen.findByRole("button", { name: "Ship" });
    expect(ship.hasAttribute("disabled")).toBe(true);
    const more = screen.getByRole("button", { name: "More actions" });
    expect(more.hasAttribute("disabled")).toBe(false);
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["Review", "Deploy"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Review" }));
    expect(runs.Review).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Deploy" }));
    expect(runs.Deploy).toHaveBeenCalledTimes(1);
    expect(runs.Ship).not.toHaveBeenCalled();
  });

  const REVIEW_ACTION = {
    label: "Review",
    icon: "FileDiff",
    detail: "Open the diff review panel",
    variant: "default",
  } as const;
  const BLOCK_ACTION = {
    label: "Block merge",
    icon: "GitBranch",
    detail: "Advisor found a blocking issue",
    variant: "destructive",
  } as const;

  it.each([
    { name: "one action", actions: [BLOCK_ACTION] },
    { name: "a split button", actions: [REVIEW_ACTION, BLOCK_ACTION] },
    {
      name: "a destructive main action",
      actions: [BLOCK_ACTION, REVIEW_ACTION],
    },
  ])(
    "shows each header action's icon, detail and variant on desktop with $name, as its menu row does",
    async ({ actions }) => {
      render(
        <TooltipProvider>
          <HeaderActionCollectors
            registrations={actions.map((action, order) => ({
              id: action.icon,
              placement: "header",
              group: "release",
              order,
              title: action.label,
              icon: action.icon,
              item: () => ({ ...action, run: () => {} }),
            }))}
          />
          <PaneContext.Provider value={PANE_CONTEXT}>
            <ThreadDetailHeader
              environmentId={null}
              actionsMenu={null}
              isSecondaryPanelOpen={false}
              onToggleSecondaryPanel={vi.fn()}
              thread={HEADER_THREAD}
              threadTitle="Header action presentation"
            />
          </PaneContext.Provider>
        </TooltipProvider>,
      );

      const [main, ...rest] = actions;
      const button = await screen.findByRole("button", { name: main.label });
      expect(button.querySelector(`[data-icon="${main.icon}"]`)).not.toBeNull();
      expect(button.classList.contains("text-destructive")).toBe(
        main.variant === "destructive",
      );
      fireEvent.keyDown(document, { key: "Tab" });
      act(() => button.focus());
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        main.detail,
      );
      if (rest.length === 0) return;
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "More actions" }),
        { button: 0, ctrlKey: false },
      );
      const rows = screen.getAllByRole("menuitem");
      expect(
        rows.map((row) => ({
          text: row.textContent,
          icon: row.querySelector("[data-icon]")?.getAttribute("data-icon"),
          destructive: row.className.includes("text-destructive"),
        })),
      ).toEqual(
        rest.map((action) => ({
          text: `${action.label}${action.detail}`,
          icon: action.icon,
          destructive: action.variant === "destructive",
        })),
      );
    },
  );

  it("renders serialized mentions in the thread title as pills", () => {
    const { container } = render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          environmentId={null}
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          thread={HEADER_THREAD}
          threadTitle="Review @docs/foo.test.ts with @thread:thr_worker"
        />
      </PaneContext.Provider>,
    );

    expect(screen.getByTitle("docs/foo.test.ts")).not.toBeNull();
    expect(screen.getByText("thr_worker")).not.toBeNull();
    expect(
      container.querySelectorAll('[data-prompt-mention="true"]'),
    ).toHaveLength(2);
    expect(screen.queryByText("@thread:thr_worker")).toBeNull();
  });

  it("renders a raw thread id in the title as an unlinked mention pill", () => {
    const mentionedThread = makeThreadListEntry({
      id: "thr_dcwivn5n8w",
      projectId: "proj_target",
      title: "Raw title target",
      titleFallback: "Raw title target",
    });

    render(
      <ThreadTitleMentionResourcesProvider
        sectionNamesById={new Map()}
        projectNamesById={new Map()}
        threadById={new Map([[mentionedThread.id, mentionedThread]])}
      >
        <PaneContext.Provider value={PANE_CONTEXT}>
          <ThreadDetailHeader
            environmentId={null}
            actionsMenu={null}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            thread={HEADER_THREAD}
            threadTitle="Continue from thr_dcwivn5n8w docs/foo.ts"
          />
        </PaneContext.Provider>
      </ThreadTitleMentionResourcesProvider>,
    );

    const pill = screen.getByText("Raw title target");
    expect(pill.closest('[data-prompt-mention="true"]')).not.toBeNull();
    expect(pill.closest("a")).toBeNull();
    expect(screen.queryByText("thr_dcwivn5n8w")).toBeNull();
    expect(screen.getByText(/docs\/foo\.ts/u)).not.toBeNull();
  });

  it.each([
    ["straight closing quote", 'Review "thr_dcwivn5n8w."'],
    ["curly closing quote", "Review “thr_dcwivn5n8w.”"],
  ])(
    "renders a sentence-final raw id before a %s in a title",
    (_label, title) => {
      const mentionedThread = makeThreadListEntry({
        id: "thr_dcwivn5n8w",
        projectId: "proj_target",
        title: "Quoted title target",
        titleFallback: "Quoted title target",
      });

      render(
        <ThreadTitleMentionResourcesProvider
          sectionNamesById={new Map()}
          projectNamesById={new Map()}
          threadById={new Map([[mentionedThread.id, mentionedThread]])}
        >
          <PaneContext.Provider value={PANE_CONTEXT}>
            <ThreadDetailHeader
              environmentId={null}
              actionsMenu={null}
              isSecondaryPanelOpen={false}
              onToggleSecondaryPanel={vi.fn()}
              thread={HEADER_THREAD}
              threadTitle={title}
            />
          </PaneContext.Provider>
        </ThreadTitleMentionResourcesProvider>,
      );

      const pill = screen.getByText("Quoted title target");
      expect(pill.closest('[data-prompt-mention="true"]')).not.toBeNull();
      expect(pill.closest("a")).toBeNull();
      expect(screen.queryByText("thr_dcwivn5n8w")).toBeNull();
    },
  );

  it("leaves raw-id path, extension, and overlong continuations literal in titles", () => {
    const resolveMentions = vi
      .spyOn(sdk.threads, "resolveMentions")
      .mockResolvedValue([]);
    const title = [
      "thr_dcwivn5n8w.md",
      "thr_dcwivn5n8w/path",
      "thr_dcwivn5n8w2",
      "/tmp/thr_dcwivn5n8w",
      "docs/thr_dcwivn5n8w",
      "C:\\tmp\\thr_dcwivn5n8w",
      "docs\\thr_dcwivn5n8w",
      "thr_dcwivn5n8w\\logs",
    ].join(" ");
    const mentionedThread = makeThreadListEntry({
      id: "thr_dcwivn5n8w",
      title: "Should not render",
      titleFallback: "Should not render",
    });

    const { container } = render(
      <ThreadTitleMentionResourcesProvider
        sectionNamesById={new Map()}
        projectNamesById={new Map()}
        threadById={new Map([[mentionedThread.id, mentionedThread]])}
      >
        <PaneContext.Provider value={PANE_CONTEXT}>
          <ThreadDetailHeader
            environmentId={null}
            actionsMenu={null}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            thread={HEADER_THREAD}
            threadTitle={title}
          />
        </PaneContext.Provider>
      </ThreadTitleMentionResourcesProvider>,
    );

    expect(container.textContent).toContain(title);
    expect(container.querySelector('[data-prompt-mention="true"]')).toBeNull();
    expect(resolveMentions).not.toHaveBeenCalled();
  });

  it("leaves an unresolvable raw thread id literal in a title", async () => {
    const resolveMentions = vi
      .spyOn(sdk.threads, "resolveMentions")
      .mockResolvedValue([]);
    const { container } = render(
      <ThreadTitleMentionResourcesProvider
        sectionNamesById={new Map()}
        projectNamesById={new Map()}
        threadById={new Map()}
      >
        <PaneContext.Provider value={PANE_CONTEXT}>
          <ThreadDetailHeader
            environmentId={null}
            actionsMenu={null}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            thread={HEADER_THREAD}
            threadTitle="Unknown thr_2222222222"
          />
        </PaneContext.Provider>
      </ThreadTitleMentionResourcesProvider>,
    );

    await waitFor(() => expect(resolveMentions).toHaveBeenCalledTimes(1));
    expect(container.textContent).toContain("thr_2222222222");
    expect(container.querySelector('[data-prompt-mention="true"]')).toBeNull();
  });

  it("edits the title inline after a double click and commits on Enter", async () => {
    mocks.renameThreadAsync.mockResolvedValue(undefined);
    render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          environmentId={null}
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          thread={HEADER_THREAD}
          threadTitle="Focused thread"
        />
      </PaneContext.Provider>,
    );

    fireEvent.doubleClick(screen.getByText("Focused thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    expect(input).toHaveProperty("value", "Focused thread");
    expect(screen.queryByText("Focused thread")).toBeNull();

    fireEvent.change(input, { target: { value: "Renamed thread" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(mocks.renameThreadAsync).toHaveBeenCalledWith(
        THREAD_ID,
        "Renamed thread",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull(),
    );
    expect(screen.getByText("Focused thread")).not.toBeNull();
  });

  it("discards an unsaved header draft when switching threads", async () => {
    const header = (threadId: string, threadTitle: string) => (
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          environmentId={null}
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          thread={{ ...HEADER_THREAD, id: threadId }}
          threadTitle={threadTitle}
        />
      </PaneContext.Provider>
    );
    const { rerender } = render(header(THREAD_ID, "Focused thread"));

    fireEvent.doubleClick(screen.getByText("Focused thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    fireEvent.change(input, { target: { value: "Unsaved draft" } });

    rerender(header("thr_other", "Other thread"));

    expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();
    expect(screen.getByText("Other thread")).not.toBeNull();
    expect(mocks.renameThreadAsync).not.toHaveBeenCalled();

    fireEvent.doubleClick(screen.getByText("Other thread"));
    expect(
      await screen.findByRole("textbox", { name: "Thread name" }),
    ).toHaveProperty("value", "Other thread");
  });

  it("keeps the header title out of the macOS window-drag region so double click renames", async () => {
    window.bbDesktop = createBbDesktopApi({
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    });
    render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          environmentId={null}
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          thread={HEADER_THREAD}
          threadTitle="Focused thread"
        />
      </PaneContext.Provider>,
    );

    const title = screen.getByText("Focused thread").closest("p");
    expect(title?.className).toContain("[-webkit-app-region:no-drag]");

    fireEvent.doubleClick(screen.getByText("Focused thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    expect(input.closest("p")?.className).toContain(
      "[-webkit-app-region:no-drag]",
    );
  });

  it("places the window toggle's reserved slot over the title-bar toggle so its whole box stays clickable", () => {
    window.bbDesktop = createBbDesktopApi({
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    });
    const { container } = render(
      <MemoryRouter>
        <SidebarProvider framed>
          <PaneContext.Provider
            value={{ ...PANE_CONTEXT, reservesWindowPanelToggle: true }}
          >
            <ThreadDetailHeader
              environmentId={null}
              actionsMenu={null}
              isSecondaryPanelOpen={false}
              onToggleSecondaryPanel={vi.fn()}
              thread={HEADER_THREAD}
              threadTitle="Pinned toggle"
            />
          </PaneContext.Provider>
        </SidebarProvider>
      </MemoryRouter>,
    );

    const slot = container.querySelector(
      "span[aria-hidden].header-icon-button",
    );
    expect(slot).not.toBeNull();
    const classes = slot?.className.split(" ") ?? [];
    for (const token of MACOS_TITLE_BAR_TRAILING_TOGGLE_CLASS.split(" ")) {
      expect(classes).toContain(token);
    }
  });

  it("does not start a pane drag while the header title is being edited", async () => {
    const beginPaneDrag = vi.fn();
    render(
      <PaneContext.Provider
        value={{
          ...PANE_CONTEXT,
          isSplitPane: true,
          beginPaneDrag,
        }}
      >
        <ThreadDetailHeader
          environmentId={null}
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          thread={HEADER_THREAD}
          threadTitle="Focused thread"
        />
      </PaneContext.Provider>,
    );

    fireEvent.doubleClick(screen.getByText("Focused thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    const titleRow = input.closest("p");
    if (titleRow === null) {
      throw new Error("Expected the editor inside the header title row");
    }
    fireEvent.pointerDown(titleRow, { button: 0 });

    expect(beginPaneDrag).not.toHaveBeenCalled();
  });

  function renderWithMenuArgs(focused = true) {
    const menuArgs: { current: ThreadDetailHeaderActionsMenuArgs | null } = {
      current: null,
    };
    render(
      <AppCommandProvider>
        <PaneContext.Provider value={{ ...PANE_CONTEXT, isFocused: focused }}>
          <ThreadDetailHeader
            environmentId={null}
            actionsMenu={(args) => {
              menuArgs.current = args;
              return null;
            }}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            thread={HEADER_THREAD}
            threadTitle="Focused thread"
          />
        </PaneContext.Provider>
      </AppCommandProvider>,
    );
    return menuArgs;
  }

  async function expectRenamePresentation(outcome: RenamePresentationOutcome) {
    if (outcome === "none") {
      expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();
      return;
    }
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    expect(input).toHaveProperty("value", "Focused thread");
    expect(
      input.closest('[role="dialog"]') === null ? "inline" : "dialog",
    ).toBe(outcome);
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull(),
    );
  }

  it("renames inline from the actions menu once the menu has closed on desktop", async () => {
    const menuArgs = renderWithMenuArgs();
    menuArgs.current?.requestRename(THREAD_ID);
    expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();
    const closeEvent = new Event("focusout", { cancelable: true });
    menuArgs.current?.onCloseAutoFocus(closeEvent);

    expect(closeEvent.defaultPrevented).toBe(true);
    expect(
      await screen.findByRole("textbox", { name: "Thread name" }),
    ).toHaveProperty("value", "Focused thread");
  });

  it.each(RENAME_PRESENTATION_CASES)(
    "presents rename from the menu, shortcut, and double click for compact=$compact coarse=$coarse",
    async ({ compact, coarse, menu, direct, doubleClick }) => {
      viewportState.isCompactViewport = compact;
      viewportState.isPointerCoarse = coarse;
      const menuArgs = renderWithMenuArgs();
      menuArgs.current?.requestRename(THREAD_ID);
      menuArgs.current?.onCloseAutoFocus(
        new Event("focusout", { cancelable: true }),
      );
      await expectRenamePresentation(menu);
      fireEvent.keyDown(window, {
        key: "R",
        code: "KeyR",
        ctrlKey: true,
        shiftKey: true,
      });
      await expectRenamePresentation(direct);
      fireEvent.doubleClick(screen.getByText("Focused thread"));
      await expectRenamePresentation(doubleClick);
    },
  );

  it("saves a dialog rename through the thread rename mutation", async () => {
    viewportState.isPointerCoarse = true;
    mocks.renameThreadAsync.mockResolvedValue(undefined);
    renderWithMenuArgs();
    fireEvent.keyDown(window, {
      key: "R",
      code: "KeyR",
      ctrlKey: true,
      shiftKey: true,
    });
    const dialog = await screen.findByRole("dialog", { name: "Rename thread" });
    fireEvent.change(screen.getByRole("textbox", { name: "Thread name" }), {
      target: { value: "  From dialog  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename thread" }));

    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(mocks.renameThreadAsync).toHaveBeenCalledExactlyOnceWith(
      THREAD_ID,
      "From dialog",
    );
  });

  it.each([
    [true, true],
    [false, false],
  ])(
    "starts the inline rename from the rename command when focused=%s",
    async (focused, edits) => {
      renderWithMenuArgs(focused);
      fireEvent.keyDown(window, {
        key: "R",
        code: "KeyR",
        ctrlKey: true,
        shiftKey: true,
      });
      if (edits) {
        expect(
          await screen.findByRole("textbox", { name: "Thread name" }),
        ).not.toBeNull();
      } else {
        expect(
          screen.queryByRole("textbox", { name: "Thread name" }),
        ).toBeNull();
      }
    },
  );
});

describe("experimental_threadHeaderTitle", () => {
  function Breadcrumb(props: ExperimentalThreadHeaderTitleProps) {
    return (
      <span data-testid="plugin-title" data-props={JSON.stringify(props)}>
        <button type="button">acme</button>
        <span> › feature-x</span>
      </span>
    );
  }

  function Crashes(): never {
    throw new Error("title crashed");
  }

  function registerTitles(
    pluginId: string,
    setup: Parameters<typeof definePluginApp>[0],
  ) {
    setPluginSlotRegistrations(
      pluginId,
      collectPluginAppRegistrations(definePluginApp(setup)),
    );
  }

  function renderHeader(
    pane: Partial<PaneContextValue> = {},
    actionsMenu: ThreadDetailHeaderActionsMenuArgs[] = [],
  ) {
    return render(
      <AppCommandProvider>
        <PaneContext.Provider value={{ ...PANE_CONTEXT, ...pane }}>
          <ThreadDetailHeader
            environmentId="env_header"
            actionsMenu={(args) => {
              actionsMenu.push(args);
              return (
                <button type="button" aria-label="Thread actions">
                  ···
                </button>
              );
            }}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            thread={HEADER_THREAD}
            threadTitle="Core title"
          />
        </PaneContext.Provider>
      </AppCommandProvider>,
    );
  }

  it("replaces the title text and keeps the actions menu and right-panel toggle", () => {
    registerTitles("conductor", (app) => {
      app.slots.experimental_threadHeaderTitle({
        id: "breadcrumb",
        component: Breadcrumb,
      });
    });
    renderHeader();

    const title = screen.getByTestId("plugin-title");
    expect(JSON.parse(title.dataset.props ?? "null")).toEqual({
      threadId: THREAD_ID,
      projectId: "proj_header",
      environment: { id: "env_header" },
    });
    expect(screen.queryByText("Core title")).toBeNull();
    expect(title.closest("p")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Thread actions" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Show right panel" }),
    ).not.toBeNull();
  });

  it("uses the first plugin's title in plugin order", () => {
    registerTitles("zeta", (app) => {
      app.slots.experimental_threadHeaderTitle({
        id: "late",
        component: () => <span>Zeta title</span>,
      });
    });
    registerTitles("alpha", (app) => {
      app.slots.experimental_threadHeaderTitle({
        id: "early",
        component: () => <span>Alpha title</span>,
      });
    });
    renderHeader();

    expect(screen.getByText("Alpha title")).not.toBeNull();
    expect(screen.queryByText("Zeta title")).toBeNull();
  });

  it("falls back to the core title when the plugin title crashes", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    registerTitles("conductor", (app) => {
      app.slots.experimental_threadHeaderTitle({
        id: "breadcrumb",
        component: Crashes,
      });
    });
    renderHeader();

    expect(screen.getByText("Core title")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Thread actions" }),
    ).not.toBeNull();
  });

  it("shows the rename editor while renaming and the plugin title after", async () => {
    registerTitles("conductor", (app) => {
      app.slots.experimental_threadHeaderTitle({
        id: "breadcrumb",
        component: Breadcrumb,
      });
    });
    const menuArgs: ThreadDetailHeaderActionsMenuArgs[] = [];
    renderHeader({}, menuArgs);

    fireEvent.doubleClick(screen.getByTestId("plugin-title"));
    expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();

    menuArgs.at(-1)?.requestRename(THREAD_ID);
    menuArgs
      .at(-1)
      ?.onCloseAutoFocus(new Event("focusout", { cancelable: true }));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    expect(input).toHaveProperty("value", "Core title");
    expect(screen.queryByTestId("plugin-title")).toBeNull();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(await screen.findByTestId("plugin-title")).not.toBeNull();
  });

  it("starts a pane drag from the title but not from its controls", () => {
    registerTitles("conductor", (app) => {
      app.slots.experimental_threadHeaderTitle({
        id: "breadcrumb",
        component: Breadcrumb,
      });
    });
    const beginPaneDrag = vi.fn();
    renderHeader({ isSplitPane: true, beginPaneDrag });

    fireEvent.pointerDown(screen.getByRole("button", { name: "acme" }), {
      button: 0,
    });
    expect(beginPaneDrag).not.toHaveBeenCalled();

    fireEvent.pointerDown(screen.getByText("› feature-x"), { button: 0 });
    expect(beginPaneDrag).toHaveBeenCalledOnce();
  });
});
