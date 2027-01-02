// @vitest-environment jsdom

import {
  loadPluginApp,
  type RenderSlotOptions,
  renderSlot,
} from "@get-bb/plugin/bb-only/testing/app";
import {
  act,
  waitFor,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import { makePluginProject, makeSidebarThread } from "./app/model/fixtures.js";
import {
  resetPreferencesSyncForTest,
  setPreferencesMirrorStorageForTest,
} from "./app/preferences/preferences-sync.js";
import {
  defaultPreferences,
  type PreferenceValues,
} from "./shared/preferences.js";

let values = defaultPreferences();
const call = vi.fn(async (_pluginId: string, method: string) => {
  if (method !== "svc.thread-list.layout.current") throw Error(method);
  return { preferences: values };
});
const app = await loadPluginApp(() => import("./app"), {
  pluginId: "thread-list",
  without: ["navigation/header"],
  remote: { signal: new AbortController().signal, call },
});
const registration = app.threadLists[0];
if (!registration) throw new Error("thread-list slot not registered");

const PERSONAL_PROJECT_ID = "proj_personal";

const PROJECTS = [
  makePluginProject({
    id: PERSONAL_PROJECT_ID,
    name: "Personal",
    isPersonal: true,
  }),
  makePluginProject({ id: "proj_app", name: "App" }),
  makePluginProject({ id: "proj_web", name: "Web" }),
];

const SECTIONS = [
  { id: "sec_later", name: "Later", createdAt: 1, updatedAt: 1 },
  { id: "sec_review", name: "Review", createdAt: 2, updatedAt: 2 },
];

const THREADS = [
  makeSidebarThread({
    id: "thr_pinned",
    projectId: "proj_app",
    title: "Pinned thread",
    isPinned: true,
    pinnedAt: 10,
    pinSortKey: "a",
    createdAt: 10,
    updatedAt: 10,
    latestAttentionAt: 10,
  }),
  makeSidebarThread({
    id: "thr_parent",
    projectId: "proj_app",
    title: "Parent thread",
    createdAt: 8,
    updatedAt: 8,
    latestAttentionAt: 8,
  }),
  makeSidebarThread({
    id: "thr_child",
    projectId: "proj_app",
    title: "Child thread",
    parentThreadId: "thr_parent",
    createdAt: 7,
    updatedAt: 7,
    latestAttentionAt: 7,
  }),
  makeSidebarThread({
    id: "thr_later",
    projectId: "proj_web",
    title: "Later thread",
    sectionId: "sec_later",
    createdAt: 6,
    updatedAt: 6,
    latestAttentionAt: 6,
    host: {
      id: "host_laptop",
      name: "Laptop",
      icon: "machine:unknown",
    },
    environment: {
      id: "env_web",
      name: null,
      branchName: "main",
      path: null,
      providerId: null,
      isWorktree: false,
      workspaceDisplayKind: "other",
    },
  }),
  makeSidebarThread({
    id: "thr_personal",
    projectId: PERSONAL_PROJECT_ID,
    title: "Personal thread",
    createdAt: 5,
    updatedAt: 5,
    latestAttentionAt: 5,
  }),
];

const scrollElement = document.createElement("div");
scrollElement.scrollTo = vi.fn();
document.body.append(scrollElement);

function props(): PluginThreadListProps {
  return {
    activeThreadId: null,
    activeProjectId: null,
    isCompactViewport: false,
    experimental_scrollElement: scrollElement,
    onNavigate: vi.fn(),
  };
}

function renderList(
  preferences: Partial<PreferenceValues>,
  options: RenderSlotOptions = {},
) {
  values = { ...defaultPreferences(), ...preferences };
  return renderSlot(registration, props(), {
    sidebarThreads: {
      projects: PROJECTS,
      sections: SECTIONS,
      threads: THREADS,
    },
    ...options,
  });
}

function sectionHeaders(): string[] {
  return Array.from(
    document.querySelectorAll(
      '[data-sidebar-sticky-tier="label"] [title]:not([title="Archived"])',
    ),
    (element) => element.getAttribute("title") ?? "",
  );
}

function threadIds(): string[] {
  return Array.from(
    document.querySelectorAll("[data-sidebar-thread-id]"),
    (element) => element.getAttribute("data-sidebar-thread-id") ?? "",
  );
}

afterEach(() => {
  cleanup();
  call.mockClear();
  resetPreferencesSyncForTest();
  setPreferencesMirrorStorageForTest(undefined);
});

describe("thread-list plugin", () => {
  it("moves the archive shortcut into More through Customize list and can restore it", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList({ threadLifecycles: ["active", "archived"] });
    const toggleArchived = async () => {
      fireEvent.pointerDown(
        await screen.findByRole("button", { name: "Threads actions" }),
        { button: 0 },
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Customize list" }),
      );
      const checkbox = await screen.findByRole("checkbox", {
        name: "Show Archived in sidebar",
      });
      expect(
        screen.queryByRole("button", { name: "Reorder Archived" }),
      ).toBeNull();
      fireEvent.click(checkbox);
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
    };
    await toggleArchived();
    expect(screen.queryByRole("button", { name: "Archived" })).toBeNull();
    fireEvent.keyDown(
      await screen.findByRole("button", { name: "More sections" }),
      { key: "Enter" },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archived" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Back to threads" }),
    );
    await toggleArchived();
    expect(
      await screen.findByRole("button", { name: "Archived" }),
    ).toBeDefined();
  });

  it.each([false, true])(
    "groups archived threads by date and toggles descendants with read grouping set to %s",
    async (groupByReadStatus) => {
      setPreferencesMirrorStorageForTest(null);
      const now = new Date();
      const yesterday = new Date(now);
      yesterday.setDate(now.getDate() - 1);
      renderList(
        { showArchived: true, groupByReadStatus },
        {
          sidebarThreads: {
            projects: PROJECTS,
            sections: [],
            threads: [
              makeSidebarThread({
                id: "thr_yesterday",
                projectId: "proj_app",
                title: "Yesterday thread",
                archivedAt: yesterday.getTime(),
              }),
              makeSidebarThread({
                id: "thr_child",
                projectId: "proj_app",
                title: "Child",
                parentThreadId: "thr_today",
                archivedAt: yesterday.getTime(),
              }),
              makeSidebarThread({
                id: "thr_grandchild",
                projectId: "proj_app",
                title: "Grandchild",
                parentThreadId: "thr_child",
                archivedAt: yesterday.getTime(),
              }),
              makeSidebarThread({
                id: "thr_today",
                projectId: "proj_app",
                title: "Today thread",
                archivedAt: now.getTime(),
              }),
            ],
          },
        },
      );
      const section = await screen.findByTestId("sidebar-archived-section");
      await within(section).findByText("Today thread");
      expect(
        within(section)
          .getAllByRole("heading")
          .map((h) => h.textContent),
      ).toEqual(["Archived", "Today", "Yesterday"]);
      expect(threadIds()).toEqual(["thr_today", "thr_yesterday"]);
      fireEvent.click(
        within(section).getByRole("button", {
          name: "Expand Today thread threads",
        }),
      );
      expect(threadIds()).toEqual(["thr_today", "thr_child", "thr_yesterday"]);
      fireEvent.click(
        within(section).getByRole("button", { name: "Expand Child threads" }),
      );
      expect(threadIds()).toEqual([
        "thr_today",
        "thr_child",
        "thr_grandchild",
        "thr_yesterday",
      ]);
      expect(
        section.querySelector('[data-sidebar-sticky-tier="parent"]'),
      ).toBeNull();
      fireEvent.click(
        within(section).getByRole("button", {
          name: "Collapse Today thread threads",
        }),
      );
      expect(threadIds()).toEqual(["thr_today", "thr_yesterday"]);
      fireEvent.click(
        within(section).getByRole("button", {
          name: "Expand Today thread threads",
        }),
      );
      expect(threadIds()).toContain("thr_child");
      fireEvent.click(
        within(section).getByRole("button", { name: "Back to threads" }),
      );
      fireEvent.click(await screen.findByRole("button", { name: "Archived" }));
      await screen.findByText("Today thread");
      expect(threadIds()).toEqual(["thr_today", "thr_yesterday"]);
    },
  );

  it("hides a standalone child in the archive but keeps it in filtered lists", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList(
      { showArchived: true, threadLifecycles: ["archived"] },
      {
        sidebarThreads: {
          projects: PROJECTS,
          sections: [],
          threads: [
            makeSidebarThread({
              id: "thr_child",
              parentThreadId: "thr_elsewhere",
              projectId: "proj_app",
              title: "Child task",
              archivedAt: 1,
            }),
          ],
        },
      },
    );
    const archive = await screen.findByTestId("sidebar-archived-section");
    expect(within(archive).queryByText("Child task")).toBeNull();
    expect(within(archive).queryByRole("heading", { level: 3 })).toBeNull();
    expect(threadIds()).toEqual([]);
    fireEvent.click(
      within(archive).getByRole("button", { name: "Back to threads" }),
    );
    expect(threadIds()).toEqual(["thr_child"]);
  });

  it("replaces the list with the archive and restores active threads and scroll position on back", async () => {
    setPreferencesMirrorStorageForTest(null);
    const fetchNextPage = vi.fn(async () => {});
    renderList(
      {},
      {
        sidebarThreads: {
          projects: PROJECTS,
          sections: [],
          threads: [
            makeSidebarThread({
              id: "thr_old",
              projectId: "proj_app",
              title: "Archived first",
              archivedAt: 10,
              createdAt: 9,
            }),
            makeSidebarThread({
              id: "thr_new",
              projectId: "proj_web",
              title: "Archived last",
              archivedAt: 20,
              createdAt: 1,
            }),
          ],
          archived: {
            status: "ready",
            hasNextPage: true,
            isFetchingNextPage: false,
            isFetchNextPageError: false,
            fetchNextPage,
          },
        },
      },
    );
    const toggle = await screen.findByRole("button", { name: "Archived" });
    expect(screen.queryByTestId("sidebar-archived-section")).toBeNull();
    expect(sectionHeaders()).toContain("Threads");
    vi.mocked(scrollElement.scrollTo).mockClear();
    scrollElement.scrollTop = 128;
    fireEvent.click(toggle);
    const section = await screen.findByTestId("sidebar-archived-section");
    expect(scrollElement.scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: 0 }),
    );
    expect(sectionHeaders()).not.toContain("Threads");
    await within(section).findByText("Archived last");
    expect(
      Array.from(section.querySelectorAll("[data-sidebar-thread-id]"), (row) =>
        row.getAttribute("data-sidebar-thread-id"),
      ),
    ).toEqual(["thr_new", "thr_old"]);
    fireEvent.click(
      within(section).getByRole("button", {
        name: "Show more archived threads",
      }),
    );
    expect(fetchNextPage).toHaveBeenCalledTimes(1);

    fireEvent.click(
      within(section).getByRole("button", { name: "Back to threads" }),
    );
    expect(screen.queryByTestId("sidebar-archived-section")).toBeNull();
    expect(sectionHeaders()).toContain("Threads");
    expect(scrollElement.scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 128 }),
    );
    scrollElement.scrollTop = 0;
  });

  it.each([false, true])(
    "offers Load more in Custom without replacing pinned rows (mobile: %s)",
    async (mobile) => {
      const fetchNextPage = vi.fn(async () => {});
      values = defaultPreferences();
      const input = props();
      renderSlot(
        registration,
        { ...input, isCompactViewport: mobile },
        {
          sidebarThreads: {
            projects: PROJECTS,
            sections: SECTIONS,
            threads: THREADS,
            page: {
              hasNextPage: true,
              isFetchingNextPage: false,
              isFetchNextPageError: false,
              fetchNextPage,
            },
          },
        },
      );
      const button = await screen.findByRole("button", {
        name: "Load more threads",
      });
      expect(screen.getByText("Pinned thread")).toBeTruthy();
      expect(fetchNextPage).not.toHaveBeenCalled();
      fireEvent.click(button);
      expect(fetchNextPage).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["empty", true],
    ["empty", false],
    ["hidden", false],
    ["pinned", false],
  ] as const)(
    "with only %s threads, shows the project group when showEmptyProjects is %s",
    async (kind, showEmptyProjects) => {
      setPreferencesMirrorStorageForTest(null);
      renderList(
        { organizationMode: "project", showEmptyProjects },
        {
          sidebarThreads: {
            projects: PROJECTS,
            sections: [],
            threads: [
              ...THREADS.filter((thread) => thread.projectId === "proj_app"),
              ...(kind === "empty"
                ? []
                : [
                    makeSidebarThread({
                      id: "thr_web_only",
                      projectId: "proj_web",
                      title: "Web only",
                      isHidden: kind === "hidden",
                      isPinned: kind === "pinned",
                      pinnedAt: kind === "pinned" ? 10 : null,
                    }),
                  ]),
            ],
          },
        },
      );
      await screen.findByText("Parent thread");
      expect(sectionHeaders()).toContain("App");
      expect(sectionHeaders().includes("Web")).toBe(showEmptyProjects);
    },
  );

  it("renders pinned, custom sections, and loose threads in chronological mode", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList({ organizationMode: "chronological" });

    await screen.findByText("Pinned thread");
    expect(call.mock.calls.map(([id, method]) => [id, method])).toEqual([
      ["thread-list", "svc.thread-list.layout.current"],
    ]);
    expect(sectionHeaders()).toEqual(["Pinned", "Later", "Review", "Threads"]);
    expect(threadIds()).toEqual([
      "thr_pinned",
      "thr_later",
      "thr_parent",
      "thr_child",
      "thr_personal",
    ]);
    expect(
      screen.getByRole("button", { name: "Collapse Parent thread threads" }),
    ).not.toBeNull();
  });

  it("groups pinned worktree roots when environment grouping is enabled", async () => {
    setPreferencesMirrorStorageForTest(null);
    const environment = {
      id: "env_review",
      name: "Reviewer worktree group",
      branchName: "review",
      path: null,
      providerId: null,
      isWorktree: true,
      workspaceDisplayKind: "managed-worktree" as const,
    };
    const pinnedWorktreeThreads = [
      makeSidebarThread({
        id: "thr_worktree_a",
        projectId: "proj_app",
        title: "Worktree root A",
        pinnedAt: 20,
        pinSortKey: "a",
        environment,
      }),
      makeSidebarThread({
        id: "thr_worktree_b",
        projectId: "proj_app",
        title: "Worktree root B",
        pinnedAt: 19,
        pinSortKey: "b",
        environment,
      }),
    ];
    renderList(
      {
        organizationMode: "chronological",
        environmentGrouping: true,
      },
      {
        sidebarThreads: {
          projects: PROJECTS,
          sections: SECTIONS,
          threads: [...THREADS, ...pinnedWorktreeThreads],
        },
      },
    );

    const environmentGroup = (
      await screen.findByText("Reviewer worktree group")
    ).closest("[data-sidebar-sticky-group]");
    expect(environmentGroup).not.toBeNull();
    expect(
      within(environmentGroup as HTMLElement).getByText("Worktree root A"),
    ).not.toBeNull();
    expect(
      within(environmentGroup as HTMLElement).getByText("Worktree root B"),
    ).not.toBeNull();
  });

  it("groups threads by machine in machine mode", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList({ organizationMode: "machine" });

    await screen.findByText("Pinned thread");
    expect(sectionHeaders()).toEqual(["Pinned", "Laptop", "No machine"]);
    const laptop = screen
      .getByTitle("Laptop")
      .closest("[data-sidebar-sticky-group]");
    expect(laptop).not.toBeNull();
    expect(
      within(laptop as HTMLElement).getByText("Later thread"),
    ).not.toBeNull();
    const noMachine = screen
      .getByTitle("No machine")
      .closest("[data-sidebar-sticky-group]");
    expect(
      within(noMachine as HTMLElement).getByText("Personal thread"),
    ).not.toBeNull();
  });

  it.each([
    ["plain click", {}, {}],
    ["Ctrl-click", { ctrlKey: true }, { split: true }],
  ])(
    "targets the machine without overriding the composer project: %s",
    async (_name, modifiers, split) => {
      setPreferencesMirrorStorageForTest(null);
      const { inspection } = renderList({ organizationMode: "machine" });

      fireEvent.click(
        await screen.findByRole("button", { name: "New thread in Laptop" }),
        modifiers,
      );

      expect(inspection.navigateCalls).toContainEqual({
        method: "toCompose",
        options: {
          hostId: "host_laptop",
          placement: { sectionId: null, pinned: false },
          focusPrompt: true,
          ...split,
        },
      });
    },
  );

  it("shows a machine section before it has any threads", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList(
      { organizationMode: "machine" },
      {
        sidebarThreads: {
          projects: PROJECTS,
          sections: SECTIONS,
          threads: THREADS,
          hosts: [
            { id: "host_laptop", name: "Laptop" },
            { id: "host_empty", name: "Studio Mac" },
          ],
        },
      },
    );

    await screen.findByText("Pinned thread");
    expect(sectionHeaders()).toEqual([
      "Pinned",
      "Laptop",
      "Studio Mac",
      "No machine",
    ]);
  });

  it("groups threads by project in project mode", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList({ organizationMode: "project" });

    await screen.findByText("Pinned thread");
    expect(sectionHeaders()).toEqual(["Pinned", "App", "Web", "Threads"]);
    const appGroup = screen
      .getByTitle("App")
      .closest("[data-sidebar-sticky-group]") as HTMLElement;
    expect(within(appGroup).getByText("Parent thread")).not.toBeNull();
    expect(within(appGroup).getByText("Child thread")).not.toBeNull();
    const webGroup = screen
      .getByTitle("Web")
      .closest("[data-sidebar-sticky-group]") as HTMLElement;
    expect(within(webGroup).getByText("Later thread")).not.toBeNull();
    const threadsGroup = screen
      .getByTitle("Threads")
      .closest("[data-sidebar-sticky-group]") as HTMLElement;
    expect(within(threadsGroup).getByText("Personal thread")).not.toBeNull();
  });

  it("keys its slot and preferences mirror by its own plugin id", async () => {
    window.localStorage.clear();
    expect(registration.id).toBe("thread-list");
    renderList({ organizationMode: "machine" }, { pluginId: "thread-list" });

    await screen.findByText("Pinned thread");
    expect(
      JSON.parse(
        window.localStorage.getItem("bb.thread-list.preferences.v1") ?? "{}",
      ).organizationMode,
    ).toBe("machine");
    window.localStorage.clear();
  });

  it.each([true, false])(
    "renders personal rows once with standard projects: %s",
    async (includeStandardProjects) => {
      setPreferencesMirrorStorageForTest(null);
      renderList(
        { organizationMode: "project" },
        {
          sidebarThreads: {
            projects: includeStandardProjects
              ? PROJECTS
              : PROJECTS.filter((project) => project.isPersonal),
            sections: [],
            threads: THREADS.filter(
              (thread) => thread.projectId === PERSONAL_PROJECT_ID,
            ),
          },
        },
      );

      await screen.findByTitle("Threads");
      expect(threadIds()).toEqual(["thr_personal"]);
      expect(sectionHeaders()).toEqual(
        includeStandardProjects ? ["App", "Web", "Threads"] : ["Threads"],
      );
    },
  );
});
