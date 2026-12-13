// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useSyncExternalStore } from "react";
import type { ExperimentalBadge } from "@get-bb/plugin-sdk";
import { createStore, Provider } from "jotai";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { SidebarProvider } from "@/components/ui/sidebar";
import {
  pluginNavPanelOrderAtom,
  pluginNavVisiblePanelKeysAtom,
} from "@/components/plugin/pluginNavSidebarAtoms";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { getThreadLocationPath } from "@/lib/route-paths";
import {
  bundledNavigationSlot,
  registerNavigationPlugin,
} from "@/test/fixtures/navigation-plugin";
import { makePluginRegistrationSet as registrationSet } from "@/test/fixtures/plugins";
import {
  SidebarNavigationProviderMount,
  SidebarNavigationRegion,
  useSidebarNavigationCustomize,
} from "./SidebarNavigationHost";
import { SidebarNavigationModelProvider } from "./SidebarNavigationModel";
import { SidebarVisibilityCustomize } from "./SidebarVisibilityControls";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  onNavigate: vi.fn(),
  onNewChat: vi.fn(),
}));

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandRunner: () => ({
    dispatch: mocks.dispatch,
  }),
  useAppCommandShortcut: () => null,
  useIsAppCommandAvailable: () => true,
  useIsAppCommandModifierHeld: () => false,
}));

const THREAD_PATH = getThreadLocationPath({
  projectId: "proj_one",
  threadId: "thr_one",
});
const ALL_KEYS = [
  "__bb__/new-thread",
  "__bb__/search-threads",
  "__bb__/extensions",
  "__bb__/skills",
  "garden/docs",
];

function ListHarness({ splitEnabled }: { splitEnabled: boolean }) {
  const location = useLocation();
  const customize = useSidebarNavigationCustomize();
  return (
    <SidebarNavigationModelProvider
      onNavigate={mocks.onNavigate}
      onNewChat={mocks.onNewChat}
      onOpenCustomize={customize.open}
      splitEnabled={splitEnabled}
    >
      <SidebarNavigationRegion
        resolved={{
          kind: "plugin",
          slot: bundledNavigationSlot("top-list"),
          fallback: null,
        }}
        customize={customize}
      >
        <SidebarNavigationProviderMount
          resolved={{
            kind: "plugin",
            slot: bundledNavigationSlot("top-list"),
            fallback: null,
          }}
        />
      </SidebarNavigationRegion>
      <output data-testid="pathname">{location.pathname}</output>
    </SidebarNavigationModelProvider>
  );
}

function renderList(
  initialPath: string,
  options: {
    visibleKeys?: string[];
    isCompactViewport?: boolean;
    store?: ReturnType<typeof createStore>;
    splitEnabled?: boolean;
  } = {},
) {
  const store = options.store ?? createStore();
  if (options.visibleKeys) {
    store.set(pluginNavPanelOrderAtom, ALL_KEYS);
    store.set(pluginNavVisiblePanelKeysAtom, options.visibleKeys);
  }
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[initialPath]}>
        <CompactViewportOverrideProvider
          isCompactViewport={options.isCompactViewport ?? false}
        >
          <TooltipProvider>
            <SidebarProvider>
              <ListHarness splitEnabled={options.splitEnabled ?? false} />
            </SidebarProvider>
          </TooltipProvider>
        </CompactViewportOverrideProvider>
      </MemoryRouter>
    </Provider>,
  );
}

function list(): HTMLElement {
  return screen.getByTestId("sidebar-navigation-list");
}

function rowButtons(container: HTMLElement): HTMLElement[] {
  return within(container)
    .getAllByRole("button")
    .filter(
      (button) => !button.getAttribute("aria-label")?.endsWith(" options"),
    );
}

function rowLabels(): string[] {
  return rowButtons(list()).map((button) => button.textContent ?? "");
}

function registerDocs(useBadge?: () => ExperimentalBadge | null) {
  setPluginSlotRegistrations(
    "garden",
    registrationSet({
      navPanels: [
        {
          id: "docs",
          title: "Docs",
          icon: "BookOpen",
          path: "docs",
          component: () => null,
          ...(useBadge ? { experimental_useBadge: useBadge } : {}),
        },
      ],
    }),
  );
}

function registerDocsBadge(badge: ExperimentalBadge) {
  const subscribe = () => () => {};
  registerDocs(() => useSyncExternalStore(subscribe, () => badge));
}

await SidebarVisibilityCustomize.preload();

beforeEach(async () => {
  vi.clearAllMocks();
  setPluginSlotRegistrations(
    "bb--skills",
    registrationSet({
      navPanels: [
        {
          id: "library",
          title: "Skills",
          icon: "Zap",
          path: "library",
          component: () => null,
        },
      ],
    }),
  );
  resetPluginFrontendBootStateForTest();
  markPluginFrontendsSettled();
  window.localStorage.clear();
  registerDocs();
  await registerNavigationPlugin();
});

afterEach(() => {
  cleanup();
  resetPluginFrontendBootStateForTest();
  resetPluginSlotStoreForTest();
  window.localStorage.clear();
});

describe("SidebarNavigationList", () => {
  it("hides New thread from Customize like any other row", async () => {
    const store = createStore();
    renderList(THREAD_PATH, { store });

    fireEvent.keyDown(within(list()).getByRole("button", { name: "More" }), {
      key: "Enter",
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Customize navigation" }),
    );
    const editor = await screen.findByTestId("sidebar-navigation-customize");
    fireEvent.click(
      within(editor).getByRole("checkbox", { name: /New thread/u }),
    );

    expect(rowLabels()).toEqual(["Plugins", "Skills", "Docs", "More"]);
    expect(store.get(pluginNavVisiblePanelKeysAtom)).not.toContain(
      "__bb__/new-thread",
    );
  });

  it("marks More when a badged destination is hidden under it", () => {
    registerDocsBadge({ label: "Needs review" });
    renderList(THREAD_PATH, { visibleKeys: ["__bb__/extensions"] });

    const more = within(list()).getByRole("button", {
      name: "More, Docs: Needs review",
    });
    expect(more.querySelector('[data-nav-rail-badge="dot"]')).not.toBeNull();
  });

  it("customizes the list from More and returns focus to More", async () => {
    renderList(THREAD_PATH);
    const more = within(list()).getByRole("button", { name: "More" });

    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Customize navigation" }),
    );

    const editor = await screen.findByTestId("sidebar-navigation-customize");
    const checklist = within(editor).getByRole("list", {
      name: "Sidebar navigation",
    });
    fireEvent.click(
      within(checklist).getByRole("checkbox", { name: /Skills/u }),
    );
    expect(rowLabels()).not.toContain("Skills");

    fireEvent.click(within(editor).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryByTestId("sidebar-navigation-customize")).toBeNull(),
    );
    expect(document.activeElement).toBe(more);
  });
});
