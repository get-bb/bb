// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDefaultStore } from "jotai";
import { DndContext, useDraggable } from "@dnd-kit/core";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";
import { useSidebarReorderDnd } from "@/components/ui/use-sidebar-reorder-dnd";
import { SidebarTouchSensor } from "../dnd/sidebarTouchSensor.js";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarRenameProvider } from "./SidebarInlineRename.js";
import {
  RENAME_PRESENTATION_CASES,
  type RenamePresentationOutcome,
} from "@/components/ui/inline-rename-presentation-cases";
import type {
  PluginSidebarProject,
  PluginSidebarSplitLayout,
  PluginSidebarThread,
  PluginSidebarThreadRowStatus,
  PluginProvidersState,
  PluginThreadActionEntry,
} from "@get-bb/plugin-sdk/app";
import {
  installTestPluginRuntime,
  renderSlot,
  type PluginSdkTestFakes,
  type RenderedSlot,
  type TestThreadActionsResolver,
  type TestThreadBulkActionsResolver,
} from "@get-bb/plugin-sdk/testing/app";
import {
  makeSidebarEnvironment,
  makeSidebarThread,
  makePluginProject,
} from "../model/fixtures.js";
import { sidebarShowRowMetadataAtom } from "../preferences/atoms.js";
import { SidebarProjectNamesContext } from "../model/use-sidebar-data.js";
import type { ThreadRowOptions } from "./ThreadRow.js";
import {
  preferenceValueAtom,
  resetPreferencesSyncForTest,
} from "../preferences/preferences-sync.js";
import {
  CustomizeRowActionsContext,
  ThreadRowActionsCustomizingContext,
} from "../list/customizeRowActionsContext.js";

installTestPluginRuntime();
const { SidebarDraftPresenceSync } =
  await import("../list/sidebarDraftPresence.js");
const { ThreadRowNavigationProvider } =
  await import("./threadRowNavigation.js");
const { ThreadSelectionProvider } =
  await import("../selection/threadSelection.js");
const {
  resetSidebarTitleDoubleClickForTest,
  SidebarProvidersContext,
  ThreadRow,
} = await import("./ThreadRow.js");

const DEFAULT_OPTIONS: ThreadRowOptions = {
  kind: "default",
  depth: 1,
  isCompact: false,
};

function createThread(
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return makeSidebarThread(overrides);
}

function activity(
  overrides: Partial<PluginSidebarThread["activity"]>,
): PluginSidebarThread["activity"] {
  return {
    workflows: 0,
    backgroundAgents: 0,
    backgroundCommands: 0,
    planMode: 0,
    ...overrides,
  };
}

interface HarnessProps {
  thread: PluginSidebarThread;
  projects?: PluginSidebarProject[];
  providers?: PluginProvidersState["providers"];
  isCompactViewport?: boolean;
  crossProjectId?: string | null;
  isActive?: boolean;
  options?: ThreadRowOptions;
  onRowEvent?: () => void;
  onCustomizeRowActions?: (threadId: string) => void;
  onFinishCustomizingRowActions?: (restoreFocus: boolean) => void;
  siblings?: PluginSidebarThread[];
}

function ThreadRowHarness({
  thread,
  siblings = [],
  projects = [],
  providers = [],
  isCompactViewport,
  crossProjectId = null,
  isActive = false,
  options = DEFAULT_OPTIONS,
  onRowEvent,
  onCustomizeRowActions,
  onFinishCustomizingRowActions,
}: HarnessProps) {
  const row = (
    <ThreadRow
      thread={thread}
      crossProjectId={crossProjectId}
      isActive={isActive}
      options={options}
    />
  );
  const content = (
    <SidebarProjectNamesContext.Provider
      value={new Map(projects.map((project) => [project.id, project.name]))}
    >
      <SidebarProvidersContext.Provider value={providers}>
        <TooltipProvider>
          <SidebarDraftPresenceSync />
          <ThreadRowNavigationProvider>
            <ThreadSelectionProvider activeThreadId={null}>
              <SidebarRenameProvider>
                <CustomizeRowActionsContext.Provider
                  value={onCustomizeRowActions ?? null}
                >
                  <ThreadRowActionsCustomizingContext.Provider
                    value={
                      onFinishCustomizingRowActions
                        ? {
                            threadId: thread.id,
                            onDone: onFinishCustomizingRowActions,
                          }
                        : null
                    }
                  >
                    <div
                      onPointerDown={onRowEvent}
                      onKeyDown={onRowEvent}
                      onClick={onRowEvent}
                    >
                      {row}
                      {siblings.map((sibling) => (
                        <ThreadRow
                          key={sibling.id}
                          thread={sibling}
                          crossProjectId={crossProjectId}
                          isActive={false}
                          options={options}
                        />
                      ))}
                    </div>
                  </ThreadRowActionsCustomizingContext.Provider>
                </CustomizeRowActionsContext.Provider>
              </SidebarRenameProvider>
            </ThreadSelectionProvider>
          </ThreadRowNavigationProvider>
        </TooltipProvider>
      </SidebarProvidersContext.Provider>
    </SidebarProjectNamesContext.Provider>
  );
  return isCompactViewport === undefined ? (
    content
  ) : (
    <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
      {content}
    </CompactViewportOverrideProvider>
  );
}

interface RenderThreadRowArgs extends Omit<HarnessProps, "thread"> {
  thread?: PluginSidebarThread;
  hasComposerDraft?: boolean;
  hiddenDraftThreadIds?: string[];
  shortcutKey?: string;
  pluginStatus?: PluginSidebarThreadRowStatus;
  splitLayout?: PluginSidebarSplitLayout;
  projects?: PluginSidebarProject[];
  providers?: PluginProvidersState["providers"];
  sdk?: PluginSdkTestFakes;
  threadActions?: TestThreadActionsResolver;
  threadBulkActions?: TestThreadBulkActionsResolver;
}

function renderThreadRow({
  thread = createThread(),
  hasComposerDraft = false,
  hiddenDraftThreadIds = [],
  shortcutKey,
  pluginStatus,
  splitLayout,
  projects = [],
  providers = [],
  sdk,
  threadActions = hostThreadActions(),
  threadBulkActions,
  ...harness
}: RenderThreadRowArgs = {}): RenderedSlot & {
  rerenderThreadRow(nextThread: PluginSidebarThread): void;
} {
  renderedRowThreads.set(thread.id, thread);
  const slot = renderSlot(
    { component: ThreadRowHarness },
    { thread, projects, providers, ...harness },
    {
      sidebarThreads: {
        threads: [thread, ...(harness.siblings ?? [])],
        projects,
      },
      providers: { providers },
      sidebarDraftThreadIds: [
        ...(hasComposerDraft ? [thread.id] : []),
        ...hiddenDraftThreadIds,
      ],
      sidebarRowStatuses: pluginStatus ? { [thread.id]: pluginStatus } : {},
      sidebarShortcuts: shortcutKey
        ? {
            [thread.id]: {
              label: `⌘${shortcutKey}`,
              ariaKeyshortcuts: `Meta+${shortcutKey}`,
            },
          }
        : {},
      sidebarSplitLayout: splitLayout,
      sdk,
      threadActions,
      threadBulkActions,
    },
  );
  return Object.assign(slot, {
    rerenderThreadRow(nextThread: PluginSidebarThread) {
      renderedRowThreads.set(nextThread.id, nextThread);
      slot.lifecycle.rerender(
        <ThreadRowHarness
          thread={nextThread}
          projects={projects}
          providers={providers}
          {...harness}
        />,
      );
    },
  });
}

function renderedIndicators(): Array<string | null> {
  return Array.from(
    document.querySelectorAll("[data-thread-status-glyph]"),
    (glyph) => glyph.getAttribute("data-thread-status-glyph"),
  );
}

function statusGlyph(): HTMLElement {
  const glyph = document.querySelector<HTMLElement>(
    "[data-thread-status-glyph]",
  );
  if (!glyph) {
    throw new Error("Expected a thread status glyph");
  }
  return glyph;
}

function openActionsMenu() {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "Thread actions" }),
    {
      button: 0,
    },
  );
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const renderedRowThreads = new Map<string, PluginSidebarThread>();

interface RanThreadAction {
  key: string;
  threadId: string;
}

function hostThreadActions({
  ran = [],
  archiveRun,
}: {
  ran?: RanThreadAction[];
  archiveRun?: () => Promise<void>;
} = {}): TestThreadActionsResolver {
  return ({ id }, { requestRename }) => {
    const thread = renderedRowThreads.get(id);
    if (thread === undefined) return [];
    const entry = (
      key: string,
      label: string,
      icon: string,
      run: () => Promise<void> = async () => {
        ran.push({ key, threadId: thread.id });
      },
    ): PluginThreadActionEntry => ({
      key,
      pluginId: key.split("/")[0] ?? "bb--core",
      group: "2_organize",
      action: {
        label,
        icon,
        run: () => run().catch(() => undefined),
      },
    });
    const isArchived = thread.archivedAt !== null;
    return [
      entry("bb--core/copyLink", "Copy link", "Copy"),
      entry(
        "bb--core/pin",
        thread.pinnedAt === null ? "Pin" : "Unpin",
        thread.pinnedAt === null ? "Pin" : "PinOff",
      ),
      ...(thread.parentThreadId === null && !isArchived
        ? [entry("thread-list/move", "Move to section", "SectionMove")]
        : []),
      entry("bb--core/rename", "Rename", "Edit", async () => {
        requestRename(thread.id);
      }),
      entry(
        "bb--core/archive",
        isArchived ? "Unarchive" : "Archive",
        isArchived ? "ArchiveRestore" : "Archive",
        archiveRun,
      ),
    ];
  };
}

const pointerState = vi.hoisted(() => ({ coarse: false }));
vi.mock("@/components/ui/hooks/use-pointer-coarse", () => ({
  usePointerCoarse: () => pointerState.coarse,
}));

async function expectRenamePresentation(outcome: RenamePresentationOutcome) {
  if (outcome === "none") {
    expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();
    return;
  }
  const input = await screen.findByRole("textbox", { name: "Thread name" });
  expect(input).toHaveProperty("value", "Thread");
  expect(input.closest('[role="dialog"]') === null ? "inline" : "dialog").toBe(
    outcome,
  );
  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull(),
  );
}

afterEach(() => {
  renderedRowThreads.clear();
  cleanup();
  pointerState.coarse = false;
  vi.restoreAllMocks();
  resetSidebarTitleDoubleClickForTest();
  resetPreferencesSyncForTest();
});

describe("ThreadRow", () => {
  it.each([
    ["meta", { metaKey: true }],
    ["ctrl", { ctrlKey: true }],
  ])("opens the thread in a split on %s-click", (_label, modifier) => {
    const slot = renderThreadRow();
    const link = screen.getByRole("link", { name: "Open Thread" });
    const event = fireEvent.click(link, modifier);
    expect(event).toBe(false);
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "toThread", threadId: "thr_test", options: { split: true } },
    ]);
  });

  it.each([
    ["meta", { metaKey: true }],
    ["ctrl", { ctrlKey: true }],
  ])(
    "selects the row on %s-shift-click and still splits without shift",
    (_label, modifier) => {
      const slot = renderThreadRow();
      const link = screen.getByRole("link", { name: "Open Thread" });
      const row = link.closest("[data-sidebar-rename-row]");
      expect(row?.hasAttribute("data-sidebar-thread-selected")).toBe(false);
      expect(fireEvent.click(link, { ...modifier, shiftKey: true })).toBe(
        false,
      );
      expect(row?.hasAttribute("data-sidebar-thread-selected")).toBe(true);
      expect(slot.inspection.navigateCalls).toEqual([]);
      expect(fireEvent.click(link, modifier)).toBe(false);
      expect(row?.hasAttribute("data-sidebar-thread-selected")).toBe(false);
      expect(slot.inspection.navigateCalls).toEqual([
        { method: "toThread", threadId: "thr_test", options: { split: true } },
      ]);
    },
  );

  it("opens the bulk menu for a selected row and its own menu for an unselected one", async () => {
    const first = createThread({ id: "thr_first", title: "First" });
    const second = createThread({ id: "thr_second", title: "Second" });
    const third = createThread({ id: "thr_third", title: "Third" });
    const bulkTargets: string[][] = [];
    renderThreadRow({
      thread: first,
      siblings: [second, third],
      projects: [makePluginProject()],
      threadBulkActions: (threads) => {
        bulkTargets.push(threads.map((target) => target.id));
        return [];
      },
    });
    for (const title of ["First", "Second"]) {
      fireEvent.click(screen.getByRole("link", { name: `Open ${title}` }), {
        metaKey: true,
        shiftKey: true,
      });
    }
    fireEvent.contextMenu(screen.getByRole("link", { name: "Open Second" }));
    await screen.findByRole("menu", { name: "Actions for 2 threads" });
    expect(bulkTargets.at(-1)).toEqual(["thr_first", "thr_second"]);
    expect(
      screen.getByRole("menuitem", { name: "Clear selection" }),
    ).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.click(screen.getByRole("link", { name: "Open First" }), {
      metaKey: true,
      shiftKey: true,
    });
    fireEvent.click(screen.getByRole("link", { name: "Open Second" }), {
      metaKey: true,
      shiftKey: true,
    });
    fireEvent.contextMenu(screen.getByRole("link", { name: "Open Third" }));
    expect(
      await screen.findByRole("menu", { name: "Thread actions" }),
    ).toBeTruthy();
  });

  it.each(["sidebar", "outside"])(
    "clears selection on empty %s space but keeps it for rows and menus",
    (target) => {
      const { container } = renderThreadRow();
      container.setAttribute("data-sidebar", "sidebar");
      const link = screen.getByRole("link", { name: "Open Thread" });
      const row = link.closest("[data-sidebar-rename-row]")!;
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      document.body.append(menu);
      try {
        fireEvent.click(link, { metaKey: true, shiftKey: true });
        for (const keepingTarget of [
          row,
          link,
          screen.getByRole("button", { name: "Thread actions" }),
          menu,
        ]) {
          fireEvent.pointerDown(keepingTarget);
          expect(row.hasAttribute("data-sidebar-thread-selected")).toBe(true);
        }
        fireEvent.pointerDown(target === "sidebar" ? container : document.body);
        expect(row.hasAttribute("data-sidebar-thread-selected")).toBe(false);
      } finally {
        menu.remove();
      }
    },
  );

  it("keeps desktop restore available, hides it on mobile, and blocks row event propagation", async () => {
    const thread = createThread({ archivedAt: 1, isArchived: true });
    const rowEvent = vi.fn();
    const ran: RanThreadAction[] = [];
    renderThreadRow({
      thread,
      onRowEvent: rowEvent,
      threadActions: hostThreadActions({ ran }),
    });
    const restore = screen.getByRole("button", { name: "Unarchive" });
    expect(restore.querySelector('[data-icon="ArchiveRestore"]')).toBeTruthy();
    expect(restore.closest("[data-sidebar-hover-actions-open]")).toBeNull();
    expect(
      restore.closest(".\\[\\@media\\(hover\\:none\\)\\]\\:hidden"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    fireEvent.pointerDown(restore, { pointerType: "touch", button: 0 });
    fireEvent.keyDown(restore, { key: "Enter" });
    fireEvent.click(restore);
    await waitFor(() =>
      expect(ran).toEqual([{ key: "bb--core/archive", threadId: "thr_test" }]),
    );
    expect(rowEvent).not.toHaveBeenCalled();
  });

  it("disables a row action button while its run is in flight and recovers when it fails", async () => {
    const pending = deferred();
    const archiveRun = vi.fn(() => pending.promise);
    renderThreadRow({
      thread: createThread({ archivedAt: 1, isArchived: true }),
      threadActions: hostThreadActions({ archiveRun }),
    });
    const restore = screen.getByRole<HTMLButtonElement>("button", {
      name: "Unarchive",
    });
    expect(restore.disabled).toBe(false);
    fireEvent.click(restore);
    await waitFor(() => expect(restore.disabled).toBe(true));
    fireEvent.click(restore);
    expect(archiveRun).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error("Unarchive failed"));
      await pending.promise.catch(() => undefined);
    });
    await waitFor(() => expect(restore.disabled).toBe(false));
  });

  it("shows the configured row actions in order and reserves their width", async () => {
    getDefaultStore().set(preferenceValueAtom("rowActions"), [
      "bb--core/pin",
      "bb--core/copyLink",
      "bb--core/archive",
    ]);
    const ran: RanThreadAction[] = [];
    renderThreadRow({ threadActions: hostThreadActions({ ran }) });
    const controls = document.querySelector("[data-sidebar-row-controls]");
    expect(
      Array.from(controls?.querySelectorAll("button") ?? []).map((button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual(["Pin", "Copy link", "Archive", "Thread actions"]);
    expect(
      document
        .querySelector<HTMLElement>(".bb-sidebar-hover-actions-inset")
        ?.style.getPropertyValue("--bb-sidebar-hover-actions-inset"),
    ).toBe(
      "calc(var(--spacing) * 7.5 * min(3, var(--bb-row-action-limit, 3)))",
    );
    fireEvent.click(screen.getByRole("button", { name: "Pin" }));
    await waitFor(() =>
      expect(ran).toEqual([{ key: "bb--core/pin", threadId: "thr_test" }]),
    );
  });

  it("skips row action keys that have no action for the thread", () => {
    getDefaultStore().set(preferenceValueAtom("rowActions"), [
      "thread-list/move",
      "plugin-gone/action",
      "bb--core/archive",
    ]);
    renderThreadRow({
      thread: createThread({ parentThreadId: "thr_parent" }),
    });
    expect(
      screen.queryByRole("button", { name: "Move to section" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Archive" })).toBeTruthy();
    expect(
      document
        .querySelector<HTMLElement>(".bb-sidebar-hover-actions-inset")
        ?.style.getPropertyValue("--bb-sidebar-hover-actions-inset"),
    ).toBe(
      "calc(var(--spacing) * 7.5 * min(1, var(--bb-row-action-limit, 3)))",
    );
  });

  it.each(RENAME_PRESENTATION_CASES)(
    "presents rename from the menu, a row action, and double click for compact=$compact coarse=$coarse",
    async ({ compact, coarse, menu, direct, doubleClick }) => {
      pointerState.coarse = coarse;
      getDefaultStore().set(preferenceValueAtom("rowActions"), [
        "bb--core/rename",
      ]);
      renderThreadRow({ isCompactViewport: compact });
      fireEvent.click(screen.getByRole("button", { name: "Thread actions" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
      await expectRenamePresentation(menu);
      fireEvent.click(screen.getByRole("button", { name: "Rename" }));
      await expectRenamePresentation(direct);
      fireEvent.doubleClick(screen.getByText("Thread"));
      await expectRenamePresentation(doubleClick);
    },
  );

  it("keeps the runtime indicator ahead of a plugin status", () => {
    renderThreadRow({
      pluginStatus: {
        icon: "AiContentGenerator01",
        label: "Plugin improving draft",
      },
      thread: createThread({ status: "active", runtimeStatus: "active" }),
    });

    expect(renderedIndicators()).toEqual(["runtime"]);
    expect(
      statusGlyph().closest("[data-sidebar-thread-trailing-indicator]"),
    ).not.toBeNull();
  });

  it.each([true, false] as const)(
    "keeps the working-draft indicator ahead of the runtime indicator when isActive=%s",
    (isActive) => {
      renderThreadRow({
        hasComposerDraft: true,
        isActive,
        thread: createThread({ status: "active", runtimeStatus: "active" }),
      });

      expect(renderedIndicators()).toEqual(["working-draft"]);
    },
  );

  it("clocks a thread with queued work, and drops the clock once it runs", () => {
    const { rerenderThreadRow } = renderThreadRow({
      thread: createThread({
        lastReadAt: 1,
        latestAttentionAt: 1,
        queuedWork: "waiting",
      }),
    });

    expect(renderedIndicators()).toEqual(["queued-waiting"]);

    rerenderThreadRow(
      createThread({
        lastReadAt: 1,
        latestAttentionAt: 1,
        queuedWork: "waiting",
        runtimeStatus: "active",
      }),
    );
    expect(renderedIndicators()).toEqual(["runtime"]);
  });

  it("shows unread success instead of queued work", () => {
    renderThreadRow({
      thread: createThread({
        status: "idle",
        lastReadAt: 1_000,
        latestAttentionAt: 2_000,
        queuedWork: "waiting",
      }),
    });

    expect(renderedIndicators()).toEqual(["unread-success"]);
  });

  it("tells a failed queued row apart from a failed thread", () => {
    renderThreadRow({
      thread: createThread({
        lastReadAt: 1,
        latestAttentionAt: 1,
        queuedWork: "failed",
      }),
    });
    expect(renderedIndicators()).toEqual(["queued-failed"]);

    cleanup();
    renderThreadRow({
      thread: createThread({
        status: "error",
        lastReadAt: 0,
        latestAttentionAt: 10,
      }),
    });
    expect(renderedIndicators()).toEqual(["unread-error"]);
  });

  it("routes a tap on the bare row through its navigation link", () => {
    renderThreadRow();
    const link = screen.getByRole("link", { name: "Open Thread" });
    const row = link.closest("[data-sidebar-rename-row]");
    expect(row).not.toBeNull();
    const clickLink = vi.spyOn(link, "click");

    fireEvent.click(row!);
    expect(clickLink).toHaveBeenCalledOnce();

    fireEvent.click(row!.querySelector("[data-sidebar-thread-trailing]")!);
    expect(clickLink).toHaveBeenCalledTimes(2);

    fireEvent.click(link);
    expect(clickLink).toHaveBeenCalledTimes(2);
  });

  it("routes a click on other plugins' metadata like the rest of the row", () => {
    getDefaultStore().set(sidebarShowRowMetadataAtom, true);
    const slot = renderThreadRow({});
    const link = screen.getByRole("link", { name: "Open Thread" });
    const row = link.closest("[data-sidebar-rename-row]");
    const items = row?.querySelector("[data-thread-row-metadata]");
    expect(items).not.toBeNull();
    const clickLink = vi.spyOn(link, "click");

    fireEvent.click(items!, { metaKey: true, shiftKey: true });
    expect(row?.hasAttribute("data-sidebar-thread-selected")).toBe(true);
    expect(clickLink).not.toHaveBeenCalled();
    expect(slot.inspection.navigateCalls).toEqual([]);

    fireEvent.click(items!);
    expect(row?.hasAttribute("data-sidebar-thread-selected")).toBe(false);
    expect(clickLink).toHaveBeenCalledOnce();
  });

  it("does not route a suppressed drag click on the trailing area", () => {
    renderThreadRow({
      options: {
        ...DEFAULT_OPTIONS,
        consumeClickSuppression: vi.fn(() => true),
      },
    });
    const link = screen.getByRole("link", { name: "Open Thread" });
    const clickLink = vi.spyOn(link, "click");
    const trailing = link
      .closest("[data-sidebar-rename-row]")
      ?.querySelector("[data-sidebar-thread-trailing]");
    expect(trailing).not.toBeNull();

    fireEvent.click(trailing!);
    expect(clickLink).not.toHaveBeenCalled();
  });

  it("shows runtime work before workflow and background work", () => {
    renderThreadRow({
      thread: createThread({
        activity: activity({
          workflows: 1,
          backgroundAgents: 1,
          backgroundCommands: 1,
        }),
        runtimeStatus: "active",
      }),
    });

    expect(renderedIndicators()).toEqual(["runtime"]);
  });

  it("shows workflow before background agent and command work", () => {
    renderThreadRow({
      thread: createThread({
        activity: activity({
          workflows: 1,
          backgroundAgents: 1,
          backgroundCommands: 1,
        }),
        lastReadAt: 1,
        latestAttentionAt: 1,
      }),
    });

    expect(renderedIndicators()).toEqual(["workflow"]);
  });

  it("shows background agent work before background command work", () => {
    renderThreadRow({
      thread: createThread({
        activity: activity({ backgroundAgents: 1, backgroundCommands: 1 }),
        lastReadAt: 1,
        latestAttentionAt: 1,
      }),
    });

    expect(renderedIndicators()).toEqual(["background-agent"]);
  });

  it("shows the unread dot over background work but not over a workflow", () => {
    const background = renderThreadRow({
      thread: createThread({
        activity: activity({ backgroundAgents: 1, backgroundCommands: 1 }),
      }),
    });
    expect(renderedIndicators()).toEqual(["unread-success"]);
    background.unmount();

    renderThreadRow({
      thread: createThread({
        activity: activity({ workflows: 1, backgroundCommands: 1 }),
      }),
    });
    expect(renderedIndicators()).toEqual(["workflow"]);
  });

  it.each([
    { flag: "workflows" as const, indicator: "workflow" },
    { flag: "backgroundAgents" as const, indicator: "background-agent" },
    { flag: "backgroundCommands" as const, indicator: "background-command" },
    { flag: "planMode" as const, indicator: "plan-mode" },
  ])(
    "shows the $indicator indicator for collapsed parent rows with hidden child activity",
    ({ flag, indicator }) => {
      renderThreadRow({
        thread: createThread({ lastReadAt: 1, latestAttentionAt: 1 }),
        options: {
          kind: "parent",
          depth: 1,
          isCompact: false,
          isCollapsed: true,
          childCount: 1,
          hiddenThreads: [
            createThread({
              id: "thr_hidden_child",
              parentThreadId: "thr_test",
              activity: activity({ [flag]: 1 }),
            }),
          ],
          onToggleCollapsed: vi.fn(),
        },
      });

      expect(renderedIndicators()).toEqual([indicator]);
    },
  );

  it("shows a working draft for collapsed descendants before named work", () => {
    renderThreadRow({
      thread: createThread({ lastReadAt: 1, latestAttentionAt: 1 }),
      hiddenDraftThreadIds: ["thr_hidden_child"],
      options: {
        kind: "parent",
        depth: 1,
        isCompact: false,
        isCollapsed: true,
        childCount: 1,
        hiddenThreads: [
          createThread({
            id: "thr_hidden_child",
            parentThreadId: "thr_test",
            activity: activity({ planMode: 1 }),
          }),
        ],
        onToggleCollapsed: vi.fn(),
      },
    });

    expect(renderedIndicators()).toEqual(["working-draft"]);
  });

  it("ignores hidden child activity once the parent is expanded", () => {
    renderThreadRow({
      thread: createThread({ lastReadAt: 1, latestAttentionAt: 1 }),
      options: {
        kind: "parent",
        depth: 1,
        isCompact: false,
        isCollapsed: false,
        childCount: 1,
        hiddenThreads: [
          createThread({
            id: "thr_hidden_child",
            parentThreadId: "thr_test",
            activity: activity({ workflows: 1 }),
          }),
        ],
        onToggleCollapsed: vi.fn(),
      },
    });

    expect(renderedIndicators()).toEqual([]);
  });

  it("switches directly from working to unread success after finishing", () => {
    const thread = createThread({
      status: "active",
      runtimeStatus: "active",
      lastReadAt: 1_000,
      latestAttentionAt: 1_000,
    });
    const { rerenderThreadRow } = renderThreadRow({ thread });

    expect(renderedIndicators()).toEqual(["runtime"]);

    rerenderThreadRow({
      ...thread,
      status: "idle",
      runtimeStatus: "idle",
      latestAttentionAt: 2_000,
      isUnread: true,
    });

    expect(renderedIndicators()).toEqual(["unread-success"]);
  });

  it("edits the row title inline after a double click and commits on Enter", async () => {
    const slot = renderThreadRow({
      sdk: { threads: { update: vi.fn().mockResolvedValue({}) } },
    });

    fireEvent.doubleClick(screen.getByText("Thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    expect(input).toHaveProperty("value", "Thread");

    fireEvent.change(input, { target: { value: "Renamed thread" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(slot.inspection.sdkCalls).toEqual([
        {
          method: "threads.update",
          args: [{ threadId: "thr_test", title: "Renamed thread" }],
        },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();
    });
    expect(screen.getByText("Thread")).not.toBeNull();
  });

  it("renames inline after a fine-pointer double click on a compact viewport", async () => {
    renderThreadRow({ isCompactViewport: true });
    const link = screen.getByRole("link", { name: "Open Thread" });
    expect(fireEvent.click(link, { detail: 0 })).toBe(true);
    expect(fireEvent.click(link, { detail: 0 })).toBe(true);
    expect(fireEvent.click(link, { detail: 1 })).toBe(true);
    expect(fireEvent.click(link, { detail: 2 })).toBe(false);
    expect(
      await screen.findByRole("textbox", { name: "Thread name" }),
    ).toHaveProperty("value", "Thread");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not start a sortable drag while editing the title", async () => {
    const onPointerDown = vi.fn();
    renderThreadRow({
      options: {
        ...DEFAULT_OPTIONS,
        dragBindings: {
          attributes: {
            role: "button",
            tabIndex: 0,
            "aria-disabled": false,
            "aria-pressed": undefined,
            "aria-roledescription": "sortable",
            "aria-describedby": "thread-sortable",
          },
          disabled: false,
          isDragging: false,
          listeners: { onPointerDown },
          setActivatorNodeRef: vi.fn(),
        },
      },
    });

    fireEvent.doubleClick(screen.getByText("Thread"));
    fireEvent.pointerDown(
      await screen.findByRole("textbox", { name: "Thread name" }),
    );

    expect(onPointerDown).not.toHaveBeenCalled();
  });

  it("restores the row when a long press opens its menu and still allows deliberate dragging", async () => {
    const onDragStart = vi.fn();
    const thread = createThread();
    function DraggableThread() {
      const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
        id: thread.id,
      });
      return (
        <ThreadRowHarness
          thread={thread}
          options={{
            ...DEFAULT_OPTIONS,
            dragBindings: {
              attributes,
              listeners,
              setActivatorNodeRef: setNodeRef,
              isDragging,
              disabled: false,
            },
          }}
        />
      );
    }
    function Harness() {
      const { dndContextProps } = useSidebarReorderDnd({
        onDragStart,
        onDragEnd: vi.fn(),
        touchSensor: SidebarTouchSensor,
      });
      return (
        <CompactViewportOverrideProvider isCompactViewport>
          <DndContext {...dndContextProps}>
            <DraggableThread />
          </DndContext>
        </CompactViewportOverrideProvider>
      );
    }
    const slot = renderSlot(
      { component: Harness },
      {},
      {
        sidebarThreads: { threads: [thread], projects: [] },
      },
    );
    const link = screen.getByRole("link", { name: "Open Thread" });
    expect(link).toHaveProperty("draggable", false);
    fireEvent.pointerDown(link, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.touchStart(link, { touches: [{ clientX: 10, clientY: 10 }] });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 550)));
    expect(
      slot.container.querySelector("[data-sidebar-touch-armed=true]"),
    ).not.toBeNull();
    fireEvent.contextMenu(link);
    expect(await screen.findByRole("menu")).not.toBeNull();
    expect(
      slot.container.querySelector("[data-sidebar-touch-armed-chip]"),
    ).toBeNull();
    expect(onDragStart).not.toHaveBeenCalled();
    fireEvent.touchMove(link, { touches: [{ clientX: 26, clientY: 10 }] });
    await waitFor(() => expect(onDragStart).toHaveBeenCalledTimes(1));
    expect(
      screen
        .getByTestId("bb-thread-actions-context-menu")
        .getAttribute("data-dragging"),
    ).toBe("true");
    fireEvent.touchEnd(link, { touches: [] });
  });

  it("suppresses the click that follows a drag and drops the suppression afterwards", () => {
    const consumeClickSuppression = vi
      .fn<() => boolean>()
      .mockReturnValueOnce(true)
      .mockReturnValue(false);
    const slot = renderThreadRow({
      options: { ...DEFAULT_OPTIONS, consumeClickSuppression },
    });
    const link = screen.getByRole("link", { name: "Open Thread" });

    const row = link.closest("[data-sidebar-rename-row]");

    expect(fireEvent.click(link)).toBe(false);
    expect(row?.hasAttribute("data-sidebar-thread-selected")).toBe(false);
    expect(fireEvent.click(link, { metaKey: true, shiftKey: true })).toBe(
      false,
    );
    expect(consumeClickSuppression).toHaveBeenCalledTimes(2);
    expect(row?.hasAttribute("data-sidebar-thread-selected")).toBe(true);
    expect(slot.inspection.navigateCalls).toEqual([]);
  });

  it("starts a rename from a second click after the row remounts", async () => {
    const thread = createThread();
    const { rerenderThreadRow } = renderThreadRow({ thread });
    const link = screen.getByRole("link", { name: "Open Thread" });

    fireEvent.click(link, { detail: 1 });
    rerenderThreadRow(thread);
    fireEvent.click(screen.getByRole("link", { name: "Open Thread" }), {
      detail: 1,
    });

    expect(
      await screen.findByRole("textbox", { name: "Thread name" }),
    ).toHaveProperty("value", "Thread");
  });

  it("bolds an unread title and leaves a read one at normal weight", () => {
    renderThreadRow({
      thread: createThread({ lastReadAt: 1, latestAttentionAt: 2 }),
    });
    const unreadTitle = document.querySelector(".bb-thread-title");
    expect(unreadTitle?.hasAttribute("data-unread")).toBe(true);
    expect(Array.from(unreadTitle?.classList ?? [])).toContain("font-semibold");

    cleanup();
    renderThreadRow({
      thread: createThread({ lastReadAt: 2, latestAttentionAt: 2 }),
    });
    const readTitle = document.querySelector(".bb-thread-title");
    expect(readTitle?.hasAttribute("data-unread")).toBe(false);
    expect(Array.from(readTitle?.classList ?? [])).not.toContain(
      "font-semibold",
    );
  });

  it("keeps an unread reply visible under a running plugin status", () => {
    renderThreadRow({
      pluginStatus: {
        icon: "AiContentGenerator01",
        label: "Plugin running a job",
        tone: "running",
      },
      thread: createThread({ lastReadAt: 1, latestAttentionAt: 2 }),
    });

    expect(statusGlyph().getAttribute("data-row-status")).toBe(
      "Plugin running a job",
    );
    expect(statusGlyph().hasAttribute("data-unread")).toBe(true);
    expect(
      document.querySelector(".bb-thread-title")?.hasAttribute("data-unread"),
    ).toBe(true);
  });

  it("keeps an unread parent visible while a collapsed child runs", () => {
    renderThreadRow({
      options: {
        kind: "parent",
        depth: 1,
        isCompact: false,
        isCollapsed: true,
        childCount: 1,
        hiddenThreads: [
          createThread({
            id: "thr_running_child",
            parentThreadId: "thr_test",
            status: "active",
            runtimeStatus: "active",
          }),
        ],
        onToggleCollapsed: vi.fn(),
      },
      thread: createThread({ lastReadAt: 1, latestAttentionAt: 2 }),
    });

    expect(renderedIndicators()).toEqual(["runtime"]);
    expect(statusGlyph().hasAttribute("data-unread")).toBe(true);
    expect(
      document.querySelector(".bb-thread-title")?.hasAttribute("data-unread"),
    ).toBe(true);
  });

  it("does not mark a running read thread as unread", () => {
    renderThreadRow({
      thread: createThread({
        status: "active",
        runtimeStatus: "active",
        lastReadAt: 2,
        latestAttentionAt: 2,
      }),
    });

    expect(renderedIndicators()).toEqual(["runtime"]);
    expect(statusGlyph().hasAttribute("data-unread")).toBe(false);
    expect(
      document.querySelector(".bb-thread-title")?.hasAttribute("data-unread"),
    ).toBe(false);
  });
});
