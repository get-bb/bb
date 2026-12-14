// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render as renderReact,
  screen,
  waitFor,
} from "@testing-library/react";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import { buildBridgeInjectionScript } from "@bb/mobile-bridge";
import { defaultAppSettings } from "@bb/domain";
import { Popover, PopoverContent, PopoverTrigger } from "@bb/shared-ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@bb/shared-ui/tooltip";
import { createPortal } from "react-dom";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { resetNativeShellForTests } from "@/lib/native-shell";
import {
  useEffect,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Link, MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { AppLayout } from "./AppLayout";
import {
  BOOK_FOLD_QUERY,
  PAGE_PAIR_QUERY,
  useBookFoldPanelRegistration,
} from "@/lib/book-fold";
import { setCompactSecondaryPanelPresentation } from "@/components/ui/secondary-panel-shelf-visibility";
import { beginSplitDrag } from "@/lib/split-drag";

import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";

function render(ui: ReactNode) {
  return renderReact(ui, { wrapper: createQueryClientTestHarness().wrapper });
}

const useThreadDetailBootstrapMock = vi.hoisted(() =>
  vi.fn(
    (): {
      data?: { projectId: string };
      isError: boolean;
      isSuccess: boolean;
    } => ({ isError: false, isSuccess: false }),
  ),
);

const sidebarThreadsMock = vi.hoisted(() => {
  const threads: import("@bb/domain").ThreadListEntry[] = [];
  return {
    threads,
    page: undefined as import("@bb/server-contract").SidebarBootstrapResponse["page"],
  };
});

const SIDEBAR_WIDTH_STORAGE_KEY = "bb.sidebar.width";
const SIDEBAR_OPEN_STORAGE_KEY = "bb.sidebar.open";
const APP_ROUTE = "/projects/proj_one/threads/thr_one?message=12#event-12";
const SETTINGS_ROUTE = "/settings/providers/codex?tab=models#preferred";
const PLUGINS_ROUTE = "/plugins/ui-patterns?tab=settings#source";
const SECONDARY_ROUTES = [SETTINGS_ROUTE, PLUGINS_ROUTE];

vi.mock("./AppLayoutSidebar", async () => {
  const { Sidebar } = await vi.importActual<
    typeof import("@/components/ui/sidebar")
  >("@/components/ui/sidebar");
  return {
    AppLayoutSidebar: ({
      onResizeStart,
    }: {
      onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
    }) => (
      <Sidebar>
        <div data-testid="sidebar-body">App sidebar</div>
        <div data-testid="resize-handle" onPointerDown={onResizeStart} />
      </Sidebar>
    ),
  };
});

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      experiments: {},
      generalSettings: defaultAppSettings,
      keybindings: [
        {
          command: "app.back",
          desktopOnly: false,
          shortcut: {
            key: "Escape",
            mod: false,
            meta: false,
            control: false,
            alt: false,
            shift: false,
          },
          when: { all: ["mainSurface"], none: ["modalOpen"] },
        },
      ],
    },
  }),
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: false }),
  useLocalHostDaemonAccess: () => ({ accessState: "unavailable" }),
}));

vi.mock("@/hooks/usePluginSafeModeCommands", () => ({
  usePluginSafeModeCommands: () => undefined,
}));

vi.mock("@/components/project/ProjectActionsProvider", () => ({
  ProjectActionsProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/hooks/mutations/thread-state-mutations", () => ({}));

vi.mock("@/components/thread/ThreadActionsProvider", () => ({
  ThreadActionsProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/components/dialogs/ProjectPathDialog", () => ({
  ProjectPathDialog: () => null,
}));

vi.mock("./AppPageHeader", () => ({
  HEADER_ICON_BUTTON_CLASS: "header-icon-button",
  AppPageHeader: () => <header />,
}));

vi.mock("@/lib/bb-desktop", () => ({
  BROWSER_SIDEBAR_TRIGGER_INSET_CLASS: "",
  CHROME_ROW_CLASS: "",
  DEFAULT_DESKTOP_WINDOW_STATE: { isFullScreen: false },
  MACOS_CHROME_CONTROL_AXIS_CLASS: "",
  MACOS_CHROME_CONTROL_NO_DRAG_CLASS: "",
  MACOS_TITLE_BAR_CONTROL_AXIS_CLASS: "",
  MACOS_TITLE_BAR_CONTROL_SIZE_CLASS: "",
  MACOS_TITLE_BAR_PINNED_TOGGLE_CLASS: "",
  MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS: "",
  MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS: "",
  MACOS_WINDOW_DRAG_CLASS: "",
  MACOS_WINDOW_NO_DRAG_CLASS: "",
  getBbDesktopInfo: () => null,
  shouldReserveMacosTrafficLights: () => false,
  shouldUseMacosDesktopChrome: () => false,
}));

vi.mock("@/lib/favicon-color-preference", () => ({
  useFaviconBadge: vi.fn(),
}));

vi.mock("@/hooks/useQuickCreateProject", () => ({
  useQuickCreateProjectController: () => ({
    hostId: null,
    hostName: null,
    isCreating: false,
    platform: "darwin",
    projectPathDialog: { onOpenChange: vi.fn(), target: null },
    submitProjectPath: vi.fn(),
  }),
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({
    data: {
      sections: [
        { id: "sec_planning", name: "Planning" },
        { id: "sec_building", name: "Building" },
      ],
      personalProject: {
        id: "proj_personal",
        kind: "personal",
        name: "Personal",
        sources: [],
        threads: sidebarThreadsMock.threads,
        defaultExecutionOptions: null,
        createdAt: 1,
        updatedAt: 1,
      },
      projects: [],
      page: sidebarThreadsMock.page,
    },
    isError: false,
    isSuccess: true,
  }),
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  useArchivedThreads: () => ({ data: undefined }),
  useChildThreads: () => ({ data: undefined }),
  didThreadDetailBootstrapRefreshAfterMount: () => true,
  useThread: () => ({ data: undefined }),
  useThreadDetailBootstrap: useThreadDetailBootstrapMock,
  useThreadPendingInteractions: () => ({ data: undefined }),
}));

function widthVar(element: Element | null): string {
  if (!(element instanceof HTMLElement)) throw new Error("missing element");
  return element.style.getPropertyValue("--sidebar-width");
}

function getRoot(): HTMLElement {
  const root = document.querySelector('[data-testid="app-layout-root"]');
  if (!(root instanceof HTMLElement)) throw new Error("missing app root");
  return root;
}

function RouteContent() {
  const location = useLocation();
  return (
    <>
      <div data-testid="location">
        {location.pathname}
        {location.search}
        {location.hash}
      </div>
      {SECONDARY_ROUTES.map((route) => (
        <Link key={route} to={route}>
          {route}
        </Link>
      ))}
    </>
  );
}

function layoutTree(initialPath: string, children: ReactNode) {
  return (
    <MemoryRouter initialEntries={[initialPath]}>
      <AppCommandProvider>
        <AppLayout>
          <RouteContent />
          {children}
        </AppLayout>
      </AppCommandProvider>
    </MemoryRouter>
  );
}

function renderLayout(initialPath = "/", children: ReactNode = null) {
  return render(layoutTree(initialPath, children));
}

beforeEach(() => {
  sidebarThreadsMock.threads = [];
  sidebarThreadsMock.page = undefined;
  window.localStorage.clear();
  window.sessionStorage.clear();
  useThreadDetailBootstrapMock.mockReset();
  useThreadDetailBootstrapMock.mockReturnValue({
    isError: false,
    isSuccess: false,
  });
});

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  setCompactSecondaryPanelPresentation("closed");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("canonical thread routes", () => {
  it.each([
    [
      "/threads/thr_one?message=12#event-12",
      "/projects/proj_actual/threads/thr_one?message=12#event-12",
    ],
    [
      "/projects/proj_wrong/threads/thr_one?panel=files#diff",
      "/projects/proj_actual/threads/thr_one?panel=files#diff",
    ],
  ])("redirects %s to the thread's project route", async (route, expected) => {
    useThreadDetailBootstrapMock.mockReturnValue({
      data: { projectId: "proj_actual" },
      isError: false,
      isSuccess: true,
    });

    renderLayout(route);

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(expected),
    );
  });

  it("keeps the layout mounted while redirecting to the thread's project route", async () => {
    let mounts = 0;
    function MountCounter() {
      useEffect(() => {
        mounts += 1;
      }, []);
      return null;
    }
    const view = renderLayout("/threads/thr_one", <MountCounter />);
    useThreadDetailBootstrapMock.mockReturnValue({
      data: { projectId: "proj_actual" },
      isError: false,
      isSuccess: true,
    });

    view.rerender(layoutTree("/threads/thr_one", <MountCounter />));

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/projects/proj_actual/threads/thr_one",
      ),
    );
    expect(mounts).toBe(1);
  });

  it("keeps an already canonical thread route", () => {
    useThreadDetailBootstrapMock.mockReturnValue({
      data: { projectId: "proj_one" },
      isError: false,
      isSuccess: true,
    });

    renderLayout(APP_ROUTE);

    expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);
  });
});

describe("AppLayout Back to app", () => {
  it.each([...SECONDARY_ROUTES, "/plugins/drag-test/panel"])(
    "keeps %s open when a split drag cancels sidebar reordering",
    (route) => {
      setPluginSlotRegistrations(
        "drag-test",
        makePluginRegistrationSet({
          navPanels: [
            {
              id: "panel",
              title: "Drag test",
              path: "panel",
              icon: "House",
              component: () => null,
              experimental_sidebar: () => null,
            },
          ],
        }),
      );
      renderLayout(route);
      const originalElementsFromPoint = document.elementsFromPoint;
      document.elementsFromPoint = () => [];
      const onEnd = vi.fn();
      try {
        beginSplitDrag({
          ghostLabel: "Panel tab",
          cancelSidebarReorderOnEngage: true,
          shouldEngage: () => true,
          decide: () => null,
          onDrop: vi.fn(),
          onEnd,
        });
        fireEvent.pointerMove(window, { clientX: 500, clientY: 300 });
        expect(screen.getByTestId("location").textContent).toBe(route);
        expect(document.body.style.cursor).toBe("grabbing");

        fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
        expect(onEnd).toHaveBeenCalledWith({ dropped: false });
        expect(screen.getByTestId("location").textContent).toBe(route);

        fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
        expect(screen.getByTestId("location").textContent).toBe("/");
      } finally {
        fireEvent.pointerCancel(window);
        fireEvent.click(document.body);
        document.elementsFromPoint = originalElementsFromPoint;
      }
    },
  );

  it.each(SECONDARY_ROUTES)(
    "returns from %s with the remembered query and hash, then releases Escape",
    (route) => {
      renderLayout(APP_ROUTE);
      fireEvent.click(screen.getByRole("link", { name: route }));
      expect(screen.getByTestId("location").textContent).toBe(route);

      expect(fireEvent.keyDown(document, { key: "Escape" })).toBe(false);
      expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);

      expect(fireEvent.keyDown(document, { key: "Escape" })).toBe(true);
      expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);
    },
  );

  it("returns from Settings to Plugins before returning to the core app", () => {
    renderLayout(APP_ROUTE);
    fireEvent.click(screen.getByRole("link", { name: PLUGINS_ROUTE }));
    fireEvent.click(screen.getByRole("link", { name: SETTINGS_ROUTE }));

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("location").textContent).toBe(PLUGINS_ROUTE);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);
  });

  it.each(SECONDARY_ROUTES)(
    "returns to the root when opened directly at %s",
    (route) => {
      renderLayout(route);

      fireEvent.keyDown(document, { key: "Escape" });

      expect(screen.getByTestId("location").textContent).toBe("/");
    },
  );

  it("closes a real popover on the first Escape and returns on the second", async () => {
    renderLayout(
      APP_ROUTE,
      <Popover>
        <PopoverTrigger>Open picker</PopoverTrigger>
        <PopoverContent aria-label="Test picker">
          <button type="button">Picker action</button>
        </PopoverContent>
      </Popover>,
    );
    fireEvent.click(screen.getByRole("link", { name: SETTINGS_ROUTE }));
    fireEvent.click(screen.getByRole("button", { name: "Open picker" }));
    const picker = screen.getByRole("dialog", { name: "Test picker" });

    fireEvent.keyDown(picker, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Test picker" })).toBeNull();
    });
    expect(screen.getByTestId("location").textContent).toBe(SETTINGS_ROUTE);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);
  });

  it("does not navigate while a modal is open even if it does not consume Escape", () => {
    renderLayout(
      SETTINGS_ROUTE,
      <div aria-modal="true" data-state="open" role="dialog">
        <button type="button">Modal action</button>
      </div>,
    );

    fireEvent.keyDown(screen.getByRole("button", { name: "Modal action" }), {
      key: "Escape",
    });

    expect(screen.getByTestId("location").textContent).toBe(SETTINGS_ROUTE);
  });

  it("leaves Escape to a focused interaction that consumes it", () => {
    renderLayout(
      SETTINGS_ROUTE,
      <button
        type="button"
        onKeyDown={(event) => {
          if (event.key === "Escape") event.preventDefault();
        }}
      >
        Cancel editing
      </button>,
    );

    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel editing" }), {
      key: "Escape",
    });

    expect(screen.getByTestId("location").textContent).toBe(SETTINGS_ROUTE);
  });
});

describe("AppLayout sidebar state is scoped to this tab", () => {
  function sidebarRoot() {
    const gap = document.querySelector('[data-sidebar="gap"]');
    if (!gap?.parentElement) throw new Error("missing sidebar");
    return gap.parentElement;
  }

  function dispatchCrossTabWrite(key: string, newValue: string) {
    window.localStorage.setItem(key, newValue);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key,
          newValue,
          storageArea: window.localStorage,
        }),
      );
    });
  }

  it("keeps this tab expanded when another tab collapses the sidebar", () => {
    renderLayout();
    expect(sidebarRoot().getAttribute("data-state")).toBe("expanded");

    dispatchCrossTabWrite(SIDEBAR_OPEN_STORAGE_KEY, "false");

    expect(sidebarRoot().getAttribute("data-state")).toBe("expanded");
  });

  it("keeps this tab's width when another tab resizes the sidebar", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    renderLayout();
    const gap = document.querySelector('[data-sidebar="gap"]');
    expect(widthVar(gap)).toBe("320px");

    dispatchCrossTabWrite(SIDEBAR_WIDTH_STORAGE_KEY, "420");

    expect(widthVar(gap)).toBe("320px");
  });
});

function mockMatchingQuery(matchingQuery: string) {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query === matchingQuery,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

function RightPanel({ open, onShow }: { open: boolean; onShow: () => void }) {
  useBookFoldPanelRegistration({ open, show: onShow });
  return null;
}

function sidebarRoot() {
  const gap = document.querySelector('[data-sidebar="gap"]');
  if (!gap?.parentElement) throw new Error("missing sidebar");
  return gap.parentElement;
}

function sidebarButton(name = "Toggle sidebar"): HTMLButtonElement {
  return screen.getByRole("button", { name: new RegExp(`^${name}`, "u") });
}

function holdAnimationFrames(): () => void {
  let frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  return () => {
    const callbacks = frames;
    frames = [];
    act(() => {
      for (const callback of callbacks) callback(0);
    });
  };
}

describe("AppLayout folded like a book", () => {
  function foldLikeABook() {
    mockMatchingQuery(BOOK_FOLD_QUERY);
  }

  it("keeps the list on the leading page of a screen with no right panel", () => {
    window.localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, "false");
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    foldLikeABook();
    renderLayout();

    expect(getRoot().dataset.foldSpread).toBe("list");
    expect(sidebarRoot().getAttribute("data-state")).toBe("expanded");
    expect(widthVar(document.querySelector('[data-sidebar="gap"]'))).toBe(
      "var(--bb-fold-start)",
    );
    expect(sidebarButton().disabled).toBe(true);
  });

  it("swaps the list for the right panel, then floats the list over the thread", () => {
    foldLikeABook();
    const onShow = vi.fn();
    const view = renderLayout("/", <RightPanel open={false} onShow={onShow} />);
    expect(getRoot().dataset.foldSpread).toBe("list");

    fireEvent.click(sidebarButton("Show side panel"));
    expect(onShow).toHaveBeenCalledTimes(1);

    view.rerender(layoutTree("/", <RightPanel open onShow={onShow} />));
    expect(getRoot().dataset.foldSpread).toBe("panel");
    expect(sidebarRoot().getAttribute("data-state")).toBe("collapsed");
    expect(sidebarRoot().getAttribute("data-collapsible")).toBe("offcanvas");
    expect(sidebarRoot().hasAttribute("data-overlay")).toBe(false);

    fireEvent.click(sidebarButton("Show sidebar"));
    expect(sidebarRoot().getAttribute("data-state")).toBe("expanded");
    expect(sidebarRoot().hasAttribute("data-overlay")).toBe(true);
    expect(sidebarButton("Hide sidebar").disabled).toBe(false);

    const scrim = document.querySelector('[data-sidebar="overlay-scrim"]');
    if (!scrim) throw new Error("missing scrim");
    fireEvent.click(scrim);
    expect(sidebarRoot().getAttribute("data-state")).toBe("collapsed");
    expect(sidebarButton("Show sidebar").disabled).toBe(false);
    expect(window.localStorage.getItem(SIDEBAR_OPEN_STORAGE_KEY)).toBeNull();
  });

  it("puts the floating list away on Escape", () => {
    foldLikeABook();
    renderLayout("/", <RightPanel open onShow={() => {}} />);
    fireEvent.click(sidebarButton("Show sidebar"));
    expect(sidebarRoot().hasAttribute("data-overlay")).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });

    expect(sidebarRoot().getAttribute("data-state")).toBe("collapsed");
  });

  it("puts the floating list away when the route changes", () => {
    foldLikeABook();
    renderLayout(APP_ROUTE, <RightPanel open onShow={() => {}} />);
    fireEvent.click(sidebarButton("Show sidebar"));
    expect(sidebarRoot().hasAttribute("data-overlay")).toBe(true);

    fireEvent.click(screen.getByRole("link", { name: SETTINGS_ROUTE }));

    expect(sidebarRoot().getAttribute("data-state")).toBe("collapsed");
    expect(sidebarRoot().hasAttribute("data-overlay")).toBe(false);
  });

  it("paints the first spread in place and lets later swaps animate", () => {
    const nextFrame = holdAnimationFrames();
    foldLikeABook();
    const view = renderLayout("/", <RightPanel open onShow={() => {}} />);
    expect(getRoot().dataset.foldSpread).toBe("panel");
    expect(getRoot().hasAttribute("data-fold-settling")).toBe(true);

    nextFrame();
    nextFrame();

    expect(getRoot().dataset.foldSpread).toBe("panel");
    expect(getRoot().hasAttribute("data-fold-settling")).toBe(false);

    view.rerender(
      layoutTree("/", <RightPanel open={false} onShow={() => {}} />),
    );
    expect(getRoot().dataset.foldSpread).toBe("list");
    expect(getRoot().hasAttribute("data-fold-settling")).toBe(false);
  });

  it("returns to the stored sidebar when the screen opens flat", () => {
    window.localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, "false");
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    renderLayout("/", <RightPanel open onShow={() => {}} />);

    expect(getRoot().dataset.foldSpread).toBeUndefined();
    expect(getRoot().hasAttribute("data-fold-settling")).toBe(false);
    expect(sidebarRoot().getAttribute("data-state")).toBe("collapsed");
    expect(widthVar(document.querySelector('[data-sidebar="gap"]'))).toBe(
      "320px",
    );
    expect(sidebarButton().disabled).toBe(false);
  });
});

describe("AppLayout on a narrow touch screen that reports no fold", () => {
  function pairPages() {
    mockMatchingQuery(PAGE_PAIR_QUERY);
  }

  it("keeps the list beside the thread, at its stored state, while no panel is open", () => {
    window.localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, "true");
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    pairPages();
    const onShow = vi.fn();
    renderLayout("/", <RightPanel open={false} onShow={onShow} />);

    expect(getRoot().dataset.foldSpread).toBeUndefined();
    expect(sidebarRoot().getAttribute("data-state")).toBe("expanded");
    expect(widthVar(document.querySelector('[data-sidebar="gap"]'))).toBe(
      "320px",
    );

    fireEvent.click(sidebarButton("Toggle sidebar"));
    expect(onShow).not.toHaveBeenCalled();
    expect(sidebarRoot().getAttribute("data-state")).toBe("collapsed");
    expect(getRoot().dataset.foldSpread).toBeUndefined();
  });

  it("keeps its sidebar button on a screen with no right panel", () => {
    pairPages();
    renderLayout();

    expect(getRoot().dataset.foldSpread).toBeUndefined();
    expect(sidebarButton("Toggle sidebar").disabled).toBe(false);
  });

  it("gives an open panel the trailing page and floats the list, at its stored width, over the thread", () => {
    window.localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, "true");
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    pairPages();
    renderLayout("/", <RightPanel open onShow={() => {}} />);

    expect(getRoot().dataset.foldSpread).toBe("panel");
    expect(sidebarRoot().getAttribute("data-state")).toBe("collapsed");
    expect(sidebarRoot().getAttribute("data-collapsible")).toBe("offcanvas");

    fireEvent.click(sidebarButton("Show sidebar"));
    expect(sidebarRoot().getAttribute("data-state")).toBe("expanded");
    expect(sidebarRoot().hasAttribute("data-overlay")).toBe(true);
    expect(widthVar(document.querySelector('[data-sidebar="gap"]'))).toBe(
      "320px",
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(sidebarRoot().getAttribute("data-state")).toBe("collapsed");
    expect(window.localStorage.getItem(SIDEBAR_OPEN_STORAGE_KEY)).toBe("true");
  });

  it("swaps the pages in one step when the panel opens or closes", () => {
    const nextFrame = holdAnimationFrames();
    pairPages();
    const view = renderLayout(
      "/",
      <RightPanel open={false} onShow={() => {}} />,
    );
    expect(getRoot().hasAttribute("data-fold-settling")).toBe(false);

    view.rerender(layoutTree("/", <RightPanel open onShow={() => {}} />));
    expect(getRoot().dataset.foldSpread).toBe("panel");
    expect(getRoot().hasAttribute("data-fold-settling")).toBe(true);
    nextFrame();
    nextFrame();
    expect(getRoot().hasAttribute("data-fold-settling")).toBe(false);

    view.rerender(
      layoutTree("/", <RightPanel open={false} onShow={() => {}} />),
    );
    expect(getRoot().dataset.foldSpread).toBeUndefined();
    expect(getRoot().hasAttribute("data-fold-settling")).toBe(true);
    nextFrame();
    nextFrame();
    expect(getRoot().hasAttribute("data-fold-settling")).toBe(false);
  });
});

describe("AppLayout sidebar resize drag", () => {
  let frameCallbacks: FrameRequestCallback[];

  beforeEach(() => {
    frameCallbacks = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frameCallbacks.push(cb);
      return frameCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });

  const DRAG_POINTER = {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    pointerType: "touch",
  };

  function resizeHandle(): Element {
    const handle = document.querySelector('[data-testid="resize-handle"]');
    if (!handle) throw new Error("missing handle");
    return handle;
  }

  function flushFrames() {
    const callbacks = frameCallbacks;
    frameCallbacks = [];
    act(() => {
      for (const callback of callbacks) callback(0);
    });
  }

  it.each(SECONDARY_ROUTES)(
    "finishes resizing before Escape can leave %s",
    (route) => {
      renderLayout(APP_ROUTE);
      fireEvent.click(screen.getByRole("link", { name: route }));
      fireEvent.pointerDown(screen.getByTestId("resize-handle"), {
        ...DRAG_POINTER,
        clientX: 320,
      });
      expect(document.body.classList.contains("sidebar-resizing")).toBe(true);

      fireEvent.keyDown(document, { key: "Escape" });

      expect(document.body.classList.contains("sidebar-resizing")).toBe(false);
      expect(screen.getByTestId("location").textContent).toBe(route);

      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);
    },
  );

  it("writes the live width on the sidebar gap and panel only, never on the app root or body", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    renderLayout();

    const root = getRoot();
    const gap = document.querySelector('[data-sidebar="gap"]');
    const panel = document.querySelector('[data-sidebar="panel"]');
    expect(widthVar(gap)).toBe("320px");
    expect(widthVar(panel)).toBe("320px");
    expect(widthVar(root)).toBe("");
    const rootStyleBefore = root.getAttribute("style");

    const handle = document.querySelector('[data-testid="resize-handle"]');
    if (!handle) throw new Error("missing handle");
    act(() => {
      fireEvent.pointerDown(handle, { ...DRAG_POINTER, clientX: 320 });
    });
    act(() => {
      fireEvent.pointerMove(window, { ...DRAG_POINTER, clientX: 360 });
    });
    flushFrames();

    expect(widthVar(gap)).toBe("360px");
    expect(widthVar(panel)).toBe("360px");
    expect(widthVar(root)).toBe("");
    expect(root.getAttribute("style")).toBe(rootStyleBefore);
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("320");

    act(() => {
      fireEvent.pointerUp(window, DRAG_POINTER);
    });

    expect(widthVar(gap)).toBe("360px");
    expect(widthVar(panel)).toBe("360px");
    expect(widthVar(root)).toBe("");
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("360");
    expect(document.body.classList.contains("sidebar-resizing")).toBe(false);
  });

  it("does not start a drag from a right-click or a second finger", () => {
    renderLayout();

    fireEvent.pointerDown(resizeHandle(), {
      ...DRAG_POINTER,
      button: 2,
      clientX: 320,
    });
    expect(document.body.classList.contains("sidebar-resizing")).toBe(false);

    fireEvent.pointerDown(resizeHandle(), {
      ...DRAG_POINTER,
      pointerId: 2,
      isPrimary: false,
      clientX: 320,
    });
    expect(document.body.classList.contains("sidebar-resizing")).toBe(false);
  });

  it("follows only the pointer that started the drag", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    renderLayout();
    const gap = document.querySelector('[data-sidebar="gap"]');
    act(() => {
      fireEvent.pointerDown(resizeHandle(), { ...DRAG_POINTER, clientX: 320 });
    });

    act(() => {
      fireEvent.pointerMove(window, { pointerId: 2, clientX: 420 });
    });
    flushFrames();
    expect(widthVar(gap)).toBe("320px");

    act(() => {
      fireEvent.pointerUp(window, { pointerId: 2 });
    });
    expect(document.body.classList.contains("sidebar-resizing")).toBe(true);

    act(() => {
      fireEvent.pointerUp(window, DRAG_POINTER);
    });
    expect(document.body.classList.contains("sidebar-resizing")).toBe(false);
  });

  it("keeps the first drag when another pointer presses the handle", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    renderLayout();
    const gap = document.querySelector('[data-sidebar="gap"]');
    act(() => {
      fireEvent.pointerDown(resizeHandle(), { ...DRAG_POINTER, clientX: 320 });
    });
    act(() => {
      fireEvent.pointerDown(resizeHandle(), {
        ...DRAG_POINTER,
        pointerId: 2,
        pointerType: "mouse",
        clientX: 500,
      });
    });

    act(() => {
      fireEvent.pointerMove(window, { ...DRAG_POINTER, clientX: 360 });
    });
    flushFrames();
    expect(widthVar(gap)).toBe("360px");

    act(() => {
      fireEvent.pointerUp(window, DRAG_POINTER);
    });
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("360");
  });

  it("ends a drag whose release was lost when the next touch lands", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    renderLayout();
    const gap = document.querySelector('[data-sidebar="gap"]');
    act(() => {
      fireEvent.pointerDown(resizeHandle(), { ...DRAG_POINTER, clientX: 320 });
    });
    act(() => {
      fireEvent.pointerMove(window, { ...DRAG_POINTER, clientX: 360 });
    });
    flushFrames();

    act(() => {
      fireEvent.pointerDown(document.body, { ...DRAG_POINTER, pointerId: 5 });
    });
    expect(document.body.classList.contains("sidebar-resizing")).toBe(false);
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("360");

    act(() => {
      fireEvent.pointerDown(resizeHandle(), {
        ...DRAG_POINTER,
        pointerId: 6,
        clientX: 360,
      });
    });
    act(() => {
      fireEvent.pointerMove(window, {
        ...DRAG_POINTER,
        pointerId: 6,
        clientX: 380,
      });
    });
    flushFrames();
    expect(widthVar(gap)).toBe("380px");
  });

  it("puts the width back, and stores nothing, when the browser takes the touch for scrolling", () => {
    renderLayout();
    const gap = document.querySelector('[data-sidebar="gap"]');
    const widthBefore = widthVar(gap);
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBeNull();
    act(() => {
      fireEvent.pointerDown(resizeHandle(), { ...DRAG_POINTER, clientX: 320 });
    });
    act(() => {
      fireEvent.pointerMove(window, { ...DRAG_POINTER, clientX: 331 });
    });
    flushFrames();
    expect(widthVar(gap)).not.toBe(widthBefore);

    act(() => {
      fireEvent.pointerCancel(window, DRAG_POINTER);
    });

    expect(widthVar(gap)).toBe(widthBefore);
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBeNull();
    expect(document.body.classList.contains("sidebar-resizing")).toBe(false);
  });

  it("mounts the drag-guard overlay after the app root and gives it the resize cursor", () => {
    renderLayout();
    const root = getRoot();
    expect(
      document.querySelector('[data-testid="iframe-drag-guard-overlay"]'),
    ).toBeNull();

    const handle = document.querySelector('[data-testid="resize-handle"]');
    if (!handle) throw new Error("missing handle");
    act(() => {
      fireEvent.pointerDown(handle, { ...DRAG_POINTER, clientX: 320 });
    });

    const overlay = document.querySelector(
      '[data-testid="iframe-drag-guard-overlay"]',
    );
    if (!overlay) throw new Error("overlay did not mount");
    expect(overlay.className).toContain("cursor-col-resize");
    expect(
      root.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(root.contains(overlay)).toBe(false);

    act(() => {
      fireEvent.pointerUp(window, DRAG_POINTER);
    });
    expect(
      document.querySelector('[data-testid="iframe-drag-guard-overlay"]'),
    ).toBeNull();
  });
});

describe("AppLayout plugin overlay contexts", () => {
  it.each([false, true])(
    "provides host tooltips to an overlay (portal: %s)",
    async (portaled) => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
      function Overlay() {
        const content = (
          <Tooltip open>
            <TooltipTrigger>Overlay action</TooltipTrigger>
            <TooltipContent>Overlay tooltip</TooltipContent>
          </Tooltip>
        );
        return portaled ? createPortal(content, document.body) : content;
      }
      setPluginSlotRegistrations(
        "tooltip-overlay",
        makePluginRegistrationSet({
          appOverlays: [{ id: "tooltip", component: Overlay }],
        }),
      );

      renderLayout(
        "/",
        <Tooltip>
          <TooltipTrigger>Page action</TooltipTrigger>
          <TooltipContent>Page tooltip</TooltipContent>
        </Tooltip>,
      );

      expect(screen.getByRole("button", { name: "Page action" })).toBeDefined();
      const overlayHost = document.querySelector(
        "[data-bb-plugin-app-overlays]",
      );
      expect(overlayHost).not.toBeNull();
      expect(overlayHost?.parentElement).toBe(getRoot().parentElement);
      expect(getRoot().contains(overlayHost)).toBe(false);
      expect(errors).not.toHaveBeenCalled();
      expect(
        screen.getByRole("button", { name: "Overlay action" }),
      ).toBeDefined();
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        "Overlay tooltip",
      );
      fireEvent.click(screen.getByRole("link", { name: SETTINGS_ROUTE }));
      expect(
        screen.getByRole("button", { name: "Overlay action" }),
      ).toBeDefined();
      expect(screen.getByRole("tooltip").textContent).toBe("Overlay tooltip");
      expect(errors).not.toHaveBeenCalled();
      expect(warnings).not.toHaveBeenCalled();
    },
  );
});

it("badges the phone app with the number of threads waiting for input", async () => {
  const posted: unknown[] = [];
  vi.stubGlobal("ReactNativeWebView", {
    postMessage: (raw: string) => posted.push(JSON.parse(raw)),
  });
  // eslint-disable-next-line no-new-func
  new Function(
    "window",
    buildBridgeInjectionScript({
      bridgeVersion: 1,
      appVersion: "0.39.0",
      platform: "ios",
      profileMode: "connect",
      secureContext: true,
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      capabilities: ["badge"],
    }),
  )(window);
  resetNativeShellForTests();
  const badges = () =>
    posted.filter(
      (message): message is { type: "badge"; count: number } =>
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        message.type === "badge",
    );
  try {
    sidebarThreadsMock.threads = [
      makeThreadListEntry({ id: "pending-one", hasPendingInteraction: true }),
      makeThreadListEntry({ id: "pending-two", hasPendingInteraction: true }),
      makeThreadListEntry({
        id: "unread",
        lastReadAt: 10,
        latestAttentionAt: 20,
      }),
    ];
    renderLayout();
    await waitFor(() =>
      expect(badges().at(-1)).toEqual({ type: "badge", count: 2 }),
    );
    sidebarThreadsMock.threads = [
      makeThreadListEntry({
        id: "unread",
        lastReadAt: 10,
        latestAttentionAt: 20,
      }),
    ];
    fireEvent.click(screen.getByRole("link", { name: SETTINGS_ROUTE }));
    await waitFor(() =>
      expect(badges().at(-1)).toEqual({ type: "badge", count: 0 }),
    );
  } finally {
    Reflect.deleteProperty(window as unknown as Record<string, unknown>, "bb");
    resetNativeShellForTests();
  }
});

it("synchronizes desktop attention when sidebar state changes and clears its report on unmount", async () => {
  const setAttentionThreads = vi.fn();
  vi.stubGlobal("bbDesktop", { setAttentionThreads });
  sidebarThreadsMock.threads = [
    makeThreadListEntry({
      id: "unread",
      lastReadAt: 10,
      latestAttentionAt: 20,
    }),
  ];
  const view = renderLayout();
  await waitFor(() =>
    expect(setAttentionThreads).toHaveBeenLastCalledWith({
      pendingThreadIds: [],
      unreadThreadIds: ["unread"],
    }),
  );
  sidebarThreadsMock.threads = [
    makeThreadListEntry({
      id: "pending",
      lastReadAt: 30,
      latestAttentionAt: 20,
      hasPendingInteraction: true,
    }),
  ];
  fireEvent.click(screen.getByRole("link", { name: SETTINGS_ROUTE }));
  await waitFor(() =>
    expect(setAttentionThreads).toHaveBeenLastCalledWith({
      pendingThreadIds: ["pending"],
      unreadThreadIds: [],
    }),
  );
  view.unmount();
  expect(setAttentionThreads).toHaveBeenLastCalledWith({
    pendingThreadIds: [],
    unreadThreadIds: [],
  });
});

it("reports desktop attention for threads outside the loaded page", async () => {
  const setAttentionThreads = vi.fn();
  vi.stubGlobal("bbDesktop", { setAttentionThreads });
  sidebarThreadsMock.page = {
    nextCursor: "next",
    hasUnread: true,
    pendingCount: 1,
    attention: {
      pendingThreadIds: ["older-pending"],
      unreadThreadIds: ["older-unread"],
    },
  };
  renderLayout();
  await waitFor(() =>
    expect(setAttentionThreads).toHaveBeenLastCalledWith({
      pendingThreadIds: ["older-pending"],
      unreadThreadIds: ["older-unread"],
    }),
  );
});
