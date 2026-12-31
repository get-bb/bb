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
  it.each([false, true])(
    "toggles archived descendants with read grouping set to %s",
    async (groupByReadStatus) => {
      setPreferencesMirrorStorageForTest(null);
      renderList(
        { groupByReadStatus },
        {
          sidebarThreads: {
            projects: [],
            sections: [],
            threads: [
              makeSidebarThread({
                id: "thr_root",
                title: "Root",
                archivedAt: 2,
              }),
              makeSidebarThread({
                id: "thr_leaf",
                title: "Leaf",
                parentThreadId: "thr_root",
                archivedAt: 1,
              }),
            ],
          },
        },
      );
      const section = within(
        await screen.findByTestId("sidebar-archived-section"),
      );
      fireEvent.click(
        section.getByRole("button", { name: "Expand Archived section" }),
      );
      await section.findByText("Leaf");
      fireEvent.click(
        section.getByRole("button", { name: "Collapse Root threads" }),
      );
      expect(threadIds()).toEqual(["thr_root"]);
      fireEvent.click(
        section.getByRole("button", { name: "Expand Root threads" }),
      );
      expect(threadIds()).toEqual(["thr_root", "thr_leaf"]);
    },
  );

  it("shows ten archived threads at first and reveals more in the same list", async () => {
    setPreferencesMirrorStorageForTest(null);
    renderList(
      {},
      {
        sidebarThreads: {
          projects: PROJECTS,
          sections: [],
          threads: Array.from({ length: 12 }, (_, index) =>
            makeSidebarThread({
              id: `thr_${index}`,
              projectId: "proj_app",
              title: `Archived ${index}`,
              archivedAt: index + 1,
            }),
          ),
        },
      },
    );
    const section = await screen.findByTestId("sidebar-archived-section");
    fireEvent.click(
      within(section).getByRole("button", { name: "Expand Archived section" }),
    );
    await within(section).findByText("Archived 11");
    const rows = () => section.querySelectorAll("[data-sidebar-thread-id]");
    expect(rows()).toHaveLength(10);
    const showMore = within(section).getByRole("button", {
      name: "Show more archived threads",
    });
    fireEvent.click(showMore);
    expect(rows()).toHaveLength(12);
    expect(showMore.isConnected).toBe(false);
  });

  it("lists archived threads in a section that starts closed, latest first", async () => {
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
    const section = await screen.findByTestId("sidebar-archived-section");
    const toggle = within(section).getByRole("button", {
      name: "Expand Archived section",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(section).queryByText("Archived last")).toBeNull();

    fireEvent.click(toggle);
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

    fireEvent.click(toggle);
    expect(within(section).queryByText("Archived last")).toBeNull();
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

  it("opens the composer on the machine named by its section", async () => {
    setPreferencesMirrorStorageForTest(null);
    const { inspection } = renderList({ organizationMode: "machine" });

    fireEvent.click(
      await screen.findByRole("button", { name: "New thread in Laptop" }),
    );

    expect(inspection.navigateCalls).toContainEqual({
      method: "toCompose",
      options: {
        projectId: PERSONAL_PROJECT_ID,
        hostId: "host_laptop",
        placement: { sectionId: null, pinned: false },
        focusPrompt: true,
      },
    });
  });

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
