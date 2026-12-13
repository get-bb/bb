// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { CHROME_ROW_HEIGHT_CLASS } from "@/lib/bb-desktop";
import { threadQueryKey } from "@/hooks/queries/query-keys";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import {
  markPluginFrontendLoadingDeadlineReached,
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { resetPluginSlotStoreForTest } from "@/lib/plugin-slots";
import { registerNavigationPlugin } from "@/test/fixtures/navigation-plugin";
import { AppSidebar } from "./AppSidebar";
import { useResolvedSidebarNavigation } from "./sidebarNavigationProvider";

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
  compact = false,
  framed = false,
  children,
}: {
  compact?: boolean;
  framed?: boolean;
  children: ReactNode;
}) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={compact}>
      <TooltipProvider>
        <SidebarProvider framed={framed}>{children}</SidebarProvider>
      </TooltipProvider>
    </CompactViewportOverrideProvider>
  );
}

function renderSidebarAtThread(threadIds: readonly string[], compact = false) {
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
            <SidebarProviders compact={compact}>
              {compact && <SidebarTrigger />}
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

beforeEach(async () => {
  window.localStorage.clear();
  resetPluginFrontendBootStateForTest();
  markPluginFrontendsSettled();
  await registerNavigationPlugin();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  commands.handlers.clear();
  commands.jump = null;
  commands.rowIds = [];
  window.history.replaceState(null, "", "/");
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
  window.localStorage.clear();
});

describe("AppSidebar", () => {
  it.each(["mount", "deadline"])(
    "defers the first compact list until header %s",
    async (event) => {
      resetPluginSlotStoreForTest();
      resetPluginFrontendBootStateForTest();
      renderSidebarAtThread(["thr_a"], true);
      fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
      const row = await screen.findByTestId("app-sidebar-top-reserve-row");
      expect(screen.queryByTestId("thread-list")).toBeNull();
      if (event === "mount") {
        await act(async () => {
          await registerNavigationPlugin();
          markPluginFrontendsSettled();
        });
        expect(row.contains(screen.getByTestId("sidebar-header-slot"))).toBe(
          true,
        );
      } else {
        act(() => markPluginFrontendLoadingDeadlineReached());
      }
      expect(row.nextElementSibling).toBe(screen.getByTestId("thread-list"));
    },
  );

  it("mounts the compact header without either desktop chrome spacer", async () => {
    renderSidebarAtThread(["thr_a"], true);
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    const rail = await screen.findByTestId("sidebar-navigation-rail");
    expect(rail.querySelector(':scope > [aria-hidden="true"]')).toBeNull();
    const row = screen.getByTestId("app-sidebar-top-reserve-row");
    expect(row.classList.contains(CHROME_ROW_HEIGHT_CLASS)).toBe(false);
    expect(screen.getByRole("button", { name: "Go back" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Go forward" })).toBeDefined();
    const slot = screen.getByTestId("sidebar-header-slot");
    expect(slot.querySelector("button")).not.toBeNull();
    expect(slot.classList.contains("h-full")).toBe(false);
  });

  it("keeps both chrome rows above compact macOS window content", async () => {
    vi.stubGlobal("bbDesktop", { platform: "macos" });
    renderSidebarAtThread(["thr_a"], true);
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    const rail = await screen.findByTestId("sidebar-navigation-rail");
    expect(
      rail.firstElementChild?.classList.contains(CHROME_ROW_HEIGHT_CLASS),
    ).toBe(true);
    expect(
      screen
        .getByTestId("app-sidebar-top-reserve-row")
        .classList.contains(CHROME_ROW_HEIGHT_CLASS),
    ).toBe(true);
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
