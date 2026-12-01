// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { BrowserRouter, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { SidebarProvider } from "@/components/ui/sidebar";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { threadQueryKey } from "@/hooks/queries/query-keys";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { resetPluginSlotStoreForTest } from "@/lib/plugin-slots";
import { registerNavigationPlugin } from "@/test/fixtures/navigation-plugin";
import { AppSidebar } from "./AppSidebar";
import {
  sidebarNavigationProviderAtom,
  useResolvedSidebarNavigation,
} from "./sidebarNavigationProvider";

const commands = vi.hoisted(() => ({
  handlers: new Map<string, () => boolean>(),
  jump: null as ((index: number) => boolean) | null,
  rowIds: [] as string[],
}));

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandHandler: (command: string, handler: () => boolean) => {
    commands.handlers.set(command, handler);
  },
  useAppCommandRunner: () => ({
    dispatch: () => {},
  }),
  useAppCommandShortcut: () => null,
  useAppCommandShortcuts: () => [],
  useIndexedAppCommandHandlers: (
    _commands: readonly string[],
    handler: (index: number) => boolean,
  ) => {
    commands.jump = handler;
  },
  useIsAppCommandAvailable: () => true,
  useIsAppCommandModifierHeld: () => false,
}));

vi.mock("./PluginThreadList", () => ({
  SidebarThreadListContent: () => (
    <div data-testid="thread-list">
      {commands.rowIds.map((threadId) => (
        <a
          key={threadId}
          href={`/projects/proj_1/threads/${threadId}`}
          data-sidebar-thread-shortcut-target=""
          data-sidebar-thread-id={threadId}
        >
          {threadId}
        </a>
      ))}
    </div>
  ),
}));

vi.mock("@/components/plugin/PluginSidebarFooterItems", () => ({
  PluginSidebarFooterDisclosure: () => null,
  PluginSidebarFooterItems: ({
    builtInActions,
  }: {
    builtInActions: readonly { id: string }[];
  }) => (
    <>
      {builtInActions.map((action) => (
        <button key={action.id} type="button">
          {action.id}
        </button>
      ))}
    </>
  ),
  usePluginSidebarFooterDisclosure: () => ({
    activeItem: null,
    activeKey: null,
    dismiss: () => {},
    handleCommand: () => {},
  }),
}));

vi.mock("./SidebarPluginAttentionGlyph", () => ({
  SidebarPluginAttentionGlyph: () => null,
}));

vi.mock("./SidebarUpdatesBadge", () => ({
  SidebarUpdatesBadge: () => null,
}));

function Harness() {
  const navigation = useResolvedSidebarNavigation();
  return (
    <AppSidebar
      onResizeMouseDown={() => {}}
      isResizing={false}
      isBodyHidden={false}
      navigation={navigation}
      settingsRoutePath="/settings"
      isSettingsActive={false}
      alternateBody={null}
    />
  );
}

function SidebarProviders({
  framed = false,
  children,
}: {
  framed?: boolean;
  children: ReactNode;
}) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <TooltipProvider>
        <SidebarProvider framed={framed}>{children}</SidebarProvider>
      </TooltipProvider>
    </CompactViewportOverrideProvider>
  );
}

function renderSidebar(preference: string, framed = false) {
  const store = createStore();
  store.set(sidebarNavigationProviderAtom, preference);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Provider store={store}>
        <MemoryRouter initialEntries={["/"]}>
          <SidebarProviders framed={framed}>
            <Harness />
          </SidebarProviders>
        </MemoryRouter>
      </Provider>
    </QueryClientProvider>,
  );
}

function renderSidebarAtThread(threadIds: readonly string[]) {
  commands.rowIds = [...threadIds];
  window.history.replaceState(
    null,
    "",
    `/projects/proj_1/threads/${threadIds[0]}`,
  );
  const queryClient = new QueryClient();
  for (const id of threadIds) {
    queryClient.setQueryData(
      threadQueryKey(id),
      makeThreadResponse({ id, projectId: "proj_1" }),
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <Provider store={createStore()}>
        <BrowserRouter>
          <RouteNavigationProvider>
            <SidebarProviders>
              <Harness />
            </SidebarProviders>
          </RouteNavigationProvider>
        </BrowserRouter>
      </Provider>
    </QueryClientProvider>,
  );
  const rowClicks = vi.fn();
  for (const row of document.querySelectorAll<HTMLElement>(
    "[data-sidebar-thread-id]",
  )) {
    row.checkVisibility = () => true;
    row.addEventListener("click", rowClicks);
  }
  return rowClicks;
}

function runCommand(command: string): boolean {
  const handler = commands.handlers.get(command);
  if (handler === undefined) throw new Error(`No ${command} handler`);
  return handler();
}

function navigationRegion(): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    "nav[data-sidebar-navigation-placement]",
  );
  if (element === null) throw new Error("Expected the navigation region");
  return element;
}

function footer(): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    '[data-sidebar="footer"]',
  );
  if (element === null) throw new Error("Expected the sidebar footer");
  return element;
}

function followingSiblings(element: Element): Element[] {
  const siblings: Element[] = [];
  for (
    let sibling = element.nextElementSibling;
    sibling !== null;
    sibling = sibling.nextElementSibling
  ) {
    siblings.push(sibling);
  }
  return siblings;
}

beforeEach(async () => {
  window.localStorage.clear();
  resetPluginFrontendBootStateForTest();
  markPluginFrontendsSettled();
  await registerNavigationPlugin();
});

afterEach(() => {
  cleanup();
  commands.handlers.clear();
  commands.jump = null;
  commands.rowIds = [];
  window.history.replaceState(null, "", "/");
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
  window.localStorage.clear();
});

describe("AppSidebar", () => {
  it("uses only the small top inset when framed navigation has no header controls", () => {
    renderSidebar("navigation/top-list", true);

    expect(
      screen
        .getByTestId("app-sidebar-top-reserve-row")
        .classList.contains("h-2"),
    ).toBe(true);
    expect(screen.queryByTestId("sidebar-header-slot")).toBeNull();
  });

  it("keeps the footer after the navigation in one column for list navigation, so docking plugins can inset it", () => {
    renderSidebar("navigation/top-list");

    const region = navigationRegion();
    expect(region.dataset.sidebarNavigationPlacement).toBe("list");
    expect(followingSiblings(region)).toContain(footer());
    expect(screen.getByRole("button", { name: "settings" })).toBeDefined();
  });

  it("advances from the thread a shortcut just opened, before the route commits, without clicking rows", () => {
    const rowClicks = renderSidebarAtThread(["thr_a", "thr_b", "thr_c"]);

    act(() => {
      expect(runCommand("thread.next")).toBe(true);
      expect(runCommand("thread.next")).toBe(true);
    });

    expect(window.location.pathname).toBe("/projects/proj_1/threads/thr_c");
    act(() => {
      expect(runCommand("thread.previous")).toBe(true);
    });
    expect(window.location.pathname).toBe("/projects/proj_1/threads/thr_b");
    expect(rowClicks).not.toHaveBeenCalled();
  });

  it("jumps to a numbered sidebar thread without clicking its row", () => {
    const rowClicks = renderSidebarAtThread(["thr_a", "thr_b", "thr_c"]);

    act(() => {
      expect(commands.jump?.(2)).toBe(true);
    });

    expect(window.location.pathname).toBe("/projects/proj_1/threads/thr_c");
    expect(rowClicks).not.toHaveBeenCalled();
  });
});
