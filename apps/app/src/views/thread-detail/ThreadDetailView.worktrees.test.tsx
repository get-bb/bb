// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import {
  makeEnvironment,
  makeHost,
  makeThreadListEntry,
} from "@bb/test-helpers/domain-fixtures";
import type { Environment, Host } from "@bb/domain";
import type { TerminalCreateTarget, ThreadResponse } from "@bb/server-contract";
import { holdSidebarThreads } from "@/test/fixtures/related-threads";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import { resetFixedPanelTabsStateForTest } from "@/lib/fixed-panel-tabs";
import { resetPluginSlotStoreForTest } from "@/lib/plugin-slots";
import { resetFocusedAppNavigationSurfacesForTest } from "@/lib/app-navigation-host";
import { PluginActionContextProvider } from "@/lib/plugin-action-context-provider";
import { markPluginFrontendsSettled } from "@/lib/plugin-frontend-boot-state";
import {
  ThreadActionCollectors,
  resetThreadActionRegistryForTest,
} from "@/lib/thread-actions/thread-action-registry";
import { DefaultPaneContextProvider } from "./PaneContext";
import { ThreadDetailView } from "./ThreadDetailView";

const fixtures = vi.hoisted(() => ({
  thread: null as unknown as import("@bb/server-contract").ThreadResponse,
  environments: {} as Record<string, import("@bb/domain").Environment>,
  hosts: [] as import("@bb/domain").Host[],
  environmentReads: [] as (string | null | undefined)[],
  hostsEnabled: [] as boolean[],
  storageListEnabled: [] as boolean[],
  terminalCreateTarget: undefined as
    | import("@bb/server-contract").TerminalCreateTarget
    | null
    | undefined,
}));

vi.mock("@/lib/bb-desktop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bb-desktop")>()),
  isDesktopBrowserAvailable: () => true,
}));
vi.mock("@/components/commands/AppCommandProvider", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/commands/AppCommandProvider")
  >()),
  useAppCommandHandler: () => {},
  useAppCommandShortcut: () => null,
}));
vi.mock("@bb/shared-ui/hooks/use-compact-viewport", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@bb/shared-ui/hooks/use-compact-viewport")
  >()),
  useIsCompactViewport: () => false,
}));
vi.mock("./ThreadDetailSecondaryContent", () => ({
  ThreadDetailSecondaryContent: ({
    secondaryPanel,
  }: {
    secondaryPanel: {
      areFixedTabsReady?: boolean;
      onOpenNewTab: () => void;
      tabs: readonly {
        label: string;
        statusLabel: string | null;
        tab: { id: string; kind: string; environmentId?: string | null };
        renderContent: () => ReactNode;
      }[];
    };
  }) => (
    <div
      data-testid="panel"
      data-ready={String(secondaryPanel.areFixedTabsReady === true)}
    >
      <button type="button" onClick={secondaryPanel.onOpenNewTab}>
        open new tab
      </button>
      {secondaryPanel.tabs.map((tab) => (
        <section
          key={tab.tab.id}
          data-testid="tab"
          data-kind={tab.tab.kind}
          data-environment-id={tab.tab.environmentId ?? ""}
          data-title={
            tab.statusLabel === null
              ? tab.label
              : `${tab.label} (${tab.statusLabel})`
          }
        >
          {tab.tab.kind === "new-tab" ? tab.renderContent() : null}
        </section>
      ))}
    </div>
  ),
}));
vi.mock(
  "@/components/secondary-panel/lazySecondaryPanelComponents",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/secondary-panel/lazySecondaryPanelComponents")
    >()),
    LazyNewTabPage: ({
      environmentId,
      header,
      hostPathHostId,
      onSelect,
      onStartTerminal,
      startTerminalTrailing,
    }: {
      environmentId: string | null;
      header?: ReactNode;
      hostPathHostId?: string | null;
      onSelect: (selection: { source: "workspace"; path: string }) => void;
      onStartTerminal?: () => void;
      startTerminalTrailing?: ReactNode;
    }) => (
      <div
        data-testid="new-tab"
        data-search-environment-id={environmentId ?? ""}
        data-search-host-id={hostPathHostId ?? ""}
        data-can-start-terminal={String(onStartTerminal !== undefined)}
      >
        {header}
        <span data-testid="start-terminal-trailing">
          {startTerminalTrailing}
        </span>
        <button
          type="button"
          onClick={() => onSelect({ source: "workspace", path: "src/a.ts" })}
        >
          open found file
        </button>
      </div>
    ),
  }),
);
vi.mock("./ThreadDetailHeader", () => ({
  ThreadDetailHeader: () => <header />,
}));
vi.mock("./ThreadDetailPromptArea", () => ({
  ThreadDetailPromptArea: () => <div />,
}));
vi.mock("./useThreadDetailThread", () => ({
  useThreadDetailThread: () => ({
    hasThreadDetailBootstrapSettled: true,
    threadDetailBootstrapQuery: { isFetching: false },
    threadQuery: {
      data: fixtures.thread,
      isFetching: false,
      isLoadingError: false,
      error: null,
    },
    unreadDividerState: { ready: true, anchor: null },
  }),
}));
vi.mock("@/hooks/queries/environment-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/queries/environment-queries")
  >()),
  useEnvironment: (environmentId: string | null | undefined) => {
    fixtures.environmentReads.push(environmentId);
    return {
      data: environmentId ? fixtures.environments[environmentId] : undefined,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };
  },
  environmentQueryOptions: (environmentId: string) => ({
    queryKey: ["test-environment", environmentId],
    queryFn: async () => {
      fixtures.environmentReads.push(environmentId);
      return fixtures.environments[environmentId];
    },
  }),
}));
vi.mock("@/hooks/queries/host-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/queries/host-queries")>()),
  useHosts: (options?: { enabled?: boolean }) => {
    const enabled = options?.enabled ?? true;
    fixtures.hostsEnabled.push(enabled);
    return { data: enabled ? fixtures.hosts : undefined };
  },
}));
vi.mock(
  "@/components/secondary-panel/useThreadStorageViewer",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/secondary-panel/useThreadStorageViewer")
    >()),
    useThreadStorageViewer: ({
      fileListEnabled,
    }: {
      fileListEnabled?: boolean;
    }) => {
      fixtures.storageListEnabled.push(fileListEnabled ?? true);
      return {
        isThreadStorageFilesLoading: false,
        threadStorageFilesError: null,
        threadStorageFiles: undefined,
      };
    },
  }),
);
vi.mock(
  "@/components/secondary-panel/usePanelTerminals",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/secondary-panel/usePanelTerminals")
    >()),
    usePanelTerminals: ({
      createTarget,
    }: {
      createTarget: import("@bb/server-contract").TerminalCreateTarget | null;
    }) => {
      fixtures.terminalCreateTarget = createTarget;
      return {
        autoFocusTerminalId: null,
        canStart: createTarget !== null,
        close: () => {},
        handleAutoFocusHandled: () => {},
        open: () => false,
        retryStart: () => {},
        select: () => {},
        start: () => {},
      };
    },
  }),
);

const THREAD_ID = "thr_worktrees";
const PROJECT_ID = "proj_worktrees";

function environment(id: string, overrides: Partial<Environment> = {}) {
  return makeEnvironment({
    id,
    projectId: PROJECT_ID,
    hostId: "host_one",
    path: `/work/${id}`,
    branchName: `bb/${id}`,
    ...overrides,
  });
}

const TWO_MACHINES = [
  makeHost({ id: "host_one", name: "one", status: "connected" }),
  makeHost({ id: "host_two", name: "two", status: "connected" }),
];

function mount(args: {
  thread: Partial<ThreadResponse>;
  environments?: Environment[];
  hosts?: Host[];
}) {
  fixtures.thread = makeThreadResponse({
    id: THREAD_ID,
    projectId: PROJECT_ID,
    ...args.thread,
  });
  fixtures.environments = Object.fromEntries(
    (args.environments ?? []).map((entry) => [entry.id, entry]),
  );
  fixtures.hosts = args.hosts ?? [
    makeHost({ id: "host_one", name: "one", status: "connected" }),
  ];
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: (
          <PluginActionContextProvider>
            <ThreadActionCollectors
              coreRegistrations={[]}
              requestRename={() => undefined}
            />
            <DefaultPaneContextProvider
              paneId="main"
              onRequestClose={null}
              navigateInPane={() => {}}
            >
              <ThreadDetailView
                surface="pane"
                projectId={PROJECT_ID}
                threadId={THREAD_ID}
                timelineEnabled={false}
              />
            </DefaultPaneContextProvider>
          </PluginActionContextProvider>
        ),
      },
    ],
    { initialEntries: ["/"] },
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  holdSidebarThreads(queryClient, [makeThreadListEntry(fixtures.thread)]);
  render(
    <QueryClientProvider client={queryClient}>
      <Provider>
        <RouterProvider router={router} />
      </Provider>
    </QueryClientProvider>,
  );
}

async function openNewTab() {
  const panel = await screen.findByTestId("panel");
  await waitFor(() => expect(panel.dataset.ready).toBe("true"));
  fireEvent.click(screen.getByRole("button", { name: "open new tab" }));
  return screen.findByTestId("new-tab");
}

function newTab() {
  const page = screen.getByTestId("new-tab");
  return {
    searchEnvironment: page.dataset.searchEnvironmentId,
    searchHost: page.dataset.searchHostId,
    canStartTerminal: page.dataset.canStartTerminal === "true",
    terminal: fixtures.terminalCreateTarget as TerminalCreateTarget | null,
    picker: screen.queryByRole("button", { name: "Worktree" }),
  };
}

function tabTitles(): string[] {
  return screen
    .getAllByTestId("tab")
    .map((tab) => `${tab.dataset.environmentId}:${tab.dataset.title}`);
}

function worktreeReads(): string[] {
  return [
    ...new Set(
      fixtures.environmentReads.filter(
        (id): id is string => typeof id === "string" && id !== "",
      ),
    ),
  ];
}

beforeEach(() => {
  markPluginFrontendsSettled();
  window.localStorage.clear();
  resetFixedPanelTabsStateForTest();
  resetPluginSlotStoreForTest();
  fixtures.environmentReads.length = 0;
  fixtures.hostsEnabled.length = 0;
  fixtures.storageListEnabled.length = 0;
  fixtures.terminalCreateTarget = undefined;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetThreadActionRegistryForTest();
  resetPluginSlotStoreForTest();
  resetFocusedAppNavigationSurfacesForTest();
});

describe("the worktree a new terminal and file search use", () => {
  it("lets the person pick among the worktrees of a thread that runs in none, and tags the tab with the one picked", async () => {
    mount({
      thread: {
        environmentId: null,
        workEnvironmentIds: ["env_new", "env_old"],
      },
      environments: [
        environment("env_new"),
        environment("env_old", { hostId: "host_two" }),
      ],
      hosts: TWO_MACHINES,
    });

    await openNewTab();
    await waitFor(() =>
      expect(newTab()).toMatchObject({
        searchEnvironment: "env_new",
        searchHost: "host_one",
        canStartTerminal: true,
        terminal: {
          kind: "thread",
          threadId: THREAD_ID,
          environmentId: "env_new",
        },
      }),
    );
    const picker = newTab().picker;
    if (picker === null) throw new Error("the worktree picker was not drawn");
    expect(picker.textContent).toBe("one:env_new/bb/env_new");
    expect(screen.getByTestId("start-terminal-trailing").textContent).toBe(
      "in one:env_new/bb/env_new",
    );

    fireEvent.keyDown(picker, { key: "Enter" });
    const options = await screen.findAllByRole("menuitem");
    expect(options.map((option) => option.textContent)).toEqual([
      "one:env_new/bb/env_new",
      "two:env_old/bb/env_old",
    ]);
    const other = options[1];
    if (other === undefined) throw new Error("the second worktree is missing");
    fireEvent.click(other);

    await waitFor(() =>
      expect(newTab()).toMatchObject({
        searchEnvironment: "env_old",
        searchHost: "host_two",
        terminal: {
          kind: "thread",
          threadId: THREAD_ID,
          environmentId: "env_old",
        },
      }),
    );

    expect(screen.getByTestId("start-terminal-trailing").textContent).toBe(
      "in two:env_old/bb/env_old",
    );

    fireEvent.click(screen.getByRole("button", { name: "open found file" }));
    await waitFor(() =>
      expect(tabTitles()).toEqual(["env_old:a.ts (two:env_old/bb/env_old)"]),
    );
  });

  it("uses the only worktree without asking, and leaves its tabs untagged", async () => {
    mount({
      thread: { environmentId: null, workEnvironmentIds: ["env_only"] },
      environments: [environment("env_only")],
    });

    await openNewTab();
    await waitFor(() =>
      expect(newTab()).toMatchObject({
        searchEnvironment: "env_only",
        searchHost: "host_one",
        terminal: {
          kind: "thread",
          threadId: THREAD_ID,
          environmentId: "env_only",
        },
        picker: null,
      }),
    );
    expect(screen.getByTestId("start-terminal-trailing").textContent).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "open found file" }));
    await waitFor(() => expect(tabTitles()).toEqual(["env_only:a.ts"]));
  });

  it("skips a worktree whose machine is offline, shows why in the picker, and offers no terminal when none can be used", async () => {
    mount({
      thread: {
        environmentId: null,
        workEnvironmentIds: ["env_offline", "env_up"],
      },
      environments: [
        environment("env_offline", { hostId: "host_two" }),
        environment("env_up"),
      ],
      hosts: [
        makeHost({ id: "host_one", name: "one", status: "connected" }),
        makeHost({ id: "host_two", name: "two", status: "disconnected" }),
      ],
    });

    await openNewTab();
    await waitFor(() =>
      expect(newTab()).toMatchObject({
        searchEnvironment: "env_up",
        terminal: {
          kind: "thread",
          threadId: THREAD_ID,
          environmentId: "env_up",
        },
      }),
    );
    const picker = newTab().picker;
    if (picker === null) throw new Error("the worktree picker was not drawn");
    fireEvent.keyDown(picker, { key: "Enter" });
    const options = await screen.findAllByRole("menuitem");
    expect(options.map((option) => option.textContent)).toEqual([
      "two:env_offline/bb/env_offlineOffline",
      "one:env_up/bb/env_up",
    ]);
    expect(options[0]?.getAttribute("aria-disabled")).toBe("true");
  });

  it("offers no terminal and searches nothing while the only worktree's machine is offline", async () => {
    mount({
      thread: { environmentId: null, workEnvironmentIds: ["env_offline"] },
      environments: [environment("env_offline")],
      hosts: [
        makeHost({ id: "host_one", name: "one", status: "disconnected" }),
      ],
    });

    await openNewTab();
    await waitFor(() => expect(worktreeReads()).toEqual(["env_offline"]));
    expect(newTab()).toMatchObject({
      searchEnvironment: "",
      searchHost: "",
      canStartTerminal: false,
      terminal: null,
      picker: null,
    });
  });

  it("starts a thread that runs in an environment in its own one, and lets the person pick a worktree it attached", async () => {
    mount({
      thread: { environmentId: "env_run", workEnvironmentIds: ["env_made"] },
      environments: [environment("env_run"), environment("env_made")],
    });

    await openNewTab();
    await waitFor(() =>
      expect(newTab()).toMatchObject({
        searchEnvironment: "env_run",
        searchHost: "host_one",
        canStartTerminal: true,
      }),
    );
    expect(newTab().terminal).toEqual({ kind: "thread", threadId: THREAD_ID });
    expect(fixtures.storageListEnabled).toContain(true);

    const picker = newTab().picker;
    if (picker === null) throw new Error("the worktree picker was not drawn");
    fireEvent.keyDown(picker, { key: "Enter" });
    const options = await screen.findAllByRole("menuitem");
    expect(options).toHaveLength(2);
    const attached = options[1];
    if (attached === undefined)
      throw new Error("the attached worktree is missing");
    fireEvent.click(attached);

    await waitFor(() =>
      expect(newTab()).toMatchObject({
        searchEnvironment: "env_made",
        terminal: {
          kind: "thread",
          threadId: THREAD_ID,
          environmentId: "env_made",
        },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "open found file" }));
    await waitFor(() =>
      expect(tabTitles()).toEqual(["env_made:a.ts (env_made/bb/env_made)"]),
    );
  });

  it("leaves a thread that runs in an environment and attached nothing as it was", async () => {
    mount({
      thread: { environmentId: "env_run", workEnvironmentIds: [] },
      environments: [environment("env_run")],
    });

    await openNewTab();
    expect(newTab()).toMatchObject({
      searchEnvironment: "env_run",
      searchHost: "host_one",
      canStartTerminal: true,
      picker: null,
    });
    expect(newTab().terminal).toEqual({ kind: "thread", threadId: THREAD_ID });
    expect(worktreeReads()).toEqual(["env_run"]);
  });

  it("opens a terminal on a machine the person picks for a thread with no environment of any kind", async () => {
    mount({
      thread: { environmentId: null, workEnvironmentIds: [] },
      hosts: [
        makeHost({ id: "host_off", name: "off", status: "disconnected" }),
        ...TWO_MACHINES,
      ],
    });

    await openNewTab();
    await waitFor(() =>
      expect(newTab()).toMatchObject({
        searchEnvironment: "",
        searchHost: "",
        canStartTerminal: true,
        terminal: { kind: "thread", threadId: THREAD_ID, hostId: "host_one" },
        picker: null,
      }),
    );
    expect(worktreeReads()).toEqual([]);
    expect(fixtures.storageListEnabled).not.toContain(true);

    const machinePicker = screen.getByRole("button", { name: "Machine" });
    expect(machinePicker.textContent).toContain("one");
    fireEvent.keyDown(machinePicker, { key: "Enter" });
    const options = await screen.findAllByRole("menuitem");
    expect(options.map((option) => option.textContent)).toEqual([
      "offOffline",
      "one",
      "two",
    ]);
    expect(options[0]?.getAttribute("aria-disabled")).toBe("true");
    const other = options[2];
    if (other === undefined) throw new Error("the second machine is missing");
    fireEvent.click(other);

    await waitFor(() =>
      expect(newTab().terminal).toEqual({
        kind: "thread",
        threadId: THREAD_ID,
        hostId: "host_two",
      }),
    );
  });

  it("offers no terminal for a thread with no environment while no machine is online", async () => {
    mount({
      thread: { environmentId: null, workEnvironmentIds: [] },
      hosts: [
        makeHost({ id: "host_one", name: "one", status: "disconnected" }),
      ],
    });

    await openNewTab();
    expect(newTab()).toMatchObject({
      canStartTerminal: false,
      terminal: null,
    });
  });
});
