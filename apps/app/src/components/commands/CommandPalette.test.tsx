// @vitest-environment jsdom

import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { MemoryRouter } from "react-router-dom";
import { createStore, Provider } from "jotai";
import { paletteThreadLifecyclesAtom } from "@/lib/command-palette/palette-preferences";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { MAX_PANES, type SplitLayout } from "@/lib/split-layout";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultAppSettings,
  defaultExperiments,
  type AppCommandId,
  type AppDefaultKeybinding,
  type AppKeybinding,
  type AppKeybindingOverrides,
  type ThreadListEntry,
} from "@bb/domain";
import type { ThreadSearchResponse } from "@bb/server-contract";
import type { ThreadArchiveFilter } from "@/lib/thread-lifecycle-filter";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { AppCommandProvider, useAppCommandHandler } from "./AppCommandProvider";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  resetPluginLogoStoreForTest,
  setPluginLogoUrls,
} from "@/lib/plugin-logos";
import { CommandPalette } from "./CommandPalette";
import {
  resetPluginThreadRowStatusesForTest,
  setPluginThreadRowStatus,
} from "@/lib/plugin-thread-row-status";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { collectPluginAppRegistrations } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { LocationProbe } from "@/test/location-probe";
import { PluginActionContextProvider } from "@/lib/plugin-action-context-provider";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { compactSidebarPagesQueryKey } from "@/hooks/queries/query-keys";
import { settleLazyModules } from "@/test/lazy-modules";

const PALETTE_SHORTCUT = {
  key: "p",
  mod: true,
  meta: false,
  control: false,
  alt: false,
  shift: true,
};

const MAIN_SURFACE = { all: ["mainSurface" as const], none: [] };

const PALETTE_BINDING: AppKeybinding = {
  command: "palette.open",
  desktopOnly: false,
  shortcut: PALETTE_SHORTCUT,
  when: { all: ["mainSurface"], none: ["modalOpen"] },
};

const THREAD_NEW_BINDING: AppKeybinding = {
  command: "thread.new",
  desktopOnly: false,
  shortcut: {
    key: "o",
    mod: true,
    meta: false,
    control: false,
    alt: false,
    shift: true,
  },
  when: { all: ["mainSurface"], none: ["modalOpen"] },
};

const THREAD_SEARCH_BINDING: AppKeybinding = {
  command: "thread.search",
  desktopOnly: false,
  shortcut: {
    key: "k",
    mod: true,
    meta: false,
    control: false,
    alt: false,
    shift: false,
  },
  when: { all: ["mainSurface"], none: ["modalOpen"] },
};

function defaults(...commands: AppCommandId[]): AppDefaultKeybinding[] {
  return commands.map((command) => ({
    command,
    desktopOnly: false,
    shortcut: null,
    when: MAIN_SURFACE,
  }));
}

const testState = vi.hoisted(() => ({
  overrides: [] as AppKeybindingOverrides,
  calls: [] as string[],
  targets: [] as (EventTarget | null)[],
  filesAvailable: false,
  showKeyboardHints: true,
  plugins: [] as Array<{
    enabled: boolean;
    hasSettings: boolean;
    icon: string | null;
    id: string;
    name: string | null;
  }>,
}));
const modeState = vi.hoisted(() => ({
  activeRecents: [] as ThreadListEntry[],
  compactCursor: null as string | null,
  archivedRecents: [] as ThreadListEntry[],
  archivedRecentsEnabled: false,
  threadDraftIds: new Set<string>(),
  searchResponse: undefined as ThreadSearchResponse | undefined,
  searchListeners: new Set<() => void>(),
  recentLoading: false,
  recentError: false,
  searchLoading: false,
  searchError: false,
}));
const startThreadOpenReads = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/queries/thread-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/queries/thread-queries")>()),
  startThreadOpenReads,
}));

const routeNavigateMock = vi.hoisted(() => vi.fn());
const openThreadInSplitMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/split-layout/openThread", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/split-layout/openThread")>();
  return {
    openThread: (args: Parameters<typeof actual.openThread>[0]) =>
      args.split === undefined
        ? actual.openThread(args)
        : openThreadInSplitMock(args),
  };
});

function expectClasses(
  element: Element | null | undefined,
  ...classNames: string[]
): void {
  expect(element).toBeTruthy();
  for (const className of classNames) {
    expect(element?.classList.contains(className)).toBe(true);
  }
}

function expectNoClasses(
  element: Element | null | undefined,
  ...classNames: string[]
): void {
  expect(element).toBeTruthy();
  for (const className of classNames) {
    expect(element?.classList.contains(className)).toBe(false);
  }
}

function expectText(element: Element | null | undefined, text: string): void {
  expect(element?.textContent).toContain(text);
}

function expectAttribute(
  element: Element | null | undefined,
  name: string,
  value?: string,
): void {
  expect(element).toBeTruthy();
  if (value === undefined) {
    expect(element?.hasAttribute(name)).toBe(true);
  } else {
    expect(element?.getAttribute(name)).toBe(value);
  }
}

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: {
        ...defaultAppSettings,
        showKeyboardHints: testState.showKeyboardHints,
      },
      experiments: defaultExperiments,
      keybindingOverrides: testState.overrides,
      keybindings: [PALETTE_BINDING, THREAD_SEARCH_BINDING, THREAD_NEW_BINDING],
      defaultKeybindings: [
        PALETTE_BINDING,
        THREAD_SEARCH_BINDING,
        ...defaults(
          "thread.new",
          "thread.next",
          "panel.toggle",
          "terminal.open",
          "composer.focus",
          "browser.reload",
        ),
      ],
    },
  }),
}));

vi.mock("@/lib/bb-desktop", () => ({
  getBbDesktopInfo: () => null,
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: false }),
  useLocalHostDaemonAccess: () => ({
    accessState: testState.filesAvailable
      ? "permission-required"
      : "unavailable",
  }),
}));

vi.mock("@/lib/app-query-client", () => ({
  appQueryClient: {
    fetchQuery: () => Promise.resolve(testState.plugins),
  },
}));

vi.mock("@/components/ui/app-route-anchor", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/ui/app-route-anchor")
  >()),
  useRouteNavigate: () => routeNavigateMock,
}));

vi.mock("@/hooks/usePromptDraftStorage", () => ({
  usePromptDraftHasInput: (scope: { kind: string; threadId?: string }) =>
    scope.kind === "thread" &&
    modeState.threadDraftIds.has(scope.threadId ?? ""),
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: (options?: { view?: string }) => ({
    data: {
      page:
        options?.view !== "full" && modeState.compactCursor !== null
          ? { nextCursor: modeState.compactCursor }
          : undefined,
      projects: [
        {
          id: "project-1",
          name: "Palette project",
          threads: modeState.activeRecents,
        },
      ],
      personalProject: { id: "proj_personal", name: "Personal", threads: [] },
    },
    isLoading: modeState.recentLoading,
    isError: modeState.recentError,
  }),
}));

vi.mock("@/hooks/queries/palette-thread-queries", () => ({
  usePaletteRecentArchivedThreads: ({ enabled }: { enabled: boolean }) => {
    modeState.archivedRecentsEnabled = enabled;
    return {
      data: modeState.archivedRecents,
      isLoading: false,
      isError: false,
    };
  },
}));

function subscribeToSearchResponse(listener: () => void) {
  modeState.searchListeners.add(listener);
  return () => {
    modeState.searchListeners.delete(listener);
  };
}

function setSearchResponse(response: ThreadSearchResponse) {
  act(() => {
    modeState.searchResponse = response;
    for (const listener of modeState.searchListeners) listener();
  });
}

vi.mock("@/hooks/queries/thread-search-queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/queries/thread-search-queries")
    >();
  return {
    ...actual,
    useThreadSearch: ({ query }: { query: string }) => ({
      data: useSyncExternalStore(
        subscribeToSearchResponse,
        () => modeState.searchResponse,
      ),
      debouncedQuery: query.trim(),
      hasSearchableQuery: query.trim().length >= 2,
      isDebouncing: false,
      isError: modeState.searchError,
      isFetching: false,
      isLoading: modeState.searchLoading,
    }),
  };
});

function Handler({ command }: { command: AppCommandId }) {
  useAppCommandHandler(command, ({ target }) => {
    testState.calls.push(command);
    testState.targets.push(target);
    return true;
  });
  return null;
}

const threadUpdatedAt = Date.now();

function makeThread(
  id: string,
  overrides: Partial<ThreadListEntry> = {},
): ThreadListEntry {
  return {
    id,
    projectId: "project-1",
    environmentId: null,
    providerId: "codex",
    title: `Title ${id}`,
    titleFallback: `Title ${id}`,
    sectionId: null,
    status: "idle",
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    originKind: null,
    originPluginId: null,
    visibility: "visible",
    parentNotifications: "auto",
    archivedAt: null,
    pinnedAt: null,
    pinSortKey: null,
    deletedAt: null,
    lastReadAt: null,
    latestAttentionAt: 1,
    statusChangedAt: 1,
    createdAt: 1,
    updatedAt: threadUpdatedAt,
    activity: {
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activePlanModeCount: 0,
    },
    hasPendingInteraction: false,
    environmentHostId: null,
    environmentPath: null,
    environmentStatus: null,
    environmentHostLifecycle: null,
    environmentProviderId: null,
    environmentIsWorktree: null,
    environmentName: null,
    environmentBranchName: null,
    environmentWorkspaceDisplayKind: "other",
    workEnvironmentIds: [],
    runtime: { displayStatus: "idle", failure: null },
    queuedWork: "none",
    ...overrides,
  };
}

function renderPalette({
  compact = false,
  layout = null,
  lifecycles = ["active"],
}: {
  compact?: boolean;
  layout?: SplitLayout | null;
  lifecycles?: ThreadArchiveFilter[];
} = {}) {
  const queryClient = new QueryClient();
  const store = createStore();
  store.set(splitLayoutAtom, layout);
  store.set(paletteThreadLifecyclesAtom, lifecycles);
  const result = render(
    <Provider store={store}>
      <CompactViewportOverrideProvider isCompactViewport={compact}>
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <PluginActionContextProvider>
              <AppCommandProvider>
                <button type="button" data-testid="origin">
                  origin
                </button>
                <Handler command="thread.new" />
                <Handler command="thread.search" />
                <Handler command="thread.next" />
                <Handler command="panel.toggle" />
                <Handler command="terminal.open" />
                <Handler command="composer.focus" />
                <Handler command="browser.reload" />
                <CommandPalette threadId={null} projectId={null} />
                <LocationProbe />
              </AppCommandProvider>
            </PluginActionContextProvider>
          </QueryClientProvider>
        </MemoryRouter>
      </CompactViewportOverrideProvider>
    </Provider>,
  );
  screen.getByTestId("origin").focus();
  return { ...result, store, queryClient };
}

async function openPalette(): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", {
    key: "p",
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    (document.activeElement ?? window).dispatchEvent(event);
  });
  await settleLazyModules();
  return event;
}

async function openThreadSearch(): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", {
    key: "k",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    (document.activeElement ?? window).dispatchEvent(event);
  });
  await settleLazyModules();
  return event;
}

const searchField = () => screen.getByRole("combobox");
const commandList = () => screen.getByRole("listbox", { name: "Commands" });
const bucketGroup = (name: string) =>
  within(commandList()).getByRole("group", { name });
const optionTitles = () =>
  screen.getAllByRole("option").map((option) => option.textContent);
const selectedOption = () =>
  screen
    .getAllByRole("option")
    .find((option) => option.getAttribute("aria-selected") === "true");

afterEach(() => {
  testState.overrides = [];
  cleanup();
  removePluginSlotRegistrations("linear");
  removePluginSlotRegistrations("automations");
  resetPluginLogoStoreForTest();
  resetPluginThreadRowStatusesForTest();
  testState.calls.length = 0;
  testState.targets.length = 0;
  testState.filesAvailable = false;
  testState.showKeyboardHints = true;
  testState.plugins.length = 0;
  modeState.activeRecents = [];
  modeState.compactCursor = null;
  modeState.archivedRecents = [];
  modeState.archivedRecentsEnabled = false;
  modeState.threadDraftIds.clear();
  modeState.searchResponse = undefined;
  modeState.recentLoading = false;
  modeState.recentError = false;
  modeState.searchLoading = false;
  modeState.searchError = false;
  startThreadOpenReads.mockReset();
  routeNavigateMock.mockReset();
  openThreadInSplitMock.mockReset();
  window.localStorage.clear();
});

describe("CommandPalette", () => {
  const splitLayout: SplitLayout = {
    root: {
      type: "pane",
      paneId: "origin",
      content: { kind: "thread", projectId: "project-1", threadId: "origin" },
    },
    focusedPaneId: "origin",
  };

  it.each([false, true])(
    "starts reads only on a committed desktop selection, before closing (compact: %s)",
    async (compact) => {
      modeState.activeRecents = [
        makeThread("first"),
        makeThread("second", { updatedAt: 1 }),
      ];
      renderPalette({ compact });
      await openThreadSearch();
      await screen.findByRole("option", { name: /Title first/ });
      fireEvent.keyDown(searchField(), { key: "ArrowDown" });
      expect(startThreadOpenReads).not.toHaveBeenCalled();
      fireEvent.keyDown(searchField(), { key: "Enter" });
      if (compact) {
        expect(startThreadOpenReads).not.toHaveBeenCalled();
      } else {
        expect(routeNavigateMock).not.toHaveBeenCalled();
        expect(startThreadOpenReads).toHaveBeenCalledExactlyOnceWith(
          expect.any(QueryClient),
          "second",
        );
      }
      await waitFor(() => expect(routeNavigateMock).toHaveBeenCalledOnce());
    },
  );

  it.each(["click", "Control", "Meta"])(
    "opens only the selected result in a split with %s",
    async (activation) => {
      modeState.activeRecents = [
        makeThread("first"),
        makeThread("second", { updatedAt: 1 }),
      ];
      renderPalette({ layout: splitLayout });
      await openThreadSearch();
      await screen.findByRole("option", { name: /Title first/ });
      fireEvent.keyDown(searchField(), { key: "ArrowDown" });
      const button = screen.getByRole("button", { name: "Open in split" });
      expect(button.querySelectorAll("kbd")).toHaveLength(1);
      expectClasses(button.querySelector("kbd"), "bg-state-hover/50");
      expect(
        button.parentElement?.querySelector('[aria-selected="true"]')
          ?.textContent,
      ).toContain("Title second");
      expect(button.closest('[role="option"]')).toBeNull();
      expect(
        screen.getAllByRole("button", { name: "Open in split" }),
      ).toHaveLength(1);
      expect(
        document.querySelectorAll(
          'button[aria-label="Open in split"][aria-hidden="true"]',
        ),
      ).toHaveLength(1);
      expect(document.querySelector("[data-palette-footer]")).toBeNull();
      if (activation === "click") fireEvent.click(button);
      else
        fireEvent.keyDown(searchField(), {
          key: "Enter",
          ctrlKey: activation === "Control",
          metaKey: activation === "Meta",
        });
      await waitFor(() =>
        expect(openThreadInSplitMock).toHaveBeenCalledTimes(1),
      );
      expect(openThreadInSplitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: "second",
          split: expect.objectContaining({ zone: "right", isCompact: false }),
        }),
      );
      expect(routeNavigateMock).not.toHaveBeenCalled();
    },
  );

  it.each(["compact", "no workspace", "already open", "pane limit"])(
    "hides the split action for %s",
    async (reason) => {
      modeState.activeRecents = [
        makeThread(reason === "already open" ? "origin" : "selected"),
      ];
      const layout: SplitLayout =
        reason === "pane limit"
          ? {
              root: {
                type: "split",
                dir: "row",
                sizes: Array(MAX_PANES).fill(1 / MAX_PANES),
                children: Array.from({ length: MAX_PANES }, (_, index) => ({
                  type: "pane",
                  paneId: `pane-${index}`,
                  content: {
                    kind: "thread",
                    projectId: "project-1",
                    threadId: `other-${index}`,
                  },
                })),
              },
              focusedPaneId: "pane-0",
            }
          : splitLayout;
      renderPalette({
        compact: reason === "compact",
        layout: reason === "no workspace" ? null : layout,
      });
      await openThreadSearch();
      await screen.findByRole("option");
      expect(
        screen.queryByRole("button", { name: "Open in split" }),
      ).toBeNull();
      if (reason === "compact") {
        expect(document.querySelector("kbd")).toBeNull();
        const close = screen.getByRole("button", {
          name: "Return to commands",
        });
        act(() => close.focus());
        expectText(await screen.findByRole("tooltip"), "Return to commands");
        expect(screen.getByRole("tooltip").textContent).not.toContain("Esc");
      }
    },
  );

  it("keeps the split column on every row when the highlighted thread is already open", async () => {
    modeState.activeRecents = [
      makeThread("origin"),
      makeThread("second", { updatedAt: 1 }),
    ];
    renderPalette({ layout: splitLayout });
    await openThreadSearch();
    await screen.findByRole("option", { name: /Title origin/ });
    const reservedColumns = () =>
      document.querySelectorAll('button[aria-label="Open in split"]');
    expect(reservedColumns()).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Open in split" })).toBeNull();
    fireEvent.keyDown(searchField(), { key: "ArrowDown" });
    expect(reservedColumns()).toHaveLength(2);
    expect(
      screen.getAllByRole("button", { name: "Open in split" }),
    ).toHaveLength(1);
  });

  it("expands Show more on modifier Enter without opening a split, and hides the action for no matches", async () => {
    modeState.searchResponse = {
      active: {
        total: 8,
        totalCapped: false,
        results: Array.from({ length: 8 }, (_, i) => ({
          thread: makeThread(`match-${i}`),
          matches: [],
        })),
      },
      archived: { total: 0, totalCapped: false, results: [] },
    };
    renderPalette({ layout: splitLayout });
    await openThreadSearch();
    await screen.findByRole("combobox", { name: "Search threads" });
    fireEvent.change(searchField(), { target: { value: "match" } });
    fireEvent.keyDown(searchField(), { key: "End" });
    expect(selectedOption()?.textContent).toContain("Show more");
    expect(screen.queryByRole("button", { name: "Open in split" })).toBeNull();
    fireEvent.keyDown(searchField(), { key: "Enter", metaKey: true });
    expect(screen.getAllByRole("option")).toHaveLength(8);
    expect(openThreadInSplitMock).not.toHaveBeenCalled();
    modeState.searchResponse = {
      active: { total: 0, totalCapped: false, results: [] },
      archived: { total: 0, totalCapped: false, results: [] },
    };
    fireEvent.change(searchField(), { target: { value: "missing" } });
    await screen.findByText("No matching threads");
    expect(screen.queryByRole("button", { name: "Open in split" })).toBeNull();
  });

  it("preserves archived message anchors for split opening", async () => {
    modeState.searchResponse = {
      active: { total: 0, totalCapped: false, results: [] },
      archived: {
        total: 1,
        totalCapped: false,
        results: [
          {
            thread: makeThread("archived-message", { archivedAt: Date.now() }),
            matches: [
              {
                sourceKind: "user_message",
                text: "matching message",
                sourceSeq: 42,
                highlightRanges: [{ start: 0, end: 8 }],
              },
            ],
          },
        ],
      },
    };
    renderPalette({ layout: splitLayout, lifecycles: ["archived"] });
    await openThreadSearch();
    await screen.findByRole("combobox", { name: "Search threads" });
    fireEvent.change(searchField(), { target: { value: "matching" } });
    fireEvent.keyDown(searchField(), { key: "Enter", metaKey: true });
    await waitFor(() => expect(openThreadInSplitMock).toHaveBeenCalledTimes(1));
    expect(openThreadInSplitMock).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "archived-message",
        state: { searchMessageSeq: 42, searchThreadId: "archived-message" },
      }),
    );
    expect(routeNavigateMock).not.toHaveBeenCalled();
  });

  it.each(["commands", "threads"])(
    "runs an available shortcut from %s even with no matches, after closing and restoring focus",
    async (mode) => {
      renderPalette();
      if (mode === "commands") await openPalette();
      else await openThreadSearch();
      await waitFor(() => expect(searchField()).toBeTruthy());
      fireEvent.change(searchField(), { target: { value: "no-such-result" } });
      expect(screen.queryAllByRole("option")).toHaveLength(0);

      fireEvent.keyDown(searchField(), {
        key: "o",
        ctrlKey: true,
        shiftKey: true,
      });

      await waitFor(() => expect(testState.calls).toEqual(["thread.new"]));
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(testState.targets).toEqual([screen.getByTestId("origin")]);
      expect(document.activeElement).toBe(screen.getByTestId("origin"));

      fireEvent.keyDown(screen.getByTestId("origin"), {
        key: "o",
        ctrlKey: true,
        shiftKey: true,
      });
      await waitFor(() =>
        expect(testState.calls).toEqual(["thread.new", "thread.new"]),
      );
    },
  );

  it("switches modes by shortcut without losing the invocation target or intercepting editing, repeat, and composition events", async () => {
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());
    await openThreadSearch();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search threads" }),
      ).toBeTruthy(),
    );
    await openPalette();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search commands" }),
      ).toBeTruthy(),
    );
    expect(fireEvent.keyDown(searchField(), { key: "a", ctrlKey: true })).toBe(
      true,
    );
    for (const ignored of [
      { repeat: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      fireEvent.keyDown(searchField(), {
        key: "o",
        ctrlKey: true,
        shiftKey: true,
        ...ignored,
      });
    }
    expect(testState.calls).toEqual([]);
    fireEvent.keyDown(searchField(), {
      key: "o",
      ctrlKey: true,
      shiftKey: true,
    });
    await waitFor(() => expect(testState.calls).toEqual(["thread.new"]));
    expect(testState.targets).toEqual([screen.getByTestId("origin")]);
  });

  it.each([false, true])(
    "shows shortcut keycaps only on desktop, including filtered plugin results (compact: %s)",
    async (compact) => {
      setPluginSlotRegistrations(
        "linear",
        collectPluginAppRegistrations({
          __bbPluginApp: true,
          setup(app) {
            app.commands.register({
              id: "open-issue",
              title: "Linear: open issue",
              defaultShortcut: { key: "i", mod: true, shift: true },
              run: () => {},
            });
          },
        }),
      );
      renderPalette({ compact });
      await openPalette();
      await waitFor(() => expect(searchField()).toBeTruthy());
      expect(commandList().querySelectorAll("kbd").length).toBe(
        compact ? 0 : 3,
      );
      expect(
        optionTitles().some((title) => title?.includes("New thread")),
      ).toBe(true);
      fireEvent.change(searchField(), { target: { value: "linear" } });
      const row = screen.getByRole("option");
      expect(row.textContent).toContain("Linear: open issue");
      expect(row.querySelectorAll("kbd").length).toBe(compact ? 0 : 1);
    },
  );

  it("opens on its chord and lists the commands that apply", async () => {
    renderPalette();
    const event = await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());
    expect(event.defaultPrevented).toBe(true);
    const titles = optionTitles();
    expect(titles?.[0]).toContain("New thread");
    expect(titles).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Search threads"),
        expect.stringContaining("General settings"),
        expect.stringContaining("Open terminal"),
      ]),
    );
    expect(titles.length).toBeGreaterThan(5);
  });

  it("groups resting commands, hides empty plugins, and distinguishes drill-in rows", async () => {
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());

    const groups = within(commandList()).getAllByRole("group");
    expect(
      groups.map((group) => group.getAttribute("data-palette-bucket")),
    ).toEqual(["Threads", "Actions", "Settings"]);
    expect(
      within(commandList()).queryByRole("group", { name: "Plugins" }),
    ).toBeNull();
    for (const [index, label] of ["Threads", "Actions", "Settings"].entries()) {
      const header = within(groups[index] as HTMLElement).getByText(label, {
        selector: "div",
      });
      expectClasses(
        header,
        "px-2",
        "py-1",
        "text-xs",
        "font-normal",
        "text-subtle-foreground",
      );
      expectNoClasses(header, "bg-muted/30", "opacity-60");
    }
    expectClasses(commandList(), "p-1");
    expectClasses(commandList().parentElement, "overflow-hidden");
    expectClasses(
      screen.getByTestId("command-palette"),
      "max-w-[640px]",
      "shadow-lg",
      "sm:rounded-xl",
    );
    expectClasses(searchField().closest("[data-palette-input-frame]"), "h-10");
    expectNoClasses(
      searchField().closest("[data-palette-input-frame]"),
      "border",
      "bg-command-palette-search",
      "rounded-md",
      "shadow-xs",
      "px-3",
    );
    expectClasses(
      searchField().closest("[data-palette-input-band]"),
      "border-b",
      "bg-background",
      "px-3",
      "py-1",
    );
    expectClasses(
      searchField(),
      "placeholder:text-subtle-foreground",
      "placeholder:font-light",
      "placeholder:opacity-70",
    );
    expectClasses(commandList().parentElement, "bg-background");
    expect(
      commandList().querySelectorAll("[data-palette-scroll-sentinel]"),
    ).toHaveLength(2);

    const rootFooter = screen
      .getByTestId("command-palette")
      .querySelector("[data-palette-footer]");
    expect(rootFooter).toBeNull();
    const rootDescriptionId = searchField().getAttribute("aria-describedby");
    expect(rootDescriptionId).not.toBeNull();
    expectText(
      document.getElementById(rootDescriptionId ?? ""),
      "Use Escape to close the command palette.",
    );

    const threadRows = within(bucketGroup("Threads")).getAllByRole("option");
    expect(threadRows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("New thread"),
      expect.stringContaining("Search threads"),
      expect.stringContaining("Next thread"),
    ]);
    for (const row of threadRows) {
      expect(within(row).queryByText("Threads")).toBeNull();
    }
    const searchThreadsRow = threadRows[1] as HTMLElement;
    expectClasses(searchThreadsRow.querySelector("kbd"), "bg-state-hover/50");
    expectNoClasses(searchThreadsRow.querySelector("kbd"), "opacity-60");
    expectAttribute(searchThreadsRow, "data-palette-action-kind", "drill-in");
    expectText(searchThreadsRow, "Search threads…");
    expect(
      searchThreadsRow.querySelector('[data-icon="ChevronRight"]'),
    ).toBeNull();
    expect(searchThreadsRow.textContent).toContain("Opens a search view");

    const actionRows = within(bucketGroup("Actions")).getAllByRole("option");
    expect(actionRows[0]?.textContent).not.toContain("Window and layout");
    expect(actionRows[1]?.textContent).not.toContain("Files and terminal");
    expect(actionRows[2]?.textContent).not.toContain("Composer and models");
    expect(actionRows[3]?.textContent).toContain("Browser");
    for (const row of [...threadRows, ...actionRows]) {
      expectClasses(row, "px-2", "py-1.5", "min-h-8");
    }
    expect(commandList().querySelector("[data-icon]")).toBeNull();
    expectClasses(threadRows[0], "bg-state-hover", "text-foreground");
    expectAttribute(actionRows[0], "data-palette-action-kind", "terminal");
    expect(
      actionRows[0]?.querySelector('[data-icon="ChevronRight"]'),
    ).toBeNull();

    fireEvent.keyDown(searchField(), { key: "ArrowDown" });
    expectClasses(searchThreadsRow, "bg-state-hover", "text-foreground");
  });

  it("enters thread mode from its existing command and pops one level per Escape", async () => {
    modeState.activeRecents = [makeThread("selected")];
    renderPalette();
    const event = await openThreadSearch();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search threads" }),
      ).toBeTruthy(),
    );
    expect(event.defaultPrevented).toBe(true);
    const modeSelect = screen.getByRole("button", { name: "Threads search" });
    expectAttribute(modeSelect, "aria-pressed", "true");
    expect(modeSelect.querySelector('[data-icon="Search"]')).not.toBeNull();
    expectClasses(modeSelect.parentElement, "bg-state-active");
    expectNoClasses(modeSelect.parentElement, "bg-background/70");
    expectAttribute(
      screen.getByRole("button", { name: "Return to commands" }),
      "data-tab-pill-close",
    );
    expect(screen.queryByRole("button", { name: "Thread scope" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open in split" })).toBeNull();
    expect(document.querySelector("[data-palette-footer]")).toBeNull();
    const threadInput = screen.getByRole("combobox", {
      name: "Search threads",
    });
    const threadDescriptionId = threadInput.getAttribute("aria-describedby");
    expect(threadDescriptionId).not.toBeNull();
    expectText(
      document.getElementById(threadDescriptionId ?? ""),
      "Use Escape to return to commands.",
    );

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search commands" }),
      ).toBeTruthy(),
    );
    expect(screen.queryByRole("button", { name: "Thread scope" })).toBeNull();

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(testState.calls).toEqual([]);
  });

  it("uses the shared tab-pill clear affordance without running the mode command", async () => {
    renderPalette();
    await openThreadSearch();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search threads" }),
      ).toBeTruthy(),
    );

    const clearMode = screen.getByRole("button", {
      name: "Return to commands",
    });
    expect(clearMode.querySelector('[data-icon="X"]')).not.toBeNull();
    expectClasses(
      clearMode,
      "opacity-0",
      "group-hover/tab-pill:opacity-100",
      "focus-visible:opacity-100",
    );
    fireEvent.click(clearMode);
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search commands" }),
      ).toBeTruthy(),
    );
    expect(testState.calls).toEqual([]);
    const commandsAfterExit = optionTitles();
    expect(commandsAfterExit).toEqual(
      expect.arrayContaining([
        expect.stringContaining("New thread"),
        expect.stringContaining("General settings"),
      ]),
    );
    expect(
      screen
        .getByTestId("command-palette")
        .querySelector("[data-palette-footer]"),
    ).toBeNull();

    const searchCommand = within(bucketGroup("Threads"))
      .getAllByRole("option")
      .find((row) => row.textContent?.includes("Search threads"));
    fireEvent.click(searchCommand as HTMLElement);
    const clearAfterCommand = await screen.findByRole("button", {
      name: "Return to commands",
    });
    fireEvent.click(clearAfterCommand);
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search commands" }),
      ).toBeTruthy(),
    );
    expect(testState.calls).toEqual([]);
    fireEvent.keyDown(searchField(), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());
    expect(optionTitles()).toEqual(commandsAfterExit);
  });

  it.each(["", "no match"])(
    "shares the thread-list empty style for query '%s' without a create action",
    async (query) => {
      renderPalette();
      await openThreadSearch();
      await screen.findByRole("combobox", { name: "Search threads" });
      fireEvent.change(searchField(), { target: { value: query } });
      const message = await screen.findByText(
        query === "" ? "No threads" : "No matching threads",
      );
      expectClasses(message.parentElement, "justify-center", "px-3", "py-4");
      expectClasses(message, "text-xs", "text-subtle-foreground/60");
      expect(
        message.parentElement?.querySelector('[data-icon="MessageSquare"]'),
      ).not.toBeNull();
      const palette = screen.getByTestId("command-palette");
      expect(within(palette).queryByText("New thread")).toBeNull();
      expect(screen.queryByRole("option")).toBeNull();
      const results = screen.getByRole("listbox", { name: "Threads" });
      expect(within(results).queryAllByRole("group")).toHaveLength(0);
      for (const heading of ["Recent", "Threads", "Archived"]) {
        expect(
          within(results).queryByText(heading, { exact: true }),
        ).toBeNull();
      }
      expect(searchField().hasAttribute("aria-activedescendant")).toBe(false);
      expect(palette.querySelector("[data-palette-footer]")).toBeNull();
      fireEvent.keyDown(searchField(), { key: "Enter" });
      fireEvent.keyDown(searchField(), { key: "Enter", metaKey: true });
      fireEvent.keyDown(searchField(), { key: "Enter", ctrlKey: true });
      expect(
        screen.getByRole("combobox", { name: "Search threads" }),
      ).toBeTruthy();
      expect(testState.calls).toEqual([]);
      expect(routeNavigateMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["loading", "Loading threads"],
    ["error", "Couldn’t load threads"],
  ])(
    "does not mistake %s for a genuinely empty account",
    async (state, message) => {
      modeState.recentLoading = state === "loading";
      modeState.recentError = state === "error";
      renderPalette();
      await openThreadSearch();
      await screen.findByText(message);
      expect(screen.queryByText("No threads")).toBeNull();
      expect(screen.queryByRole("option")).toBeNull();
      expect(searchField().hasAttribute("aria-activedescendant")).toBe(false);
      expect(
        screen
          .getByTestId("command-palette")
          .querySelector("[data-palette-footer]"),
      ).toBeNull();
    },
  );

  it("explains Escape at the mode exit control without adding a footer hint", async () => {
    renderPalette();
    await openThreadSearch();
    const close = await screen.findByRole("button", {
      name: "Return to commands",
    });
    act(() => close.focus());
    expectText(await screen.findByRole("tooltip"), "Return to commands (Esc)");
    expect(document.querySelector("[data-palette-footer]")).toBeNull();
    fireEvent.keyDown(close, { key: "Escape" });
    await screen.findByRole("combobox", { name: "Search commands" });
  });

  it("returns from an empty thread query with Backspace", async () => {
    renderPalette();
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });

    fireEvent.keyDown(input, { key: "Backspace" });

    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search commands" }),
      ).toBeTruthy(),
    );
    expect(testState.calls).toEqual([]);
  });

  it("shows active recents in update order with project metadata and follow-up status", async () => {
    modeState.activeRecents = [
      makeThread("saved-draft", { status: "pending", updatedAt: 1 }),
      makeThread("older", { updatedAt: Date.now() - 100 }),
      makeThread("newer", { updatedAt: Date.now(), lastReadAt: Date.now() }),
    ];
    modeState.threadDraftIds.add("newer");
    modeState.searchResponse = {
      active: { total: 0, totalCapped: false, results: [] },
      archived: {
        total: 1,
        totalCapped: false,
        results: [
          {
            thread: makeThread("archived", { archivedAt: Date.now() }),
            matches: [],
          },
        ],
      },
    };
    renderPalette();
    await openThreadSearch();
    await screen.findByRole("combobox", { name: "Search threads" });
    const results = screen.getByRole("listbox", { name: "Threads" });
    const rows = within(results).getAllByRole("option");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Title newer"),
      expect.stringContaining("Title older"),
      expect.stringContaining("Title saved-draft"),
    ]);
    expect(screen.queryByRole("button", { name: "Thread scope" })).toBeNull();
    expect(
      within(rows[0]).getByRole("img", {
        name: "Thread has unsubmitted draft",
      }),
    ).toBeTruthy();
    expect(rows[0].querySelector('[data-icon="Edit"]')).not.toBeNull();
    expect(results.querySelectorAll('[data-icon="Folder"]')).toHaveLength(3);
    expectClasses(results, "p-1");
    expectClasses(within(results).getByText("Active"), "px-2", "py-1");
    for (const row of rows) {
      const metadata = row.querySelector("[data-palette-thread-metadata]");
      expectText(metadata, "Palette project");
      expectClasses(metadata, "min-w-0", "truncate", "text-subtle-foreground");
      expectClasses(row, "px-2", "py-1.5", "min-h-11");
    }
  });

  it("keeps the highlighted thread across filter changes and clamps it when removed", async () => {
    modeState.activeRecents = [
      makeThread("first"),
      makeThread("selected", { updatedAt: 1 }),
    ];
    modeState.archivedRecents = [makeThread("archived", { archivedAt: 1 })];
    const { store } = renderPalette();
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expectText(selectedOption(), "Title selected");
    act(() => store.set(paletteThreadLifecyclesAtom, ["archived", "active"]));
    expect(
      screen
        .getAllByRole("group")
        .map((group) => group.textContent?.split("Title")[0]),
    ).toEqual(["Active", "Archived"]);
    expectText(selectedOption(), "Title selected");
    act(() => store.set(paletteThreadLifecyclesAtom, ["archived"]));
    expectText(selectedOption(), "Title archived");
    expect(input.getAttribute("aria-activedescendant")).toBe(
      selectedOption()?.id,
    );
  });

  it("loads archived recents only while Archived is selected and the query is empty", async () => {
    const { store } = renderPalette();
    await openThreadSearch();
    await screen.findByRole("combobox", { name: "Search threads" });
    expect(modeState.archivedRecentsEnabled).toBe(false);

    act(() => store.set(paletteThreadLifecyclesAtom, ["active", "archived"]));
    expect(modeState.archivedRecentsEnabled).toBe(true);

    fireEvent.change(searchField(), { target: { value: "match" } });
    expect(modeState.archivedRecentsEnabled).toBe(false);

    fireEvent.change(searchField(), { target: { value: "  " } });
    expect(modeState.archivedRecentsEnabled).toBe(true);
  });

  it("operates the lifecycle filter with the keyboard without selecting a result", async () => {
    modeState.activeRecents = [makeThread("active")];
    const { store } = renderPalette();
    await openThreadSearch();
    await screen.findByRole("combobox", { name: "Search threads" });
    const trigger = screen.getByRole("button", {
      name: "Filter and sort: Active, Relevance",
    });
    expectClasses(trigger, "text-subtle-foreground");
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const archived = await screen.findByRole("menuitemcheckbox", {
      name: "Archived",
    });
    act(() => archived.focus());
    fireEvent.keyDown(archived, { key: "Enter" });
    expect(store.get(paletteThreadLifecyclesAtom)).toEqual([
      "active",
      "archived",
    ]);
    expect(trigger.getAttribute("aria-label")).toBe(
      "Filter and sort: All, Relevance",
    );
    expect(routeNavigateMock).not.toHaveBeenCalled();
    fireEvent.keyDown(archived, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(
      screen.getByRole("combobox", { name: "Search threads" }),
    ).toBeTruthy();
  });

  it.each(["", "match"])(
    "keeps saved messages with Active and caps Active at six and Archived at three for query '%s'",
    async (query) => {
      const active = Array.from({ length: 7 }, (_, index) =>
        makeThread(`active-${index}`, {
          status: index === 1 ? "pending" : "idle",
        }),
      );
      const archived = Array.from({ length: 4 }, (_, index) =>
        makeThread(`archived-${index}`, { archivedAt: 1 }),
      );
      modeState.activeRecents = active;
      modeState.archivedRecents = archived;
      modeState.searchResponse = {
        active: {
          total: 7,
          totalCapped: false,
          results: active.map((thread) => ({ thread, matches: [] })),
        },
        archived: {
          total: 4,
          totalCapped: false,
          results: archived.map((thread) => ({ thread, matches: [] })),
        },
      };
      const { store } = renderPalette({ lifecycles: ["active", "archived"] });
      await openThreadSearch();
      const input = await screen.findByRole("combobox", {
        name: "Search threads",
      });
      fireEvent.change(input, { target: { value: query } });
      expect(screen.queryByRole("group", { name: "Drafts" })).toBeNull();
      expect(
        within(screen.getByRole("group", { name: "Active" })).getAllByRole(
          "option",
        ),
      ).toHaveLength(7);
      expect(
        within(screen.getByRole("group", { name: "Archived" })).getAllByRole(
          "option",
        ),
      ).toHaveLength(4);
      fireEvent.click(
        screen.getByRole("option", { name: "Show more threads" }),
      );
      expect(
        within(screen.getByRole("group", { name: "Active" })).getAllByRole(
          "option",
        ),
      ).toHaveLength(7);
      expect(
        within(screen.getByRole("group", { name: "Archived" })).getAllByRole(
          "option",
        ),
      ).toHaveLength(4);
      expectText(selectedOption(), "Title active-6");
      act(() => store.set(paletteThreadLifecyclesAtom, ["active"]));
      expect(
        screen.getByRole("option", { name: "Show more threads" }),
      ).toBeTruthy();
      expect(document.querySelector("[data-palette-footer]")).toBeNull();
    },
  );

  it("groups lifecycle with headings while preserving highlights and attention status", async () => {
    const active = makeThread("active", {
      title: "Matching active thread",
      lastReadAt: Date.now(),
    });
    const archived = makeThread("archived", { archivedAt: Date.now() });
    modeState.searchResponse = {
      active: {
        total: 1,
        totalCapped: false,
        results: [
          {
            thread: active,
            matches: [
              {
                sourceKind: "title",
                text: "Matching active thread",
                highlightRanges: [{ start: 0, end: 8 }],
                sourceSeq: null,
              },
            ],
          },
        ],
      },
      archived: {
        total: 1,
        totalCapped: false,
        results: [{ thread: archived, matches: [] }],
      },
    };
    renderPalette({ lifecycles: ["active", "archived"] });
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });
    fireEvent.change(input, { target: { value: "match" } });
    const results = screen.getByRole("listbox", { name: "Threads" });
    const rows = within(results).getAllByRole("option");
    expect(rows).toHaveLength(2);
    const match = rows[0].querySelector("mark");
    expectText(match, "Matching");
    expectClasses(match, "bg-[var(--sidebar-search-match)]", "text-foreground");
    expectClasses(match?.closest(".bb-thread-title"), "text-foreground");
    expect(
      within(rows[1]).getByRole("img", { name: "Unread thread succeeded" }),
    ).toBeTruthy();
    expect(results.querySelector('[data-icon="Archive"]')).toBeNull();
    expectClasses(within(results).getByText("Active"), "px-2", "py-1");
    expectClasses(within(results).getByText("Archived"), "px-2", "py-1");
    const groups = within(results).getAllByRole("group");
    expect(groups).toHaveLength(2);
    for (const [index, name] of ["Active", "Archived"].entries()) {
      const group = within(results).getByRole("group", { name });
      expect(within(group).getAllByRole("option")).toEqual([rows[index]]);
      const label = within(group).getByText(name);
      expect(group.getAttribute("aria-labelledby")).toBe(label.id);
      expect(group.hasAttribute("tabindex")).toBe(false);
      expect(label.hasAttribute("tabindex")).toBe(false);
    }
    expect(
      rows[1].querySelector("[data-palette-thread-metadata]")?.textContent,
    ).toBe("Palette project · just now");
    expect(within(results).queryByText("Recent")).toBeNull();
    expect(
      results.querySelectorAll("[data-palette-thread-status]"),
    ).toHaveLength(1);
    expect(
      rows[1].querySelector("[data-palette-thread-details]")?.lastElementChild,
    ).toBe(
      within(rows[1]).getByRole("img", { name: "Unread thread succeeded" }),
    );
  });

  it("caps mixed matches, expands sections independently, and resets on query changes", async () => {
    const active = Array.from({ length: 8 }, (_, index) =>
      makeThread(`active-${index}`),
    );
    const archived = Array.from({ length: 8 }, (_, index) =>
      makeThread(`archived-${index}`, { archivedAt: Date.now() }),
    );
    modeState.activeRecents = active;
    modeState.searchResponse = {
      active: {
        total: 8,
        totalCapped: false,
        results: active.map((thread) => ({ thread, matches: [] })),
      },
      archived: {
        total: 8,
        totalCapped: false,
        results: archived.map((thread) => ({ thread, matches: [] })),
      },
    };
    renderPalette({ lifecycles: ["active", "archived"] });
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });
    expect(screen.getAllByRole("option")).toHaveLength(7);
    expect(screen.getByText("Show more")).toBeTruthy();
    fireEvent.change(input, { target: { value: "match" } });
    const activeGroup = screen.getByRole("group", { name: "Active" });
    const archivedGroup = screen.getByRole("group", { name: "Archived" });
    expect(
      within(activeGroup)
        .getAllByRole("option")
        .map((row) => row.textContent),
    ).toEqual([
      ...Array.from({ length: 6 }, (_, index) =>
        expect.stringContaining(`Title active-${index}`),
      ),
      "Show more",
    ]);
    expect(within(archivedGroup).getAllByRole("option")).toHaveLength(4);
    expectClasses(activeGroup, "not-last:mb-2");
    const more = within(activeGroup).getByRole("option", {
      name: "Show more threads",
    });
    expectClasses(more, "text-xs", "text-subtle-foreground");
    expectNoClasses(more, "font-medium");
    expectClasses(
      within(activeGroup).getByText("Active", { selector: "div" }),
      "text-xs",
      "font-normal",
      "text-subtle-foreground",
    );
    expect(more.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    for (let index = 0; index < 6; index++)
      fireEvent.keyDown(input, { key: "ArrowDown" });
    expectClasses(more.parentElement, "bg-state-hover", "text-foreground");
    expect(input.getAttribute("aria-activedescendant")).toBe(more.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(within(activeGroup).getAllByRole("option")).toHaveLength(8);
    expect(within(archivedGroup).getAllByRole("option")).toHaveLength(4);
    expect(input.getAttribute("aria-activedescendant")).toBe(
      within(activeGroup).getAllByRole("option")[6].id,
    );
    expect(
      within(activeGroup)
        .getAllByRole("option")[6]
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(document.activeElement).toBe(input);
    expect(routeNavigateMock).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "changed" } });
    expect(within(activeGroup).getAllByRole("option")).toHaveLength(7);
    fireEvent.click(
      within(archivedGroup).getByRole("option", {
        name: "Show more archived threads",
      }),
    );
    expect(within(activeGroup).getAllByRole("option")).toHaveLength(7);
    expect(within(archivedGroup).getAllByRole("option")).toHaveLength(8);
    expect(input.getAttribute("aria-activedescendant")).toBe(
      within(archivedGroup).getAllByRole("option")[3].id,
    );
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByRole("group", { name: "Active" })).toBeTruthy();
    expect(screen.getAllByRole("option")).toHaveLength(7);
    expect(screen.getByText("Show more")).toBeTruthy();
  });

  it("matches loaded titles on the first character and keeps the highlight when server rows merge in", async () => {
    const now = Date.now();
    modeState.activeRecents = Array.from({ length: 6 }, (_, index) =>
      makeThread(`fix-${index}`, {
        title: `Fix ${index}`,
        lastReadAt: now,
        updatedAt: now - index,
      }),
    );
    renderPalette();
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });
    fireEvent.change(input, { target: { value: "f" } });
    expect(optionTitles()).toHaveLength(6);
    expect(
      screen.getAllByRole("option")[0].querySelector("mark")?.textContent,
    ).toBe("F");
    fireEvent.change(input, { target: { value: "fix" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expectText(selectedOption(), "Fix 1");
    setSearchResponse({
      active: {
        total: 2,
        totalCapped: false,
        results: [
          {
            thread: makeThread("message-only", { title: "Weekly sync" }),
            matches: [
              {
                sourceKind: "assistant_message",
                text: "we should fix it",
                highlightRanges: [{ start: 10, end: 13 }],
                sourceSeq: 7,
              },
            ],
          },
          {
            thread: modeState.activeRecents[2],
            matches: [
              {
                sourceKind: "user_message",
                text: "please fix 2",
                highlightRanges: [{ start: 7, end: 10 }],
                sourceSeq: 12,
              },
            ],
          },
        ],
      },
      archived: { total: 0, totalCapped: false, results: [] },
    });
    expect(optionTitles()).toEqual([
      expect.stringContaining("Fix 0"),
      expect.stringContaining("Fix 1"),
      expect.stringContaining("please fix 2"),
      expect.stringContaining("Fix 3"),
      expect.stringContaining("Fix 4"),
      expect.stringContaining("Fix 5"),
      "Show more",
    ]);
    expectText(selectedOption(), "Fix 1");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(routeNavigateMock).toHaveBeenCalledWith(
        "/projects/project-1/threads/fix-2",
        { state: { searchMessageSeq: 12, searchThreadId: "fix-2" } },
      ),
    );
  });

  it("keeps a highlighted row in view when server rows push it down", async () => {
    const now = Date.now();
    modeState.activeRecents = Array.from({ length: 6 }, (_, index) =>
      makeThread(`fix-${index}`, {
        title: `Fix ${index}`,
        lastReadAt: now,
        updatedAt: now - index,
      }),
    );
    renderPalette();
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });
    fireEvent.change(input, { target: { value: "fx" } });
    for (let index = 0; index < 5; index++)
      fireEvent.keyDown(input, { key: "ArrowDown" });
    expectText(selectedOption(), "Fix 5");
    setSearchResponse({
      active: {
        total: 1,
        totalCapped: false,
        results: [
          {
            thread: makeThread("fx-rollout", { title: "Fx rollout" }),
            matches: [
              {
                sourceKind: "title",
                text: "Fx rollout",
                highlightRanges: [{ start: 0, end: 2 }],
                sourceSeq: null,
              },
            ],
          },
        ],
      },
      archived: { total: 0, totalCapped: false, results: [] },
    });
    expectText(selectedOption(), "Fix 5");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expectText(selectedOption(), "Fix 4");
    expect(optionTitles()).toContainEqual(expect.stringContaining("Fix 5"));
    expect(optionTitles()).not.toContain("Show more");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expectText(selectedOption(), "Fix 5");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(routeNavigateMock).toHaveBeenCalledWith(
        "/projects/project-1/threads/fix-5",
      ),
    );
  });

  it("puts an exact title match first even when the server ranks message matches above it", async () => {
    const now = Date.now();
    const thread = (id: string, title: string, minutesAgo: number) =>
      makeThread(id, {
        title,
        lastReadAt: now,
        updatedAt: now - minutesAgo * 60_000,
      });
    const mossPlugins = thread("moss-plugins", "Moss plugins", 600);
    const sceneSeed = thread("scene-seed", "SceneSeed", 5);
    const briefs = thread("briefs", "Briefs & Action Cards", 10);
    const contentPlan = thread("content", "Content strategy and calendar", 20);
    const blogPost = thread("blog", "Plugins blog post", 30);
    const mossEditor = thread("moss-editor", "Moss editor in bb", 40);
    modeState.activeRecents = [
      sceneSeed,
      briefs,
      contentPlan,
      blogPost,
      mossEditor,
      mossPlugins,
    ];
    const message = (text: string, term: string, sourceSeq: number) => ({
      sourceKind: "assistant_message" as const,
      text,
      highlightRanges: [
        {
          start: text.toLowerCase().indexOf(term),
          end: text.toLowerCase().indexOf(term) + term.length,
        },
      ],
      sourceSeq,
    });
    modeState.searchResponse = {
      active: {
        total: 5,
        totalCapped: false,
        results: [
          {
            thread: sceneSeed,
            matches: [
              message(
                "The required Moss authoring files are still unavailable on this host",
                "moss",
                3,
              ),
            ],
          },
          {
            thread: briefs,
            matches: [
              message(
                "Ready at https://github.com/brsbl/bb-plugins/pull/240",
                "plugins",
                4,
              ),
            ],
          },
          {
            thread: mossPlugins,
            matches: [
              message(
                "Command: git reset --hard origin/bb/moss-viewer-plugin",
                "moss",
                88,
              ),
            ],
          },
          {
            thread: contentPlan,
            matches: [
              message("I pinned the three Moss notes for this post", "moss", 5),
            ],
          },
          {
            thread: blogPost,
            matches: [
              {
                sourceKind: "title",
                text: "Plugins blog post",
                highlightRanges: [{ start: 0, end: 7 }],
                sourceSeq: null,
              },
            ],
          },
        ],
      },
      archived: { total: 0, totalCapped: false, results: [] },
    };
    renderPalette();
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });

    fireEvent.change(input, { target: { value: "moss" } });
    expect(
      screen
        .getAllByRole("option")
        .slice(0, 2)
        .map((option) => option.querySelector(".bb-thread-title")?.textContent)
        .sort(),
    ).toEqual(["Moss editor in bb", "Moss plugins"]);

    fireEvent.change(input, { target: { value: "moss plugins" } });
    const [first] = screen.getAllByRole("option");
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(first.querySelector(".bb-thread-title")?.textContent).toBe(
      "Moss plugins",
    );
    expect(first.querySelector(".bb-thread-title mark")?.textContent).toBe(
      "Moss plugins",
    );
    expectText(
      first.querySelector("[data-palette-thread-excerpt]"),
      "git reset",
    );
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(routeNavigateMock).toHaveBeenCalledWith(
        "/projects/project-1/threads/moss-plugins",
        { state: { searchMessageSeq: 88, searchThreadId: "moss-plugins" } },
      ),
    );
  });

  it("keeps loaded matches when the server search fails", async () => {
    modeState.activeRecents = [makeThread("fix", { title: "Fix it" })];
    modeState.searchError = true;
    renderPalette();
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });
    fireEvent.change(input, { target: { value: "fix" } });
    expect(optionTitles()).toEqual([expect.stringContaining("Fix it")]);
    expect(screen.queryByText("Couldn’t load threads")).toBeNull();
    fireEvent.change(input, { target: { value: "zz" } });
    await screen.findByText("Couldn’t load threads");
  });

  it("matches titles and project names from already loaded compact sidebar pages", async () => {
    modeState.compactCursor = "start";
    const { queryClient } = renderPalette();
    queryClient.setQueryData(compactSidebarPagesQueryKey(), {
      pages: [
        {
          startCursor: "start",
          nextCursor: null,
          threads: [makeThread("later", { title: "Zebra" })],
        },
      ],
      pageParams: [null],
    });
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });

    fireEvent.change(input, { target: { value: "z" } });
    expect(selectedOption()?.textContent).toContain("Zebra");
    fireEvent.change(input, { target: { value: "pal" } });
    expect(selectedOption()?.textContent).toContain("Zebra");
  });

  it("highlights the project name for threads listed by project", async () => {
    modeState.activeRecents = [makeThread("other", { title: "Unrelated" })];
    renderPalette();
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });
    fireEvent.change(input, { target: { value: "pal" } });
    const metadata = screen
      .getByRole("option", { name: /Unrelated/ })
      .querySelector("[data-palette-thread-metadata]");
    expect(metadata?.querySelector("mark")?.textContent).toBe("Pal");
  });

  it.each([
    [["active"], "No matching threads"],
    [["archived"], "Type at least 2 characters"],
  ] as const)(
    "explains a one-character miss with lifecycles %j",
    async (lifecycles, message) => {
      modeState.activeRecents = [makeThread("fix", { title: "Fix it" })];
      renderPalette({ lifecycles: [...lifecycles] });
      await openThreadSearch();
      const input = await screen.findByRole("combobox", {
        name: "Search threads",
      });
      fireEvent.change(input, { target: { value: "z" } });
      await screen.findByText(message);
      expect(screen.queryByRole("option")).toBeNull();
    },
  );

  it.each(["active", "archived"] as const)(
    "shows six %s-only matches and opens a revealed result",
    async (lifecycle) => {
      const threads = Array.from({ length: 7 }, (_, index) =>
        makeThread(`${lifecycle}-${index}`, {
          archivedAt: lifecycle === "archived" ? Date.now() : null,
        }),
      );
      modeState.searchResponse = {
        active: { total: 0, totalCapped: false, results: [] },
        archived: { total: 0, totalCapped: false, results: [] },
        [lifecycle]: {
          total: 7,
          totalCapped: false,
          results: threads.map((thread) => ({ thread, matches: [] })),
        },
      };
      renderPalette({ lifecycles: [lifecycle] });
      await openThreadSearch();
      const input = await screen.findByRole("combobox", {
        name: "Search threads",
      });
      fireEvent.change(input, { target: { value: "match" } });
      expect(screen.getAllByRole("group")).toHaveLength(1);
      const rows = screen.getAllByRole("option");
      expect(rows).toHaveLength(7);
      expect(rows[5].textContent).toContain(`Title ${lifecycle}-5`);
      expect(rows[6].textContent).toBe("Show more");
      fireEvent.keyDown(input, { key: "End" });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.queryByText("Show more")).toBeNull();
      expect(screen.getAllByRole("option")).toHaveLength(7);
      expect(screen.getAllByRole("option")[6].textContent).toContain(
        `Title ${lifecycle}-6`,
      );
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(routeNavigateMock).toHaveBeenCalled());
      expect(routeNavigateMock.mock.calls[0][0]).toContain(`${lifecycle}-6`);
    },
  );

  it("keeps active and archived search results and restores active recents on clear", async () => {
    modeState.activeRecents = [makeThread("recent-active")];
    modeState.searchResponse = {
      active: {
        total: 1,
        totalCapped: false,
        results: [{ thread: makeThread("active"), matches: [] }],
      },
      archived: {
        total: 1,
        totalCapped: false,
        results: [
          {
            thread: makeThread("archived", { archivedAt: Date.now() }),
            matches: [],
          },
        ],
      },
    };
    renderPalette({ lifecycles: ["active", "archived"] });
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });
    fireEvent.change(input, { target: { value: "match" } });

    const results = screen.getByRole("listbox", { name: "Threads" });
    const rows = within(results).getAllByRole("option");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Title active");
    expect(rows[1]?.textContent).toContain("Title archived");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(rows[1]?.getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(rows[1].id);
    expect(rows[1].closest('[role="group"]')).toBe(
      within(results).getByRole("group", { name: "Archived" }),
    );
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(rows[0]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.change(input, { target: { value: "" } });
    expect(within(results).getAllByRole("option")).toHaveLength(1);
    expect(within(results).getByRole("option").textContent).toContain(
      "recent-active",
    );
    expect(
      within(results).getByRole("option").getAttribute("aria-selected"),
    ).toBe("true");
    expect(within(results).getByText("Active")).toBeTruthy();
    expect(within(results).getAllByRole("group")).toHaveLength(1);
    expect(
      within(within(results).getByRole("group", { name: "Active" })).getByRole(
        "option",
      ),
    ).toBe(within(results).getByRole("option"));
    expect(within(results).queryByText("Threads", { exact: true })).toBeNull();
    expect(within(results).queryByText("Archived")).toBeNull();
  });

  it.each(["", "match"])(
    "shows only meaningful status after left-aligned metadata for query '%s'",
    async (query) => {
      const threads = [
        makeThread("idle", { lastReadAt: Date.now() }),
        makeThread("working", {
          lastReadAt: Date.now(),
          runtime: {
            displayStatus: "active",
            failure: null,
          },
        }),
        makeThread("draft", { lastReadAt: Date.now() }),
        makeThread("waiting", { hasPendingInteraction: true }),
        makeThread("workflow", {
          lastReadAt: Date.now(),
          activity: {
            ...makeThread("workflow").activity,
            activeWorkflowCount: 1,
          },
        }),
      ];
      modeState.threadDraftIds.add("draft");
      modeState.activeRecents = threads;
      modeState.searchResponse = {
        active: {
          total: threads.length,
          totalCapped: false,
          results: threads.map((thread) => ({ thread, matches: [] })),
        },
        archived: { total: 0, totalCapped: false, results: [] },
      };
      renderPalette();
      await openThreadSearch();
      const input = await screen.findByRole("combobox", {
        name: "Search threads",
      });
      fireEvent.change(input, { target: { value: query } });
      const results = screen.getByRole("listbox", { name: "Threads" });
      await waitFor(() =>
        expect(within(results).getAllByRole("option")).toHaveLength(5),
      );
      const idleRow = within(results).getByRole("option", {
        name: /Title idle/,
      });
      expect(within(idleRow).queryByRole("img")).toBeNull();
      expect(idleRow.querySelector("[data-palette-thread-status]")).toBeNull();
      expect(
        idleRow.querySelector("[data-palette-thread-details]")?.children,
      ).toHaveLength(1);
      for (const [title, label, icon] of [
        ["Title working", "Thread working", "Loading"],
        ["Title draft", "Thread has unsubmitted draft", "Edit"],
        ["Title waiting", "Thread needs user input", "CircleQuestion"],
        ["Title workflow", "Workflow running", "Workflow"],
      ]) {
        const row = within(results).getByRole("option", {
          name: new RegExp(title),
        });
        const status = within(row).getByRole("img", { name: label });
        const details = row.querySelector("[data-palette-thread-details]");
        const metadata = details?.querySelector(
          "[data-palette-thread-metadata]",
        );
        const separator = details?.querySelector(
          "[data-palette-thread-status-separator]",
        );
        expect(details?.firstElementChild).toBe(metadata);
        expect(metadata?.nextElementSibling).toBe(separator);
        expectText(separator, "·");
        expect(separator?.getAttribute("aria-hidden")).toBe("true");
        expect(separator?.nextElementSibling).toBe(status);
        expectClasses(status, "size-3.5", "shrink-0", "cursor-default");
        const glyphRoot = status.querySelector("[data-icon-root]");
        expect(
          glyphRoot?.closest(`[data-icon="${icon}"]`) ??
            glyphRoot?.querySelector(`[data-icon="${icon}"]`),
        ).toBeTruthy();
        expectClasses(glyphRoot, "size-3.5");
        expect(status.hasAttribute("tabindex")).toBe(false);
        expect(status.closest('button, [role="button"]')).toBeNull();
        expect(
          status
            .querySelector('[data-motion="shine"]')
            ?.closest('[aria-hidden="true"]') ?? null,
        ).toBeNull();
        const projectIcon = metadata?.querySelector('[data-icon="Folder"]');
        expectClasses(projectIcon, "size-3.5");
        expect(projectIcon?.getAttribute("aria-hidden")).toBe("true");
        expect(
          row.querySelector("[data-palette-thread-metadata]")?.textContent,
        ).toContain("Palette project");
      }
      expect(within(results).getByText("Active")).toBeTruthy();
      expect(within(results).queryByText("Archived")).toBeNull();
    },
  );

  it("uses live plugin status with the sidebar's attention priority", async () => {
    modeState.activeRecents = [
      makeThread("plugin", { lastReadAt: Date.now() }),
      makeThread("waiting", { hasPendingInteraction: true }),
    ];
    const pluginStatus = {
      icon: "Check",
      label: "Checks passed",
      tone: "success" as const,
    };
    setPluginThreadRowStatus("waiting", "checks", pluginStatus);
    renderPalette();
    await openThreadSearch();
    await screen.findByRole("combobox", { name: "Search threads" });
    const row = screen.getByRole("option", { name: /Title plugin/ });
    expect(within(row).queryByRole("img")).toBeNull();
    act(() => setPluginThreadRowStatus("plugin", "checks", pluginStatus));
    const status = within(row).getByRole("img", { name: "Checks passed" });
    expectClasses(status.querySelector('[data-icon="Check"]'), "size-3.5");
    expect(
      within(screen.getByRole("option", { name: /Title waiting/ })).getByRole(
        "img",
        {
          name: "Thread needs user input",
        },
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("option", { name: /Title waiting/ })).queryByRole(
        "img",
        {
          name: "Checks passed",
        },
      ),
    ).toBeNull();
    act(() => resetPluginThreadRowStatusesForTest());
    expect(within(row).queryByRole("img")).toBeNull();
  });

  it("reveals the whole matched phrase when only its first word fits", async () => {
    const text =
      "Can you review the article on exporting dashboard data to a spreadsheet?";
    const start = text.indexOf("dashboard");
    modeState.searchResponse = {
      active: {
        total: 1,
        totalCapped: false,
        results: [
          {
            thread: makeThread("help"),
            matches: [
              {
                sourceKind: "user_message",
                text,
                sourceSeq: 12,
                highlightRanges: [
                  { start, end: start + 9 },
                  { start: start + 10, end: start + 14 },
                ],
              },
            ],
          },
        ],
      },
      archived: { total: 0, totalCapped: false, results: [] },
    };
    renderPalette();
    await openThreadSearch();
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.matches("[data-palette-thread-excerpt]"))
          return new DOMRect(0, 0, 360, 16);
        if (this.matches("mark"))
          return this.textContent === "dashboard"
            ? new DOMRect(270, 0, 70, 16)
            : new DOMRect(344, 0, 30, 16);
        return new DOMRect();
      });
    try {
      fireEvent.change(screen.getByRole("combobox"), {
        target: { value: "dashboard data" },
      });
      const excerpt = screen
        .getByRole("option")
        .querySelector("[data-palette-thread-excerpt]");
      expect(excerpt?.textContent).toMatch(/^….*dashboard data/);
      expect(
        Array.from(
          excerpt?.querySelectorAll("mark") ?? [],
          (mark) => mark.textContent,
        ),
      ).toEqual(["dashboard", "data"]);
    } finally {
      rect.mockRestore();
    }
  });

  it("opens an archived message match with its anchor", async () => {
    modeState.searchResponse = {
      active: { total: 0, totalCapped: false, results: [] },
      archived: {
        total: 1,
        totalCapped: false,
        results: [
          {
            thread: makeThread("archived-message", {
              archivedAt: Date.now(),
            }),
            matches: [
              {
                sourceKind: "user_message",
                text: "matching archived message",
                sourceSeq: 42,
                highlightRanges: [{ start: 0, end: 8 }],
              },
            ],
          },
        ],
      },
    };
    renderPalette({ lifecycles: ["archived"] });
    await openThreadSearch();
    const input = await screen.findByRole("combobox", {
      name: "Search threads",
    });
    fireEvent.change(input, { target: { value: "matching" } });
    const results = screen.getByRole("listbox", { name: "Threads" });
    expect(within(results).getByText("Archived")).toBeTruthy();
    expect(within(results).getAllByRole("group")).toHaveLength(1);
    expect(
      within(
        within(results).getByRole("group", { name: "Archived" }),
      ).getByRole("option"),
    ).toBe(screen.getByRole("option"));
    expect(within(results).queryByText("Threads", { exact: true })).toBeNull();
    expect(results.querySelector('[data-icon="Archive"]')).toBeNull();
    expect(screen.getByRole("option").querySelector("mark")?.textContent).toBe(
      "matching",
    );
    const option = screen.getByRole("option");
    expect(option.querySelector(".bb-thread-title")?.textContent).toBe(
      "Title archived-message",
    );
    const excerpt = option.querySelector("[data-palette-thread-excerpt]");
    expect(excerpt?.textContent).toBe("matching archived message");
    expect(excerpt?.querySelector("mark")?.textContent).toBe("matching");
    expect(option.querySelector("[data-palette-thread-metadata]")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });

    const state = {
      searchMessageSeq: 42,
      searchThreadId: "archived-message",
    };
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(routeNavigateMock).toHaveBeenCalledWith(
      "/projects/project-1/threads/archived-message",
      { state },
    );
  });

  it("filters as the user types and keeps the selection on a live row", async () => {
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());

    fireEvent.keyDown(searchField(), { key: "ArrowDown" });
    fireEvent.keyDown(searchField(), { key: "ArrowDown" });
    fireEvent.change(searchField(), { target: { value: "terminal" } });

    await waitFor(() => expect(optionTitles()).toHaveLength(1));
    expect(selectedOption()?.textContent).toContain("Open terminal");
    expect(selectedOption()?.textContent).not.toContain("Files and terminal");
    expect(within(commandList()).queryAllByRole("group")).toHaveLength(0);
  });

  it("keeps hidden categories searchable and browser targets visible", async () => {
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());

    for (const [query, title] of [
      ["window and layout", "Toggle panel"],
      ["files and terminal", "Open terminal"],
      ["composer and models", "Focus composer"],
    ]) {
      fireEvent.change(searchField(), { target: { value: query } });
      await waitFor(() => expect(optionTitles()).toHaveLength(1));
      expect(selectedOption()?.textContent).toContain(title);
      expect(selectedOption()?.textContent?.toLowerCase()).not.toContain(query);
      expect(within(commandList()).queryAllByRole("group")).toHaveLength(0);
    }

    fireEvent.change(searchField(), { target: { value: "reload" } });
    await waitFor(() => expect(optionTitles()).toHaveLength(1));
    expect(selectedOption()?.textContent).toContain("Reload page");
    expect(selectedOption()?.textContent).toContain("Browser");
  });

  it("finds commands when the query starts with a space", async () => {
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());

    fireEvent.change(searchField(), { target: { value: "> new thread" } });

    await waitFor(() => expect(optionTitles()).toHaveLength(1));
    expect(selectedOption()?.textContent).toContain("New thread");
  });

  it("wraps at both ends of the list", async () => {
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());
    const lastTitle = optionTitles().at(-1);

    fireEvent.keyDown(searchField(), { key: "ArrowUp" });
    expect(selectedOption()?.textContent).toBe(lastTitle);

    fireEvent.keyDown(searchField(), { key: "ArrowDown" });
    expect(selectedOption()?.textContent).toContain("New thread");
  });

  it.each(["Enter", "ArrowDown", "ArrowUp", "Home", "End"])(
    "leaves %s to an active IME composition",
    async (key) => {
      renderPalette();
      await openPalette();
      await waitFor(() => expect(searchField()).toBeTruthy());
      fireEvent.keyDown(searchField(), { key: "ArrowDown" });
      fireEvent.keyDown(searchField(), { key: "ArrowDown" });
      const activeDescendant = searchField().getAttribute(
        "aria-activedescendant",
      );

      fireEvent.compositionStart(searchField());
      const composingKey = new KeyboardEvent("keydown", {
        key,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      });
      fireEvent(searchField(), composingKey);

      expect(composingKey.defaultPrevented).toBe(false);

      expect(screen.getByRole("combobox")).toBeTruthy();
      expect(searchField().getAttribute("aria-activedescendant")).toBe(
        activeDescendant,
      );
      expect(testState.calls).toEqual([]);

      fireEvent.compositionEnd(searchField());
      if (key !== "Enter") {
        const navigation = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        });
        fireEvent(searchField(), navigation);

        expect(navigation.defaultPrevented).toBe(true);
        expect(searchField().getAttribute("aria-activedescendant")).not.toBe(
          activeDescendant,
        );
        expect(testState.calls).toEqual([]);
      }
    },
  );

  it("keeps composition confirmation separate from command activation", async () => {
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());

    fireEvent.change(searchField(), { target: { value: "toggle panel" } });
    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Toggle panel"),
    );
    const input = searchField();
    fireEvent.compositionStart(input);
    const confirmation = new KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    fireEvent(input, confirmation);

    expect(confirmation.defaultPrevented).toBe(false);
    expect(screen.queryByRole("combobox")).toBe(input);
    expect(testState.calls).toEqual([]);

    fireEvent.compositionEnd(input);
    const safariConfirmation = new KeyboardEvent("keydown", {
      key: "Enter",
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    fireEvent(input, safariConfirmation);

    expect(safariConfirmation.defaultPrevented).toBe(false);
    expect(screen.queryByRole("combobox")).toBe(input);
    expect(testState.calls).toEqual([]);

    const activation = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    fireEvent(input, activation);

    expect(activation.defaultPrevented).toBe(true);
    await waitFor(() => expect(testState.calls).toEqual(["panel.toggle"]));
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("keeps the default catalog unchanged after running a command", async () => {
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());
    const initialTitles = optionTitles();
    fireEvent.change(searchField(), { target: { value: "toggle panel" } });
    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Toggle panel"),
    );
    fireEvent.keyDown(searchField(), { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());

    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());
    expect(optionTitles()).toEqual(initialTitles);
  });

  it("scrolls the highlighted row into view when arrowing, but not on hover", async () => {
    const scrollIntoView = vi.spyOn(
      Element.prototype,
      "scrollIntoView",
    ) as unknown as ReturnType<typeof vi.fn>;
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());
    scrollIntoView.mockClear();

    fireEvent.keyDown(searchField(), { key: "ArrowDown" });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(scrollIntoView.mock.instances[0]).toBe(selectedOption());
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });

    fireEvent.keyDown(searchField(), { key: "End" });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));

    scrollIntoView.mockClear();
    fireEvent.pointerMove(screen.getAllByRole("option")[0] as HTMLElement);
    expect(scrollIntoView).not.toHaveBeenCalled();

    scrollIntoView.mockRestore();
  });

  it.each(["commands", "legacy"])(
    "lists a plugin's registered command and runs it",
    async (entryPoint) => {
      setPluginSlotRegistrations(
        "linear",
        collectPluginAppRegistrations({
          __bbPluginApp: true,
          setup(app) {
            const registration = {
              id: "open-issue",
              title: "Linear: open issue",
              run: () => {
                testState.calls.push("plugin-ran");
              },
            };
            if (entryPoint === "commands") app.commands.register(registration);
            else app.slots.commandPaletteAction(registration);
          },
        }),
      );
      renderPalette();
      await openPalette();
      await waitFor(() => expect(searchField()).toBeTruthy());

      fireEvent.change(searchField(), { target: { value: ">linear" } });
      await waitFor(() => expect(optionTitles()).toHaveLength(1));
      expect(optionTitles()?.[0]).toContain("Linear: open issue");
      fireEvent.keyDown(searchField(), { key: "Enter" });

      await waitFor(() => expect(testState.calls).toEqual(["plugin-ran"]));
    },
  );

  it.each([
    { mode: "commands", key: "c", shiftKey: false },
    { mode: "threads", key: "c", shiftKey: false },
    { mode: "commands", key: "C", shiftKey: true },
    { mode: "threads", key: "C", shiftKey: true },
  ])(
    "types a bare $key shortcut into the $mode search instead of running it",
    async ({ mode, key, shiftKey }) => {
      const run = vi.fn();
      setPluginSlotRegistrations(
        "linear",
        collectPluginAppRegistrations({
          __bbPluginApp: true,
          setup(app) {
            app.commands.register({
              id: "new-issue",
              title: "Linear: new issue",
              run,
            });
          },
        }),
      );
      testState.overrides = [
        {
          command: "plugin:linear/new-issue",
          shortcut: {
            key: "c",
            mod: false,
            meta: false,
            control: false,
            alt: false,
            shift: shiftKey,
          },
        },
      ];
      renderPalette();
      fireEvent.keyDown(window, { key, shiftKey });
      expect(run).toHaveBeenCalledTimes(1);
      run.mockClear();

      if (mode === "commands") await openPalette();
      else await openThreadSearch();
      await waitFor(() => expect(searchField()).toBeTruthy());

      expect(fireEvent.keyDown(searchField(), { key, shiftKey })).toBe(true);
      expect(run).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog")).toBeTruthy();
    },
  );

  it("dispatches defaults and overrides, respects availability, and unregisters disabled commands", async () => {
    let available = true;
    const run = vi.fn();
    const registrations = collectPluginAppRegistrations({
      __bbPluginApp: true,
      setup(app) {
        app.commands.register({
          id: "open-issue",
          title: "Linear: open issue",
          defaultShortcut: { key: "i", mod: true, shift: true },
          isAvailable: () => available,
          run,
        });
      },
    });
    setPluginSlotRegistrations("linear", registrations);
    const view = renderPalette();
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(1);
    available = false;
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(1);
    available = true;
    testState.overrides = [
      {
        command: "plugin:linear/open-issue",
        shortcut: {
          key: "u",
          mod: true,
          meta: false,
          control: false,
          alt: false,
          shift: true,
        },
      },
    ];
    view.unmount();
    renderPalette();
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "u", ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(2);
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());
    fireEvent.change(searchField(), { target: { value: ">linear" } });
    expect(screen.getByRole("option").textContent).toContain(
      "Ctrl + Shift + U",
    );
    fireEvent.keyDown(searchField(), {
      key: "i",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(run).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(searchField(), {
      key: "u",
      ctrlKey: true,
      shiftKey: true,
    });
    await waitFor(() => expect(run).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    act(() => removePluginSlotRegistrations("linear"));
    fireEvent.keyDown(window, { key: "u", ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(3);
    testState.overrides = [];
  });

  it.each([false, true])(
    "opens Installed plugins in Settings (compact: %s)",
    async (compact) => {
      renderPalette({ compact });
      await openPalette();
      await waitFor(() => expect(searchField()).toBeTruthy());
      fireEvent.change(searchField(), {
        target: { value: "installed plugins" },
      });
      await waitFor(() =>
        expect(selectedOption()?.textContent).toContain("Installed plugins"),
      );
      fireEvent.keyDown(searchField(), { key: "Enter" });
      await waitFor(() =>
        expect(screen.getByTestId("location").textContent).toBe(
          "/settings/plugins",
        ),
      );
    },
  );

  it("only includes Files settings when local helper access is available", async () => {
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());

    fireEvent.change(searchField(), {
      target: { value: "files settings" },
    });
    await waitFor(() =>
      expect(screen.queryAllByRole("option")).toHaveLength(0),
    );

    fireEvent.keyDown(searchField(), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    testState.filesAvailable = true;
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());
    fireEvent.change(searchField(), {
      target: { value: "files settings" },
    });

    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Files settings"),
    );
  });

  it("opens an installed plugin's settings page", async () => {
    testState.plugins.push({
      enabled: true,
      hasSettings: true,
      icon: null,
      id: "linear",
      name: "Linear",
    });
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());

    const pluginSettingsRow = await within(bucketGroup("Settings")).findByRole(
      "option",
      { name: "Linear settings" },
    );
    expect(pluginSettingsRow.textContent).not.toContain("Plugin settings");

    fireEvent.change(searchField(), {
      target: { value: "linear settings" },
    });
    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Linear settings"),
    );
    expect(selectedOption()?.textContent).not.toContain("Plugin settings");
    fireEvent.keyDown(searchField(), { key: "Enter" });

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/settings/plugins/linear",
      ),
    );
  });

  it("opens a plugin page", async () => {
    setPluginSlotRegistrations(
      "automations",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "automations",
            title: "Automations",
            icon: "Calendar",
            path: "automations",
            component: () => null,
          },
        ],
        threadPanelActions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());

    const pluginPageRow = within(bucketGroup("Plugins")).getByRole("option");
    expect(pluginPageRow.textContent).toBe("Automations");

    fireEvent.change(searchField(), { target: { value: "automations" } });
    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Automations"),
    );
    expect(selectedOption()?.textContent).not.toContain("Plugin pages");
    fireEvent.keyDown(searchField(), { key: "Enter" });

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/plugins/automations/automations",
      ),
    );
  });

  it("lists a plugin's commandPaletteAction and runs it", async () => {
    setPluginLogoUrls(
      new Map([
        [
          "linear",
          {
            displayName: "Linear",
            icon: null,
            compactIconUrl: null,
            logoUrl: null,
            logoDarkUrl: null,
            icons: new Map(),
          },
        ],
      ]),
    );
    setPluginSlotRegistrations(
      "linear",
      makePluginRegistrationSet({
        commandPaletteActions: [
          {
            target: "app",
            id: "open-issue",
            title: "Open issue",
            defaultShortcut: null,
            run: ({ navigate }) => {
              testState.calls.push("plugin-ran");
              navigate.toPluginPanel("issues", {
                subPath: "LIN-1",
              });
            },
          },
        ],
      }),
    );
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());

    const pluginRow = within(bucketGroup("Plugins")).getByRole("option");
    expect(pluginRow.textContent).toContain("Open issue");
    expect(pluginRow.textContent).toContain("Linear");

    fireEvent.change(searchField(), { target: { value: "linear" } });
    await waitFor(() => expect(optionTitles()).toHaveLength(1));
    expect(optionTitles()?.[0]).toContain("Open issue");
    expect(optionTitles()?.[0]).toContain("Linear");
    expect(within(commandList()).queryAllByRole("group")).toHaveLength(0);
    fireEvent.keyDown(searchField(), { key: "Enter" });

    await waitFor(() => expect(testState.calls).toEqual(["plugin-ran"]));
    expect(screen.getByTestId("location").textContent).toBe(
      "/plugins/linear/issues/LIN-1",
    );
  });

  it("says so when nothing matches", async () => {
    renderPalette();
    await openPalette();
    await waitFor(() => expect(searchField()).toBeTruthy());

    fireEvent.change(searchField(), { target: { value: "zzzzz" } });

    await waitFor(() =>
      expect(screen.getByText("No matching commands")).toBeTruthy(),
    );
    expectClasses(screen.getByText("No matching commands"), "px-3", "py-4");
    fireEvent.keyDown(searchField(), { key: "Enter" });
    expect(testState.calls).toEqual([]);
  });
});
