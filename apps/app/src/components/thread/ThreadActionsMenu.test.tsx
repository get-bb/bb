// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { useSyncExternalStore, type ReactElement } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  experimental_THREAD_ACTION_GROUPS,
  type PluginThreadActionEntry,
  type PluginThreadActionRegistration,
  type PluginThreadActionsInlineItem,
  type PluginThreadActionTarget,
} from "@get-bb/plugin-sdk";
import type { ThreadListEntry } from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import {
  makeEnvironment,
  makeThreadListEntry,
} from "@bb/test-helpers/domain-fixtures";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { appToast } from "@/components/ui/app-toast";
import {
  environmentQueryKey,
  threadQueryKey,
} from "@/hooks/queries/query-keys";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { useRootComposeProjectId } from "@/lib/root-compose-selection";
import {
  getRootComposeRoutePath,
  getThreadLocationPath,
} from "@/lib/route-paths";
import type { SplitLayout } from "@/lib/split-layout";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { threadRequestsAtom } from "@/lib/thread-requests";
import { CORE_THREAD_ACTIONS } from "@/lib/thread-actions/core-thread-actions";
import { holdSidebarThreads } from "@/test/fixtures/related-threads";
import {
  ThreadActionCollectors,
  ThreadActionSurfaceVisibility,
  resetThreadActionRegistryForTest,
  useThreadActionEntries,
  useThreadActionRegistrationInfos,
  useThreadHeaderActionEntries,
} from "@/lib/thread-actions/thread-action-registry";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  useAppPanelController,
  type AppFixedTabDestination,
} from "@/lib/app-fixed-tab-navigation";
import { AppNavigationSurfaceProvider } from "@/lib/app-navigation-host";
import {
  ThreadActionsContextMenu,
  ThreadActionsMenu,
} from "./ThreadActionsMenu";

const threadRequests = vi.hoisted(() => ({
  requestArchive: vi.fn(async (_threadIds: readonly string[]) => {}),
  requestDelete: vi.fn(async (_threadIds: readonly string[]) => {}),
  requestArchiveEnvironment: vi.fn(async (_environmentId: string) => {}),
}));
const sdkThreads = vi.hoisted(() => ({
  pin: vi.fn(),
  unpin: vi.fn(),
  markRead: vi.fn(),
  markUnread: vi.fn(),
  unarchive: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
  experimental_regenerateTitle: vi.fn(),
}));
const copyToClipboard = vi.hoisted(() => vi.fn(async () => true));

vi.mock("@/lib/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sdk")>()),
  sdk: { threads: sdkThreads },
}));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard }));

const moveRun = vi.fn();
const moveAction: PluginThreadActionRegistration = {
  id: "move",
  title: "Move to section",
  icon: "SectionMove",
  group: experimental_THREAD_ACTION_GROUPS.organize,
  order: 50,
  item: ({ thread }) =>
    thread.parentThreadId !== null ||
    thread.archivedAt !== null ||
    thread.isHidden
      ? null
      : {
          label: "Move to section",
          icon: "SectionMove",
          choices: {
            items: [
              { id: "sec_planning", label: "Planning", selected: true },
              { id: "sec_building", label: "Building" },
            ],
          },
          run: moveRun,
        },
};
const pluginGroupRun = vi.fn();
const pluginGroupAction: PluginThreadActionRegistration = {
  id: "notify",
  title: "Notifications",
  icon: "Notification",
  group: "5_plugin",
  item: () => ({
    label: "Notifications",
    icon: "Notification",
    run: pluginGroupRun,
  }),
};

const headerAction: PluginThreadActionRegistration = {
  id: "commit",
  title: "Commit",
  icon: "GitBranch",
  group: "0_header",
  placement: "header",
  item: () => ({ label: "Commit", icon: "GitBranch", run: vi.fn() }),
  experimental_bulkItem: () => ({
    label: "Commit all",
    icon: "GitBranch",
    run: vi.fn(),
  }),
};

const baseThread = makeThreadListEntry({
  id: "thr_target",
  projectId: "proj_a",
  sectionId: "sec_planning",
  pinnedAt: null,
  archivedAt: null,
  parentThreadId: null,
  lastReadAt: 10,
  latestAttentionAt: 5,
  environmentId: "env_a",
  environmentPath: "/repo",
  environmentStatus: "ready",
  environmentHostLifecycle: "active",
});

function sidebarQueryClient(threads: readonly ThreadListEntry[]): QueryClient {
  const queryClient = new QueryClient();
  holdSidebarThreads(queryClient, threads);
  return queryClient;
}

function sidebarThreadsWithIds(ids: readonly string[]): QueryClient {
  return sidebarQueryClient(
    ids.map((id) => makeThreadListEntry({ ...baseThread, id })),
  );
}

interface SurfaceOptions {
  thread: ThreadListEntry;
  inline?: readonly PluginThreadActionsInlineItem[];
  requestRename?: (threadId: string) => void;
}

interface Surface {
  name: string;
  compact: boolean;
  render(options: SurfaceOptions): ReactElement;
  open(): Promise<void>;
}

const SURFACES: readonly Surface[] = [
  {
    name: "desktop dropdown",
    compact: false,
    render: ({ thread, inline, requestRename }) => (
      <ThreadActionsMenu
        thread={thread}
        trigger={(props) => (
          <button {...props} type="button">
            Thread actions
          </button>
        )}
        inline={inline}
        requestRename={requestRename}
      />
    ),
    open: async () => {
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Thread actions" }),
        { button: 0 },
      );
    },
  },
  {
    name: "desktop context menu",
    compact: false,
    render: ({ thread, inline, requestRename }) => (
      <ThreadActionsContextMenu
        thread={thread}
        inline={inline}
        requestRename={requestRename}
      >
        <div>Row</div>
      </ThreadActionsContextMenu>
    ),
    open: async () => {
      fireEvent.contextMenu(screen.getByText("Row"));
    },
  },
  {
    name: "compact drawer",
    compact: true,
    render: ({ thread, inline, requestRename }) => (
      <ThreadActionsMenu
        thread={thread}
        trigger={(props) => (
          <button {...props} type="button">
            Thread actions
          </button>
        )}
        inline={inline}
        requestRename={requestRename}
      />
    ),
    open: async () => {
      fireEvent.click(screen.getByRole("button", { name: "Thread actions" }));
    },
  },
  {
    name: "compact long press",
    compact: true,
    render: ({ thread, inline, requestRename }) => (
      <ThreadActionsContextMenu
        thread={thread}
        inline={inline}
        requestRename={requestRename}
      >
        <div>Row</div>
      </ThreadActionsContextMenu>
    ),
    open: async () => {
      fireEvent.contextMenu(screen.getByText("Row"));
    },
  },
];

const defaultRequestRename = vi.fn();

function twoPaneLayout(focusedPaneId: string): SplitLayout {
  return {
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        {
          type: "pane",
          paneId: "pane_other",
          content: {
            kind: "thread",
            projectId: "proj_a",
            threadId: "thr_other",
          },
        },
        {
          type: "pane",
          paneId: "pane_target",
          content: {
            kind: "thread",
            projectId: baseThread.projectId,
            threadId: baseThread.id,
          },
        },
      ],
    },
    focusedPaneId,
  };
}

interface HostState {
  route?: string;
  layout?: SplitLayout | null;
  cached?: boolean;
  threadActions?: readonly PluginThreadActionRegistration[];
}

function renderSurface(
  surface: Surface,
  options: SurfaceOptions,
  {
    route = "/",
    layout = null,
    cached = true,
    threadActions = [],
  }: HostState = {},
) {
  const queryClient = sidebarQueryClient([options.thread]);
  const store = createStore();
  store.set(threadRequestsAtom, threadRequests);
  if (layout !== null) store.set(splitLayoutAtom, layout);
  if (cached) {
    queryClient.setQueryData(threadQueryKey(options.thread.id), options.thread);
  }
  setPluginSlotRegistrations(
    "fixture",
    makePluginRegistrationSet({
      threadActions: [
        moveAction,
        pluginGroupAction,
        headerAction,
        ...threadActions,
      ],
    }),
  );
  return render(
    <QueryClientProvider client={queryClient}>
      <Provider store={store}>
        <MemoryRouter initialEntries={[route]}>
          <CompactViewportOverrideProvider isCompactViewport={surface.compact}>
            <ThreadActionCollectors
              coreRegistrations={CORE_THREAD_ACTIONS}
              requestRename={defaultRequestRename}
            />
            {surface.render(options)}
          </CompactViewportOverrideProvider>
        </MemoryRouter>
      </Provider>
    </QueryClientProvider>,
  );
}

async function openMenu(): Promise<HTMLElement> {
  return waitFor(() => {
    const menu = screen.queryByRole("menu") ?? screen.queryByRole("dialog");
    if (menu?.querySelector('[role="menuitem"]') == null) {
      throw new Error("no open menu");
    }
    return menu;
  });
}

async function menuRows(): Promise<string[]> {
  const menu = await openMenu();
  return Array.from(
    menu.querySelectorAll('[role="menuitem"], [role="separator"], hr'),
  )
    .filter(
      (element) =>
        element.parentElement?.closest('[role="menu"], [role="dialog"]') ===
        menu,
    )
    .map((element) =>
      element.getAttribute("role") === "separator" || element.tagName === "HR"
        ? "---"
        : (element.textContent?.trim() ?? ""),
    );
}

async function choose(surface: Surface, actionLabel: string, choice: string) {
  const trigger = await screen.findByRole("menuitem", { name: actionLabel });
  if (surface.compact) fireEvent.click(trigger);
  else fireEvent.keyDown(trigger, { key: "ArrowRight" });
  fireEvent.click(await screen.findByRole("menuitem", { name: choice }));
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetPluginSlotStoreForTest();
  resetThreadActionRegistryForTest();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const CUSTOMIZE: PluginThreadActionsInlineItem = {
  key: "surface/customize",
  group: experimental_THREAD_ACTION_GROUPS.settings,
  action: {
    label: "Customize actions",
    icon: "FilterHorizontal",
    run: vi.fn(),
  },
};

describe.each(SURFACES)("thread actions on the $name", (surface) => {
  if (!surface.compact) {
    it("keeps outside controls reachable and dismisses when they receive focus", async () => {
      renderSurface(surface, { thread: baseThread });
      render(<button type="button">Outside control</button>);
      await surface.open();
      await openMenu();

      expect(getComputedStyle(document.body).pointerEvents).not.toBe("none");
      const outside = screen.getByRole("button", { name: "Outside control" });
      outside.focus();
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(document.activeElement).toBe(outside);
    });
  }

  it.each([
    {
      state: "a top-level thread",
      thread: baseThread,
      route: "/",
      layout: null,
      desktop: [
        "Open in split",
        "Copy link",
        "New thread in environment",
        "---",
        "Pin",
        "Mark unread",
        "---",
        "Rename",
        "Regenerate title",
        "Move to section",
        "---",
        "Customize actions",
        "---",
        "Archive",
        "Delete",
        "---",
        "Notifications",
      ],
      compact: [
        "Copy link",
        "New thread in environment",
        "---",
        "Pin",
        "Mark unread",
        "---",
        "Rename",
        "Regenerate title",
        "Move to section",
        "---",
        "Customize actions",
        "---",
        "Archive",
        "Delete",
        "---",
        "Notifications",
      ],
    },
    {
      state: "an archived, pinned, unread child thread",
      thread: makeThreadListEntry({
        ...baseThread,
        archivedAt: 20,
        pinnedAt: 3,
        parentThreadId: "thr_parent",
        lastReadAt: 1,
        latestAttentionAt: 5,
        environmentPath: null,
      }),
      route: "/",
      layout: null,
      desktop: [
        "Open in split",
        "Copy link",
        "---",
        "Unpin",
        "Mark read",
        "Notify parent, Auto",
        "---",
        "Rename",
        "Regenerate title",
        "---",
        "Customize actions",
        "---",
        "Unarchive",
        "Delete",
        "---",
        "Notifications",
      ],
      compact: [
        "Copy link",
        "---",
        "Unpin",
        "Mark read",
        "Notify parent, Auto",
        "---",
        "Rename",
        "Regenerate title",
        "---",
        "Customize actions",
        "---",
        "Unarchive",
        "Delete",
        "---",
        "Notifications",
      ],
    },
    {
      state: "a hidden side chat",
      thread: makeThreadListEntry({ ...baseThread, visibility: "hidden" }),
      route: "/",
      layout: null,
      desktop: [
        "Open in split",
        "Copy link",
        "New thread in environment",
        "---",
        "Mark unread",
        "---",
        "Rename",
        "Regenerate title",
        "---",
        "Customize actions",
        "---",
        "Archive",
        "Delete",
        "---",
        "Notifications",
      ],
      compact: [
        "Copy link",
        "New thread in environment",
        "---",
        "Mark unread",
        "---",
        "Rename",
        "Regenerate title",
        "---",
        "Customize actions",
        "---",
        "Archive",
        "Delete",
        "---",
        "Notifications",
      ],
    },
    {
      state: "the thread already in view",
      thread: baseThread,
      route: getThreadLocationPath({
        projectId: baseThread.projectId,
        threadId: baseThread.id,
      }),
      layout: null,
      desktop: [
        "Copy link",
        "New thread in environment",
        "---",
        "Pin",
        "Mark unread",
        "---",
        "Rename",
        "Regenerate title",
        "Move to section",
        "---",
        "Customize actions",
        "---",
        "Archive",
        "Delete",
        "---",
        "Notifications",
      ],
      compact: [
        "Copy link",
        "New thread in environment",
        "---",
        "Pin",
        "Mark unread",
        "---",
        "Rename",
        "Regenerate title",
        "Move to section",
        "---",
        "Customize actions",
        "---",
        "Archive",
        "Delete",
        "---",
        "Notifications",
      ],
    },
    {
      state: "a thread open in another split pane",
      thread: baseThread,
      route: getThreadLocationPath({
        projectId: "proj_a",
        threadId: "thr_other",
      }),
      layout: twoPaneLayout("pane_other"),
      desktop: [
        "Focus split",
        "Copy link",
        "New thread in environment",
        "---",
        "Pin",
        "Mark unread",
        "---",
        "Rename",
        "Regenerate title",
        "Move to section",
        "---",
        "Customize actions",
        "---",
        "Archive",
        "Delete",
        "---",
        "Notifications",
      ],
      compact: [
        "Copy link",
        "New thread in environment",
        "---",
        "Pin",
        "Mark unread",
        "---",
        "Rename",
        "Regenerate title",
        "Move to section",
        "---",
        "Customize actions",
        "---",
        "Archive",
        "Delete",
        "---",
        "Notifications",
      ],
    },
    {
      state: "the thread in the focused split pane",
      thread: baseThread,
      route: getThreadLocationPath({
        projectId: baseThread.projectId,
        threadId: baseThread.id,
      }),
      layout: twoPaneLayout("pane_target"),
      desktop: [
        "Copy link",
        "New thread in environment",
        "---",
        "Pin",
        "Mark unread",
        "---",
        "Rename",
        "Regenerate title",
        "Move to section",
        "---",
        "Customize actions",
        "---",
        "Archive",
        "Delete",
        "---",
        "Notifications",
      ],
      compact: [
        "Copy link",
        "New thread in environment",
        "---",
        "Pin",
        "Mark unread",
        "---",
        "Rename",
        "Regenerate title",
        "Move to section",
        "---",
        "Customize actions",
        "---",
        "Archive",
        "Delete",
        "---",
        "Notifications",
      ],
    },
  ])(
    "lists the items for $state",
    async ({ thread, route, layout, desktop, compact }) => {
      renderSurface(
        surface,
        { thread, inline: [CUSTOMIZE] },
        { route, layout },
      );
      await surface.open();
      expect(await menuRows()).toEqual(surface.compact ? compact : desktop);
    },
  );

  it("offers the configured environment action and opens a preselected composer", async () => {
    const key = "bb--core/newThreadInEnvironment";
    const name = "New thread in environment";
    function QuickActionProbe() {
      const actions = useThreadActionEntries(baseThread, { keys: [key] });
      const [projectId] = useRootComposeProjectId();
      const { pathname, state } = useLocation();
      return (
        <>
          {actions.map((entry) => (
            <button
              key={entry.key}
              onClick={() => void entry.action.run()}
              type="button"
            >
              {entry.action.label}
            </button>
          ))}
          <output data-testid="compose-destination">
            {JSON.stringify({ projectId, pathname, state })}
          </output>
        </>
      );
    }

    renderSurface(
      {
        ...surface,
        render: (options) => (
          <>
            <QuickActionProbe />
            {surface.render(options)}
          </>
        ),
      },
      { thread: baseThread },
      {
        route: getThreadLocationPath({
          projectId: baseThread.projectId,
          threadId: baseThread.id,
        }),
      },
    );

    const quickAction = screen.queryByRole("button", { name });
    expect.soft(quickAction, "configured quick action").not.toBeNull();
    if (quickAction !== null) {
      fireEvent.click(quickAction);
      await waitFor(() =>
        expect(
          JSON.parse(
            screen.getByTestId("compose-destination").textContent ?? "",
          ),
        ).toEqual({
          projectId: baseThread.projectId,
          pathname: getRootComposeRoutePath(),
          state: {
            reuseEnvironmentId: baseThread.environmentId,
            placement: { sectionId: baseThread.sectionId, pinned: false },
            focusPrompt: true,
          },
        }),
      );
    }

    await surface.open();
    expect(await menuRows(), "row actions menu").toContain(name);
  });

  it.each([
    {
      environmentStatus: "ready",
      environmentHostLifecycle: "active",
      offered: true,
    },
    {
      environmentStatus: "provisioning",
      environmentHostLifecycle: "active",
      offered: true,
    },
    {
      environmentStatus: "error",
      environmentHostLifecycle: "active",
      offered: false,
    },
    {
      environmentStatus: "ready",
      environmentHostLifecycle: "removing",
      offered: false,
    },
    {
      environmentStatus: "ready",
      environmentHostLifecycle: "removed",
      offered: false,
    },
  ] as const)(
    "offers New thread in environment for a $environmentStatus environment on a $environmentHostLifecycle machine: $offered",
    async ({ environmentStatus, environmentHostLifecycle, offered }) => {
      renderSurface(surface, {
        thread: makeThreadListEntry({
          ...baseThread,
          environmentStatus,
          environmentHostLifecycle,
        }),
      });
      await surface.open();
      expect((await menuRows()).includes("New thread in environment")).toBe(
        offered,
      );
    },
  );

  it("keeps a submenu row's detail out of sight but in its accessible name", async () => {
    renderSurface(
      surface,
      { thread: baseThread },
      {
        threadActions: [
          {
            id: "level",
            title: "Level",
            icon: "Notification",
            group: experimental_THREAD_ACTION_GROUPS.state,
            item: () => ({
              label: "Level",
              detail: "Muted",
              icon: "Notification",
              choices: {
                items: [{ id: "muted", label: "Muted", selected: true }],
              },
              run: vi.fn(),
            }),
          },
        ],
      },
    );
    await surface.open();
    const row = await screen.findByRole("menuitem", { name: "Level, Muted" });
    expect(within(row).getByText(", Muted").className).toContain("sr-only");
  });

  it("runs each action's effect", async () => {
    sdkThreads.pin.mockResolvedValue({ ...baseThread, pinnedAt: 9 });
    sdkThreads.experimental_regenerateTitle.mockResolvedValue({
      ...baseThread,
      title: "Regenerated",
    });
    sdkThreads.markUnread.mockResolvedValue({
      ...baseThread,
      lastReadAt: null,
    });
    const requestRename = vi.fn();
    renderSurface(surface, { thread: baseThread, requestRename });

    await surface.open();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
    await waitFor(() =>
      expect(sdkThreads.pin).toHaveBeenCalledWith({ threadId: baseThread.id }),
    );

    await surface.open();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mark unread" }),
    );
    await waitFor(() =>
      expect(sdkThreads.markUnread).toHaveBeenCalledWith({
        threadId: baseThread.id,
      }),
    );

    await surface.open();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    expect(requestRename).toHaveBeenCalledWith(baseThread.id);
    expect(defaultRequestRename).not.toHaveBeenCalled();

    await surface.open();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Regenerate title" }),
    );
    await waitFor(() =>
      expect(sdkThreads.experimental_regenerateTitle).toHaveBeenCalledWith({
        threadId: baseThread.id,
      }),
    );

    await surface.open();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    await waitFor(() =>
      expect(threadRequests.requestArchive).toHaveBeenCalledWith([
        baseThread.id,
      ]),
    );

    await surface.open();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await waitFor(() =>
      expect(threadRequests.requestDelete).toHaveBeenCalledWith([
        baseThread.id,
      ]),
    );

    await surface.open();
    await choose(surface, "Move to section", "Building");
    expect(moveRun).toHaveBeenCalledWith(
      expect.objectContaining({ value: "sec_building" }),
    );

    const copiedToast = vi.spyOn(appToast, "success");
    await surface.open();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy link" }));
    expect(copyToClipboard).toHaveBeenCalledWith({
      text: `${window.location.origin}/projects/proj_a/threads/thr_target`,
    });
    await waitFor(() =>
      expect(copiedToast).toHaveBeenCalledWith("Thread link copied", {}),
    );
  });

  it("falls back to bb's rename dialog when the surface has no editor", async () => {
    renderSurface(surface, { thread: baseThread });
    await surface.open();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    expect(defaultRequestRename).toHaveBeenCalledWith(baseThread.id);
  });

  it("drops a registration whose item throws and keeps the rest", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    setPluginSlotRegistrations(
      "broken",
      makePluginRegistrationSet({
        threadActions: [
          {
            id: "boom",
            title: "Boom",
            icon: "Zap",
            group: "2_organize",
            item: () => {
              throw new Error("boom");
            },
          },
        ],
      }),
    );
    renderSurface(surface, { thread: baseThread });
    await surface.open();
    const menu = await openMenu();
    expect(within(menu).getByRole("menuitem", { name: "Pin" })).not.toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Boom" })).toBeNull();
    expect(error).toHaveBeenCalled();
  });
});

describe("thread action run containment", () => {
  it("contains a rejected run so the menu keeps working", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    pluginGroupRun.mockRejectedValueOnce(new Error("nope"));
    const [surface] = SURFACES;
    if (surface === undefined) throw new Error("no surface");
    renderSurface(surface, { thread: baseThread });
    await surface.open();
    await act(async () => {
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Notifications" }),
      );
    });
    await waitFor(() => expect(error).toHaveBeenCalled());
    await surface.open();
    expect(await screen.findByRole("menuitem", { name: "Pin" })).not.toBeNull();
  });
});

describe("thread actions menu trigger", () => {
  it("reports a trigger that replaces the host's classes", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const [surface] = SURFACES;
    if (surface === undefined) throw new Error("no surface");
    renderSurface(
      {
        ...surface,
        render: ({ thread }) => (
          <ThreadActionsMenu
            thread={thread}
            trigger={(props) => (
              <button {...props} type="button" className="mine">
                Thread actions
              </button>
            )}
          />
        ),
      },
      { thread: baseThread },
    );
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("dropped the host's classes (select-none)"),
    );
  });

  it("keeps the host's classes on a trigger that merges them", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const [surface] = SURFACES;
    if (surface === undefined) throw new Error("no surface");
    renderSurface(surface, { thread: baseThread });
    expect(
      screen
        .getByRole("button", { name: "Thread actions" })
        .classList.contains("select-none"),
    ).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it("reports a trigger that drops the props and ref it receives", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const [surface] = SURFACES;
    if (surface === undefined) throw new Error("no surface");
    renderSurface(
      {
        ...surface,
        render: ({ thread }) => (
          <ThreadActionsMenu
            thread={thread}
            trigger={() => <button type="button">Thread actions</button>}
          />
        ),
      },
      { thread: baseThread },
    );
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Thread actions" }),
      { button: 0 },
    );
    expect(screen.queryByRole("menu")).toBeNull();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("did not attach the ref"),
    );
  });
});

describe("thread action registrations", () => {
  function RegistrationList() {
    return (
      <ol>
        {useThreadActionRegistrationInfos().map((info) => (
          <li key={info.key}>{info.key}</li>
        ))}
      </ol>
    );
  }

  it("lists every registration in menu order, independent of any thread", () => {
    const [surface] = SURFACES;
    if (surface === undefined) throw new Error("no surface");
    renderSurface(
      { ...surface, render: () => <RegistrationList /> },
      { thread: baseThread },
    );
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual([
      "bb--core/split",
      "bb--core/copyLink",
      "bb--core/newThreadInEnvironment",
      "bb--core/pin",
      "bb--core/read",
      "bb--core/parentNotifications",
      "bb--core/rename",
      "bb--core/regenerateTitle",
      "fixture/move",
      "bb--core/archive",
      "bb--core/delete",
      "fixture/notify",
    ]);
  });
});

describe("thread actions outside bb's own surfaces", () => {
  const [surface] = SURFACES;
  if (surface === undefined) throw new Error("no surface");

  it("opens a plugin's thread panel in the focused thread view, through panel and the retired experimental_panel and openThreadPanel", async () => {
    const open = vi.fn(() => true);
    const close = vi.fn();
    const opened = vi.fn();
    const destinations: AppFixedTabDestination[] = [
      {
        tab: { ownerId: "plugin-thread:fixture", tabId: "details" },
        availability: "action",
        open,
        panelTabId: () => "details-tab",
      },
    ];
    function FocusedThreadView() {
      const panel = useAppPanelController({
        activeTabId: null,
        close,
        destinations,
      });
      return (
        <AppNavigationSurfaceProvider capabilities={{ panel }} isFocused>
          {null}
        </AppNavigationSurfaceProvider>
      );
    }
    type RetiredNavigate = {
      openThreadPanel(options: { actionId: string }): boolean;
    };
    type RetiredContext = { experimental_panel: unknown };
    render(<FocusedThreadView />);
    renderSurface(
      surface,
      { thread: baseThread },
      {
        threadActions: [
          {
            id: "details",
            title: "Open details",
            icon: "Info",
            group: "5_plugin",
            item: (input) => ({
              label: "Open details",
              icon: "Info",
              run: () => {
                const { navigate, panel } = input;
                opened(
                  (input as unknown as RetiredContext).experimental_panel ===
                    panel,
                  panel.openTab({
                    tab: {
                      id: "details",
                      context: { kind: "thread" },
                      availability: "action",
                    },
                    params: { from: "panel" },
                  }),
                  (navigate as unknown as RetiredNavigate).openThreadPanel({
                    actionId: "details",
                  }),
                  panel.close(),
                );
              },
            }),
          },
        ],
      },
    );

    await surface.open();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Open details" }),
    );
    await waitFor(() =>
      expect(opened).toHaveBeenCalledWith(true, true, true, true),
    );
    expect(open).toHaveBeenNthCalledWith(1, undefined, {
      params: { from: "panel" },
    });
    expect(open).toHaveBeenNthCalledWith(2, undefined, {});
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("thread action target", () => {
  const expected: PluginThreadActionTarget = {
    id: baseThread.id,
    projectId: baseThread.projectId,
    parentThreadId: null,
    parentNotifications: baseThread.parentNotifications,
    archivedAt: null,
    pinnedAt: null,
    sectionId: "sec_planning",
    isUnread: false,
    isHidden: false,
    status: baseThread.status,
    environment: {
      id: "env_a",
      path: "/repo",
      status: "ready",
      hostLifecycle: "active",
    },
  };
  const seen: { from: string; thread: PluginThreadActionTarget }[] = [];
  const recorder = (
    placement: "menu" | "header",
  ): PluginThreadActionRegistration => ({
    id: `recorder-${placement}`,
    title: "Recorder",
    icon: "Notification",
    group: "5_plugin",
    placement,
    useData: ({ experimental_threads }) => {
      for (const thread of experimental_threads) {
        seen.push({ from: `${placement} useData`, thread });
      }
      return undefined;
    },
    item: ({ thread }) => {
      seen.push({ from: `${placement} item`, thread });
      return null;
    },
    experimental_bulkItem: ({ threads }) => {
      for (const thread of threads) seen.push({ from: "bulk", thread });
      return null;
    },
  });

  afterEach(() => {
    seen.length = 0;
  });

  it.each(SURFACES)(
    "is resolved from the thread's id on the $name",
    async (surface) => {
      renderSurface(
        surface,
        { thread: makeThreadListEntry({ ...baseThread, title: "Ignored" }) },
        { threadActions: [recorder("menu")] },
      );
      await surface.open();
      await waitFor(() =>
        expect(seen.map(({ from }) => from)).toEqual(
          expect.arrayContaining(["menu item", "menu useData"]),
        ),
      );
      for (const { thread } of seen) expect(thread).toEqual(expected);
    },
  );

  it("is the same for the open thread's header and a selection", async () => {
    const other = makeThreadListEntry({ ...baseThread, id: "thr_other" });
    setPluginSlotRegistrations(
      "fixture",
      makePluginRegistrationSet({
        threadActions: [recorder("menu"), recorder("header")],
      }),
    );
    function Header() {
      useThreadHeaderActionEntries({ id: baseThread.id });
      return null;
    }
    render(
      <QueryClientProvider client={sidebarQueryClient([baseThread, other])}>
        <MemoryRouter>
          <ThreadActionCollectors
            coreRegistrations={[]}
            requestRename={defaultRequestRename}
          />
          <Header />
          <ThreadActionsContextMenu
            thread={{ id: baseThread.id }}
            experimental_bulkThreads={[{ id: baseThread.id }, { id: other.id }]}
          >
            <div>Selection</div>
          </ThreadActionsContextMenu>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.contextMenu(screen.getByText("Selection"));
    await waitFor(() =>
      expect(seen.map(({ from }) => from)).toEqual(
        expect.arrayContaining([
          "header item",
          "header useData",
          "menu useData",
          "bulk",
        ]),
      ),
    );
    const forThread = seen.filter(({ thread }) => thread.id === baseThread.id);
    for (const { thread } of forThread) expect(thread).toEqual(expected);
    expect(
      seen.find(({ from, thread }) => from === "bulk" && thread.id === other.id)
        ?.thread,
    ).toEqual({ ...expected, id: other.id });
  });
});

describe("thread action target outside the sidebar", () => {
  it("is read through the thread and environment queries", async () => {
    const seen: PluginThreadActionTarget[] = [];
    setPluginSlotRegistrations(
      "fixture",
      makePluginRegistrationSet({
        threadActions: [
          {
            id: "recorder",
            title: "Recorder",
            icon: "Notification",
            group: "5_plugin",
            item: ({ thread }) => {
              seen.push(thread);
              return null;
            },
          },
        ],
      }),
    );
    const unheld = makeThreadListEntry({
      ...baseThread,
      id: "thr_unheld",
      archivedAt: 30,
      environmentId: "env_b",
    });
    sdkThreads.get.mockResolvedValue(unheld);
    const queryClient = new QueryClient();
    queryClient.setQueryData(threadQueryKey(unheld.id), unheld);
    queryClient.setQueryData(
      environmentQueryKey("env_b"),
      makeEnvironment({ id: "env_b", path: "/b" }),
    );
    function Row() {
      useThreadActionEntries({ id: unheld.id });
      return null;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ThreadActionCollectors
            coreRegistrations={[]}
            requestRename={defaultRequestRename}
          />
          <Row />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(seen.at(-1)).toMatchObject({
        id: unheld.id,
        archivedAt: 30,
        environment: { id: "env_b", path: "/b" },
      }),
    );
  });
});

describe("thread action data input", () => {
  function Row({ id }: { id: string }) {
    useThreadActionEntries({ ...baseThread, id }, {});
    return null;
  }

  function renderRecorder() {
    const seen: (readonly string[])[] = [];
    const recorder: PluginThreadActionRegistration<null> = {
      id: "recorder",
      title: "Recorder",
      icon: "Notification",
      group: "5_plugin",
      useData: ({ threadIds }) => {
        if (seen.at(-1) !== threadIds) seen.push(threadIds);
        return null;
      },
      item: () => null,
    };
    setPluginSlotRegistrations(
      "fixture",
      makePluginRegistrationSet({ threadActions: [recorder] }),
    );
    const queryClient = sidebarThreadsWithIds([
      "thr_a",
      "thr_b",
      "thr_c",
      ...Array.from({ length: 250 }, (_, index) => `thr_${index}`),
    ]);
    function Surface({
      ids,
      visible = true,
    }: {
      ids: readonly string[];
      visible?: boolean;
    }) {
      return (
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <ThreadActionCollectors
              coreRegistrations={[]}
              requestRename={defaultRequestRename}
            />
            <ThreadActionSurfaceVisibility visible={visible}>
              {ids.map((id, index) => (
                <Row key={`${id}-${index}`} id={id} />
              ))}
            </ThreadActionSurfaceVisibility>
          </MemoryRouter>
        </QueryClientProvider>
      );
    }
    return { seen, Surface };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const settle = () => advance(150);

  it("passes the union of subscribed thread ids and drops released ones", async () => {
    const { seen, Surface } = renderRecorder();
    const view = render(<Surface ids={["thr_b", "thr_a", "thr_c", "thr_a"]} />);
    await settle();
    expect(seen.at(-1)).toEqual(["thr_a", "thr_b", "thr_c"]);
    view.rerender(<Surface ids={["thr_b", "thr_a"]} />);
    await settle();
    expect(seen.at(-1)).toEqual(["thr_a", "thr_b"]);
    view.rerender(<Surface ids={["thr_a", "thr_b"]} />);
    await settle();
    expect(seen).toEqual([[], ["thr_a", "thr_b", "thr_c"], ["thr_a", "thr_b"]]);
  });

  it("coalesces rows that mount a moment apart into one change", async () => {
    const { seen, Surface } = renderRecorder();
    const view = render(<Surface ids={["thr_a", "thr_b"]} />);
    await advance(20);
    view.rerender(<Surface ids={["thr_a", "thr_b", "thr_c"]} />);
    await settle();
    expect(seen).toEqual([[], ["thr_a", "thr_b", "thr_c"]]);
  });

  it("passes a header action only the threads whose header is shown", async () => {
    const seen: (readonly string[])[] = [];
    const headerRecorder: PluginThreadActionRegistration<null> = {
      id: "header-recorder",
      title: "Header recorder",
      icon: "GitBranch",
      group: "git",
      placement: "header",
      useData: ({ threadIds }) => {
        if (seen.at(-1) !== threadIds) seen.push(threadIds);
        return null;
      },
      item: () => null,
    };
    setPluginSlotRegistrations(
      "fixture",
      makePluginRegistrationSet({ threadActions: [headerRecorder] }),
    );
    function Header({ id }: { id: string }) {
      useThreadHeaderActionEntries({ ...baseThread, id });
      return null;
    }
    render(
      <QueryClientProvider
        client={sidebarThreadsWithIds(["thr_row_a", "thr_row_b", "thr_open"])}
      >
        <MemoryRouter>
          <ThreadActionCollectors
            coreRegistrations={[]}
            requestRename={defaultRequestRename}
          />
          <Row id="thr_row_a" />
          <Row id="thr_row_b" />
          <Header id="thr_open" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await settle();
    expect(seen).toEqual([[], ["thr_open"]]);
  });

  it("counts no ids from a hidden surface until it is shown", async () => {
    const { seen, Surface } = renderRecorder();
    const ids = Array.from({ length: 250 }, (_, index) => `thr_${index}`);
    const view = render(<Surface ids={ids} visible={false} />);
    await settle();
    expect(seen).toEqual([[]]);
    view.rerender(<Surface ids={ids.slice(0, 2)} visible />);
    await settle();
    expect(seen.at(-1)).toEqual(["thr_0", "thr_1"]);
  });
});

describe.each([
  { name: "desktop context menu", compact: false },
  { name: "compact long press", compact: true },
])("thread selection actions on the $name", ({ compact }) => {
  const readThread = makeThreadListEntry({
    ...baseThread,
    id: "thr_read",
    pinnedAt: null,
  });
  const unreadThread = makeThreadListEntry({
    ...baseThread,
    id: "thr_unread",
    pinnedAt: 4,
    lastReadAt: 1,
    latestAttentionAt: 9,
  });
  const seenThreadIds: (readonly string[])[] = [];
  const levelRun = vi.fn();
  const levelAction: PluginThreadActionRegistration<null> = {
    id: "level",
    title: "Level",
    icon: "Notification",
    group: experimental_THREAD_ACTION_GROUPS.state,
    order: 50,
    useData: ({ threadIds }) => {
      if (seenThreadIds.at(-1) !== threadIds) seenThreadIds.push(threadIds);
      return null;
    },
    item: () => null,
    experimental_bulkItem: ({ threads }) => ({
      label: `Level for ${threads.length}`,
      icon: "Notification",
      choices: { items: [{ id: "loud", label: "Loud" }] },
      run: levelRun,
    }),
  };
  const onEscapeKeyDown = vi.fn();
  const clearRun = vi.fn();
  const CLEAR: PluginThreadActionsInlineItem = {
    key: "surface/clear",
    group: "5_selection",
    action: { label: "Clear selection", icon: "X", run: clearRun },
  };

  function renderSelection(threads: readonly ThreadListEntry[]) {
    const queryClient = sidebarQueryClient(threads);
    const store = createStore();
    store.set(threadRequestsAtom, threadRequests);
    for (const thread of threads) {
      queryClient.setQueryData(threadQueryKey(thread.id), thread);
    }
    setPluginSlotRegistrations(
      "fixture",
      makePluginRegistrationSet({
        threadActions: [
          moveAction,
          pluginGroupAction,
          headerAction,
          levelAction,
        ],
      }),
    );
    return render(
      <QueryClientProvider client={queryClient}>
        <Provider store={store}>
          <MemoryRouter>
            <CompactViewportOverrideProvider isCompactViewport={compact}>
              <ThreadActionCollectors
                coreRegistrations={CORE_THREAD_ACTIONS}
                requestRename={defaultRequestRename}
              />
              <ThreadActionsContextMenu
                thread={threads[0] ?? baseThread}
                experimental_bulkThreads={threads}
                inline={[CLEAR]}
                onEscapeKeyDown={onEscapeKeyDown}
              >
                <div>Selection</div>
              </ThreadActionsContextMenu>
            </CompactViewportOverrideProvider>
          </MemoryRouter>
        </Provider>
      </QueryClientProvider>,
    );
  }

  afterEach(() => {
    seenThreadIds.length = 0;
  });

  it("lists only bulk items under the selection count, then inline items", async () => {
    renderSelection([readThread, unreadThread]);
    fireEvent.contextMenu(screen.getByText("Selection"));
    const menu = await openMenu();
    expect(within(menu).getByText("2 threads selected")).toBeTruthy();
    expect(await menuRows()).toEqual([
      "---",
      "Pin",
      "Mark read",
      "Level for 2",
      "---",
      "Archive 2 threads",
      "Delete 2 threads",
      "---",
      "Clear selection",
    ]);
  });

  it("loads data for every selected thread while the menu is open", async () => {
    renderSelection([readThread, unreadThread]);
    fireEvent.contextMenu(screen.getByText("Selection"));
    await openMenu();
    await waitFor(() =>
      expect(seenThreadIds.at(-1)).toEqual(["thr_read", "thr_unread"]),
    );
  });

  it("runs each selection action against every selected thread", async () => {
    sdkThreads.pin.mockResolvedValue({ ...readThread, pinnedAt: 9 });
    renderSelection([readThread, unreadThread]);
    const open = () => fireEvent.contextMenu(screen.getByText("Selection"));

    open();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Mark read" }));
    await waitFor(() =>
      expect(sdkThreads.markRead.mock.calls).toEqual([
        [{ threadId: "thr_read" }],
        [{ threadId: "thr_unread" }],
      ]),
    );

    open();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
    await waitFor(() =>
      expect(sdkThreads.pin.mock.calls).toEqual([[{ threadId: "thr_read" }]]),
    );

    open();
    const level = await screen.findByRole("menuitem", { name: "Level for 2" });
    if (compact) fireEvent.click(level);
    else fireEvent.keyDown(level, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Loud" }));
    expect(levelRun).toHaveBeenCalledWith(
      expect.objectContaining({ value: "loud" }),
    );

    open();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Archive 2 threads" }),
    );
    await waitFor(() =>
      expect(threadRequests.requestArchive).toHaveBeenCalledWith([
        "thr_read",
        "thr_unread",
      ]),
    );

    open();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Delete 2 threads" }),
    );
    await waitFor(() =>
      expect(threadRequests.requestDelete).toHaveBeenCalledWith([
        "thr_read",
        "thr_unread",
      ]),
    );

    open();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Clear selection" }),
    );
    expect(clearRun).toHaveBeenCalled();
  });

  it("sets Notify parent on the selected child threads only", async () => {
    sdkThreads.update.mockResolvedValue(readThread);
    renderSelection([
      { ...readThread, parentThreadId: "thr_parent" },
      {
        ...unreadThread,
        parentThreadId: "thr_parent",
        parentNotifications: "off",
      },
      { ...baseThread, id: "thr_root" },
    ]);
    fireEvent.contextMenu(screen.getByText("Selection"));
    const trigger = await screen.findByRole("menuitem", {
      name: "Notify parent, Mixed",
    });
    if (compact) fireEvent.click(trigger);
    else fireEvent.keyDown(trigger, { key: "ArrowRight" });
    expect(
      await screen.findByText("Applies to 2 threads with a parent"),
    ).toBeTruthy();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Off" }));
    await waitFor(() =>
      expect(sdkThreads.update.mock.calls).toEqual([
        [{ threadId: "thr_read", parentNotifications: "off" }],
      ]),
    );
  });

  it("offers Unarchive when every selected thread is archived", async () => {
    renderSelection([
      { ...readThread, archivedAt: 3 },
      { ...unreadThread, archivedAt: 3 },
    ]);
    fireEvent.contextMenu(screen.getByText("Selection"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Unarchive 2 threads" }),
    );
    await waitFor(() =>
      expect(sdkThreads.unarchive.mock.calls).toEqual([
        [{ threadId: "thr_read" }],
        [{ threadId: "thr_unread" }],
      ]),
    );
  });

  it("shows the thread's own menu for a selection of one", async () => {
    renderSelection([readThread]);
    fireEvent.contextMenu(screen.getByText("Selection"));
    await openMenu();
    expect(screen.queryByText(/selected$/)).toBeNull();
    expect(
      await screen.findByRole("menuitem", { name: "Rename" }),
    ).toBeTruthy();
  });

  it.skipIf(compact)(
    "reports Escape so the surface can clear its selection",
    async () => {
      renderSelection([readThread, unreadThread]);
      fireEvent.contextMenu(screen.getByText("Selection"));
      const menu = await openMenu();
      fireEvent.keyDown(menu, { key: "Escape" });
      expect(onEscapeKeyDown).toHaveBeenCalled();
    },
  );
});

describe("header thread actions", () => {
  function HeaderLabels() {
    return (
      <ol>
        {useThreadHeaderActionEntries(baseThread).map((entry) => (
          <li key={entry.key}>{entry.action.label}</li>
        ))}
      </ol>
    );
  }

  it("evaluates only header registrations and leaves out ones with choices", async () => {
    const [surface] = SURFACES;
    if (surface === undefined) throw new Error("no surface");
    renderSurface(
      { ...surface, render: () => <HeaderLabels /> },
      { thread: baseThread },
      {
        threadActions: [
          {
            ...headerAction,
            id: "pick-branch",
            item: () => ({
              label: "Pick branch",
              icon: "GitBranch",
              choices: { items: [{ id: "main", label: "main" }] },
              run: vi.fn(),
            }),
          },
        ],
      },
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole("listitem").map((item) => item.textContent),
      ).toEqual(["Commit"]),
    );
  });
});

describe("thread action rows", () => {
  function createValueStore<T>(initial: T) {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
      set(next: T) {
        value = next;
        for (const listener of listeners) listener();
      },
      use: () =>
        useSyncExternalStore(
          (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          () => value,
        ),
    };
  }

  it.each(["row", "default"])(
    "keeps the %s editor from the start of a delayed rename when the row is rebound",
    async (editor) => {
      const gate = createDeferredPromise<void>();
      const rename = vi.fn();
      const client = sidebarThreadsWithIds(["thr_a", "thr_b"]);
      setPluginSlotRegistrations(
        "fixture",
        makePluginRegistrationSet({
          threadActions: [
            {
              ...pluginGroupAction,
              item: ({ thread }) => ({
                label: "Rename",
                icon: "Notification",
                run: async ({ requestRename }) => {
                  await gate.promise;
                  requestRename(thread.id);
                },
              }),
            },
          ],
        }),
      );

      let entries: readonly PluginThreadActionEntry[] = [];
      function Row({ id }: { id: string }) {
        entries = useThreadActionEntries(
          { id },
          editor === "row"
            ? { requestRename: (target) => rename(id, target) }
            : undefined,
        );
        return null;
      }
      const tree = (id: string) => (
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <ThreadActionCollectors
              coreRegistrations={[]}
              requestRename={
                editor === "default"
                  ? (target) => rename(id, target)
                  : defaultRequestRename
              }
            />
            <Row id={id} />
          </MemoryRouter>
        </QueryClientProvider>
      );
      const view = render(tree("thr_a"));
      const run = entries[0]?.action.run;
      if (!run) throw new Error("missing rename action");
      const pending = run();
      view.rerender(tree("thr_b"));
      expect(entries[0]?.action.run).toBe(run);
      gate.resolve();
      await pending;
      await run();
      expect(rename.mock.calls).toEqual([
        ["thr_a", "thr_a"],
        ["thr_b", "thr_b"],
      ]);
    },
  );

  it("reuses menu evaluations across editor changes and unrelated publications", async () => {
    const client = sidebarQueryClient([baseThread]);
    const header = createValueStore(1);
    const other = createValueStore(1);
    const selected = createValueStore(1);
    const rename = vi.fn();
    const item = vi.fn<PluginThreadActionRegistration["item"]>(
      ({ thread }) => ({
        label: "Edit title",
        icon: "Notification",
        run: ({ requestRename }) => requestRename(thread.id),
      }),
    );
    setPluginSlotRegistrations(
      "fixture",
      makePluginRegistrationSet({
        threadActions: [
          { ...pluginGroupAction, item, useData: selected.use },
          { ...pluginGroupAction, id: "other", useData: other.use },
          { ...headerAction, useData: header.use },
        ],
      }),
    );
    function Menu({ version }: { version?: number }) {
      const [entry] = useThreadActionEntries(baseThread, {
        keys: ["fixture/notify"],
        requestRename:
          version === undefined ? undefined : (id) => rename(version, id),
      });
      return (
        <button onClick={() => void entry?.action.run()}>
          {entry?.action.label}
        </button>
      );
    }
    const tree = (version?: number, fallback = defaultRequestRename) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ThreadActionCollectors
            coreRegistrations={[]}
            requestRename={fallback}
          />
          <Menu version={version} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(tree(1));
    const button = await screen.findByText("Edit title");
    item.mockClear();
    const stringify = vi.spyOn(JSON, "stringify");
    const work = () => ({
      evaluations: item.mock.calls.length,
      signatures: stringify.mock.calls.filter(
        ([value]) => Array.isArray(value) && value[0]?.key === "fixture/notify",
      ).length,
    });

    view.rerender(tree(2));
    fireEvent.click(button);
    expect(rename).toHaveBeenCalledWith(2, baseThread.id);
    view.rerender(tree());
    fireEvent.click(button);
    expect(defaultRequestRename).toHaveBeenCalledWith(baseThread.id);
    const nextDefault = vi.fn();
    view.rerender(tree(undefined, nextDefault));
    fireEvent.click(button);
    expect(nextDefault).toHaveBeenCalledWith(baseThread.id);

    act(() => header.set(2));
    act(() => other.set(2));
    expect(work()).toEqual({ evaluations: 0, signatures: 0 });

    act(() => selected.set(2));
    expect(work()).toEqual({ evaluations: 1, signatures: 1 });
    stringify.mockRestore();
  });

  it("redraws only the rows whose actions change and runs with the latest data", async () => {
    const focus = createValueStore({ threadId: "thr_a", version: 1 });
    const header = createValueStore(1);
    const ran = vi.fn();
    const focusAction: PluginThreadActionRegistration<{
      threadId: string;
      version: number;
    }> = {
      id: "focus",
      title: "Focus",
      icon: "Columns2",
      group: "5_plugin",
      useData: focus.use,
      item: ({ thread, data }) => ({
        label: data.threadId === thread.id ? "Focused" : "Focus",
        icon: "Columns2",
        run: () => ran(thread.id, data.version),
      }),
    };
    const headerAction: PluginThreadActionRegistration<number> = {
      id: "counter",
      title: "Counter",
      icon: "GitBranch",
      group: "git",
      placement: "header",
      useData: header.use,
      item: ({ data }) => ({
        label: `Counter ${data}`,
        icon: "GitBranch",
        run: vi.fn(),
      }),
    };
    setPluginSlotRegistrations(
      "fixture",
      makePluginRegistrationSet({ threadActions: [focusAction, headerAction] }),
    );
    const renders = new Map<string, number>();
    const entries = new Map<string, readonly PluginThreadActionEntry[]>();
    function Row({ id }: { id: string }) {
      renders.set(id, (renders.get(id) ?? 0) + 1);
      entries.set(id, useThreadActionEntries({ ...baseThread, id }, {}));
      return null;
    }
    render(
      <QueryClientProvider
        client={sidebarThreadsWithIds(["thr_a", "thr_b", "thr_c"])}
      >
        <MemoryRouter>
          <ThreadActionCollectors
            coreRegistrations={[]}
            requestRename={defaultRequestRename}
          />
          <Row id="thr_a" />
          <Row id="thr_b" />
          <Row id="thr_c" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(entries.get("thr_a")?.map((entry) => entry.action.label)).toEqual([
        "Focused",
      ]),
    );
    const before = new Map(renders);
    const redrawn = () =>
      [...renders].flatMap(([id, count]) =>
        count === before.get(id) ? [] : [id],
      );

    act(() => header.set(2));
    act(() => focus.set({ threadId: "thr_a", version: 2 }));
    expect(redrawn()).toEqual([]);

    act(() => focus.set({ threadId: "thr_b", version: 3 }));
    expect(redrawn()).toEqual(["thr_a", "thr_b"]);
    expect(
      ["thr_a", "thr_b", "thr_c"].map(
        (id) => entries.get(id)?.[0]?.action.label,
      ),
    ).toEqual(["Focus", "Focused", "Focus"]);

    await entries.get("thr_c")?.[0]?.action.run();
    expect(ran).toHaveBeenCalledWith("thr_c", 3);
  });
});
