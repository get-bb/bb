import { describe, expect, it } from "vitest";
import {
  buildSectionThreadList,
  buildProjectThreadGroups,
  compareByCreatedAtDescending,
  compareStandardThreads,
  createSidebarProjectIdResolver,
  resolveSidebarProjectId,
  type ProjectThreadItem,
  type ProjectThreadNode,
  type ThreadComparator,
} from "./project-thread-groups.js";
import {
  makeSidebarEnvironment,
  makeSidebarThread,
  type SidebarThreadOverrides,
} from "./fixtures.js";
import type { SidebarThread } from "./sidebar-thread.js";

type TreeSummary =
  | string
  | { id: string; children: TreeSummary[] }
  | { env: string; threads: TreeSummary[] }
  | { section: string; name: string; items: TreeSummary[] };

function getItemAlphaLabel(item: ProjectThreadItem): string {
  switch (item.kind) {
    case "section":
      return item.group.name;
    case "thread":
      return item.node.thread.title ?? item.node.thread.titleFallback ?? "";
    case "environment":
      return (
        item.group.nodes[0]?.thread.title ??
        item.group.nodes[0]?.thread.titleFallback ??
        ""
      );
  }
}

const compareAlphaDescending = ((left, right) =>
  (right.title ?? right.titleFallback ?? "").localeCompare(
    left.title ?? left.titleFallback ?? "",
  )) as ThreadComparator;
compareAlphaDescending.compareItems = (left, right) =>
  getItemAlphaLabel(right).localeCompare(getItemAlphaLabel(left));

function createThread(overrides: SidebarThreadOverrides = {}): SidebarThread {
  return makeSidebarThread({
    id: "thr_1",
    projectId: "proj_1",
    title: "Thread",
    titleFallback: "Thread",
    lastReadAt: 0,
    latestAttentionAt: 2,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  });
}

function summarizeNode(node: ProjectThreadNode): TreeSummary {
  if (node.children.length === 0) {
    return node.thread.id;
  }

  return {
    id: node.thread.id,
    children: summarizeItems(node.children),
  };
}

function summarizeItems(items: readonly ProjectThreadItem[]): TreeSummary[] {
  return items.map((item) => {
    switch (item.kind) {
      case "thread":
        return summarizeNode(item.node);
      case "environment":
        return {
          env: item.group.environmentId,
          threads: item.group.nodes.map(summarizeNode),
        };
      case "section":
        return {
          section: item.group.key,
          name: item.group.name,
          items: summarizeItems(item.group.items),
        };
    }
  });
}

function findNode(
  items: readonly ProjectThreadItem[],
  threadId: string,
): ProjectThreadNode | null {
  for (const item of items) {
    if (item.kind === "section") {
      const sectionNode = findNode(item.group.items, threadId);
      if (sectionNode) {
        return sectionNode;
      }
      continue;
    }
    const nodes = item.kind === "thread" ? [item.node] : item.group.nodes;
    for (const node of nodes) {
      if (node.thread.id === threadId) {
        return node;
      }
      const childNode = findNode(node.children, threadId);
      if (childNode) {
        return childNode;
      }
    }
  }

  return null;
}

describe("buildProjectThreadGroups", () => {
  it("orders completed children and grandchildren by status activity without moving roots", () => {
    const threads = [
      createThread({ id: "parent", createdAt: 1, latestAttentionAt: 10 }),
      createThread({ id: "other-root", createdAt: 2, latestAttentionAt: 20 }),
      createThread({
        id: "older-child",
        parentThreadId: "parent",
        createdAt: 3,
        latestAttentionAt: 3,
        experimental_statusChangedAt: 50,
      }),
      createThread({
        id: "newer-child",
        parentThreadId: "parent",
        createdAt: 4,
        latestAttentionAt: 4,
        experimental_statusChangedAt: 40,
        updatedAt: 100,
        lastReadAt: 100,
      }),
      createThread({
        id: "older-grandchild",
        parentThreadId: "older-child",
        createdAt: 5,
        latestAttentionAt: 5,
        experimental_statusChangedAt: 70,
      }),
      createThread({
        id: "newer-grandchild",
        parentThreadId: "older-child",
        createdAt: 6,
        latestAttentionAt: 6,
        experimental_statusChangedAt: 60,
      }),
    ];

    expect(summarizeItems(buildProjectThreadGroups(threads))).toEqual([
      "other-root",
      {
        id: "parent",
        children: [
          {
            id: "older-child",
            children: ["older-grandchild", "newer-grandchild"],
          },
          "newer-child",
        ],
      },
    ]);
    expect(
      summarizeItems(
        buildProjectThreadGroups(threads, compareByCreatedAtDescending),
      ),
    ).toEqual([
      "other-root",
      {
        id: "parent",
        children: [
          "newer-child",
          {
            id: "older-child",
            children: ["newer-grandchild", "older-grandchild"],
          },
        ],
      },
    ]);
  });

  it("preserves active-first ordering, attention, and deterministic activity ties", () => {
    const children = [
      createThread({
        id: "active-older",
        status: "active",
        createdAt: 1,
        experimental_statusChangedAt: 90,
      }),
      createThread({
        id: "active-newer",
        status: "active",
        createdAt: 2,
        experimental_statusChangedAt: 80,
      }),
      createThread({
        id: "attention",
        status: "error",
        latestAttentionAt: 100,
        experimental_statusChangedAt: 30,
      }),
      createThread({
        id: "idle-a",
        createdAt: 4,
        experimental_statusChangedAt: 70,
      }),
      createThread({
        id: "idle-b",
        createdAt: 4,
        experimental_statusChangedAt: 70,
      }),
      createThread({
        id: "idle-older",
        createdAt: 3,
        experimental_statusChangedAt: 70,
      }),
      createThread({
        id: "legacy",
        latestAttentionAt: 60,
        experimental_statusChangedAt: 0,
      }),
    ].map((thread) => ({ ...thread, parentThreadId: "parent" }));

    expect(
      summarizeItems(
        buildProjectThreadGroups([
          createThread({ id: "parent" }),
          ...children.reverse(),
        ]),
      ),
    ).toEqual([
      {
        id: "parent",
        children: [
          "active-newer",
          "active-older",
          "attention",
          "idle-a",
          "idle-b",
          "idle-older",
          "legacy",
        ],
      },
    ]);
    expect(
      compareStandardThreads(
        createThread({
          id: "root-older",
          latestAttentionAt: 10,
          experimental_statusChangedAt: 100,
        }),
        createThread({
          id: "root-newer",
          latestAttentionAt: 20,
          experimental_statusChangedAt: 50,
        }),
      ),
    ).toBeGreaterThan(0);
  });

  it("nests threads recursively from parentThreadId regardless of thread type", () => {
    const rootItems = buildProjectThreadGroups([
      createThread({
        id: "manager-root",
        createdAt: 10,
      }),
      createThread({
        id: "standard-child",
        parentThreadId: "manager-root",
        createdAt: 20,
      }),
      createThread({
        id: "standard-grandchild",
        parentThreadId: "standard-child",
        createdAt: 30,
      }),
      createThread({
        id: "manager-grandchild",
        parentThreadId: "standard-grandchild",
        createdAt: 40,
      }),
    ]);

    expect(summarizeItems(rootItems)).toEqual([
      {
        id: "manager-root",
        children: [
          {
            id: "standard-child",
            children: [
              {
                id: "standard-grandchild",
                children: ["manager-grandchild"],
              },
            ],
          },
        ],
      },
    ]);
    expect(findNode(rootItems, "manager-grandchild")?.depth).toBe(3);
  });

  it("renders forks and visible children of hidden side chats as roots", () => {
    const rootItems = buildProjectThreadGroups([
      createThread({
        id: "thr_parent",
        createdAt: 10,
        latestAttentionAt: 30,
      }),
      createThread({
        id: "thr_fork",
        sourceThreadId: "thr_parent",
        originKind: "fork",
        createdAt: 20,
        latestAttentionAt: 20,
      }),
      createThread({
        id: "thr_sidechat",
        sourceThreadId: "thr_parent",
        isHidden: true,
        createdAt: 30,
        latestAttentionAt: 40,
      }),
      createThread({
        id: "thr_sidechat_child",
        parentThreadId: "thr_sidechat",
        createdAt: 40,
        latestAttentionAt: 50,
      }),
    ]);

    expect(summarizeItems(rootItems)).toEqual([
      "thr_sidechat_child",
      "thr_parent",
      "thr_fork",
    ]);
    expect(findNode(rootItems, "thr_sidechat_child")?.depth).toBe(0);
    expect(findNode(rootItems, "thr_parent")?.children).toEqual([]);
    expect(findNode(rootItems, "thr_fork")?.depth).toBe(0);
    expect(findNode(rootItems, "thr_sidechat")).toBeNull();
  });

  it("orders orphaned children as project roots by attention", () => {
    const rootItems = buildProjectThreadGroups([
      createThread({
        id: "orphan-child",
        parentThreadId: "missing-parent",
        createdAt: 20,
        latestAttentionAt: 5,
        experimental_statusChangedAt: 40,
      }),
      createThread({
        id: "root-thread",
        createdAt: 10,
        latestAttentionAt: 10,
      }),
    ]);

    expect(summarizeItems(rootItems)).toEqual(["root-thread", "orphan-child"]);
  });

  it("cuts cycles without duplicating or dropping every cycle member", () => {
    const rootItems = buildProjectThreadGroups([
      createThread({
        id: "cycle-a",
        parentThreadId: "cycle-b",
        createdAt: 10,
      }),
      createThread({
        id: "cycle-b",
        parentThreadId: "cycle-a",
        createdAt: 20,
      }),
    ]);

    expect(summarizeItems(rootItems)).toEqual([
      {
        id: "cycle-a",
        children: ["cycle-b"],
      },
    ]);
  });

  it("groups a checkout provider's threads when its directory is a linked worktree", () => {
    const rootItems = buildProjectThreadGroups([
      createThread({
        id: "checkout-a",
        environment: makeSidebarEnvironment({
          id: "env_checkout",
          providerId: "project-checkout",
          isWorktree: true,
        }),
        createdAt: 10,
      }),
      createThread({
        id: "checkout-b",
        environment: makeSidebarEnvironment({
          id: "env_checkout",
          providerId: "project-checkout",
          isWorktree: true,
        }),
        createdAt: 20,
      }),
    ]);

    expect(summarizeItems(rootItems)).toEqual([
      { env: "env_checkout", threads: ["checkout-b", "checkout-a"] },
    ]);
    const [group] = rootItems;
    expect(
      group.kind === "environment" && group.group.environmentProviderId,
    ).toBe("project-checkout");
  });

  it("leaves threads sharing the project's own checkout loose", () => {
    const rootItems = buildProjectThreadGroups([
      createThread({
        id: "checkout-a",
        environment: makeSidebarEnvironment({
          id: "env_checkout",
          providerId: "project-checkout",
          isWorktree: false,
        }),
        createdAt: 10,
      }),
      createThread({
        id: "checkout-b",
        environment: makeSidebarEnvironment({
          id: "env_checkout",
          providerId: "project-checkout",
          isWorktree: false,
        }),
        createdAt: 20,
      }),
    ]);

    expect(summarizeItems(rootItems)).toEqual(["checkout-b", "checkout-a"]);
  });

  it("leaves a single thread on an environment ungrouped", () => {
    const rootItems = buildProjectThreadGroups([
      createThread({
        id: "only-a",
        environment: makeSidebarEnvironment({
          id: "env_only",
          providerId: null,
        }),
        createdAt: 10,
      }),
      createThread({
        id: "only-b",
        environment: makeSidebarEnvironment({
          id: "env_other",
          providerId: "git-worktree",
          isWorktree: true,
        }),
        createdAt: 20,
      }),
    ]);

    expect(summarizeItems(rootItems)).toEqual(["only-b", "only-a"]);
  });

  it("groups shared environments at nested sibling levels", () => {
    const rootItems = buildProjectThreadGroups([
      createThread({
        id: "parent",
        createdAt: 100,
      }),
      createThread({
        id: "worktree-a",
        parentThreadId: "parent",
        environment: makeSidebarEnvironment({
          id: "env_shared",
          providerId: "git-worktree",
          isWorktree: true,
        }),
        queuedWork: "none",
        createdAt: 10,
        latestAttentionAt: 100,
      }),
      createThread({
        id: "worktree-b",
        parentThreadId: "parent",
        environment: makeSidebarEnvironment({
          id: "env_shared",
          providerId: "git-worktree",
          isWorktree: true,
        }),
        queuedWork: "none",
        createdAt: 20,
        latestAttentionAt: 200,
      }),
      createThread({
        id: "loose-child",
        parentThreadId: "parent",
        createdAt: 5,
        latestAttentionAt: 50,
      }),
    ]);

    expect(summarizeItems(rootItems)).toEqual([
      {
        id: "parent",
        children: [
          { env: "env_shared", threads: ["worktree-b", "worktree-a"] },
          "loose-child",
        ],
      },
    ]);
  });

  it.each([false, true])(
    "does not repeat the parent's worktree around its children (outer group: %s)",
    (outerGroup) => {
      const environment = makeSidebarEnvironment({
        id: "env_shared",
        isWorktree: true,
      });
      const otherEnvironment = makeSidebarEnvironment({
        id: "env_other",
        isWorktree: true,
      });
      const threads = [
        createThread({ id: "parent", environment, createdAt: 100 }),
        ...["child-a", "child-b"].map((id) =>
          createThread({ id, parentThreadId: "parent", environment }),
        ),
        ...["other-a", "other-b"].map((id) =>
          createThread({
            id,
            parentThreadId: "parent",
            environment: otherEnvironment,
          }),
        ),
      ];
      if (outerGroup) {
        threads.push(createThread({ id: "sibling", environment }));
      }

      const parent = {
        id: "parent",
        children: [
          "child-a",
          "child-b",
          { env: "env_other", threads: ["other-a", "other-b"] },
        ],
      };
      expect(summarizeItems(buildProjectThreadGroups(threads))).toEqual(
        outerGroup
          ? [{ env: "env_shared", threads: [parent, "sibling"] }]
          : [parent],
      );
    },
  );

  it("sorts siblings with active rows first, then inactive attention recency", () => {
    const rootItems = buildProjectThreadGroups([
      createThread({
        id: "root",
      }),
      createThread({
        id: "active-older-created",
        parentThreadId: "root",
        status: "active",
        createdAt: 10,
        latestAttentionAt: 2_000,
        runtimeStatus: "active",
      }),
      createThread({
        id: "active-newer-created",
        parentThreadId: "root",
        status: "active",
        createdAt: 20,
        latestAttentionAt: 1_500,
        runtimeStatus: "active",
      }),
      createThread({
        id: "idle-newer-attention",
        parentThreadId: "root",
        createdAt: 40,
        latestAttentionAt: 900,
      }),
      createThread({
        id: "idle-older-attention",
        parentThreadId: "root",
        createdAt: 30,
        latestAttentionAt: 750,
      }),
    ]);

    expect(summarizeItems(rootItems)).toEqual([
      {
        id: "root",
        children: [
          "active-newer-created",
          "active-older-created",
          "idle-newer-attention",
          "idle-older-attention",
        ],
      },
    ]);
  });

  it("hands a collapsed parent every descendant to roll up", () => {
    const rootItems = buildProjectThreadGroups([
      createThread({
        id: "parent",
      }),
      createThread({
        id: "quiet-child",
        parentThreadId: "parent",
      }),
      createThread({
        id: "busy-grandchild",
        parentThreadId: "quiet-child",
        status: "active",
        runtimeStatus: "active",
      }),
      createThread({
        id: "pending-grandchild",
        parentThreadId: "quiet-child",
        hasPendingInteraction: true,
      }),
    ]);

    const hiddenIds = (id: string) =>
      findNode(rootItems, id)?.stats.hiddenThreads.map((thread) => thread.id);
    expect(hiddenIds("parent")?.sort()).toEqual([
      "busy-grandchild",
      "pending-grandchild",
      "quiet-child",
    ]);
    expect(hiddenIds("quiet-child")?.sort()).toEqual([
      "busy-grandchild",
      "pending-grandchild",
    ]);
    expect(findNode(rootItems, "parent")?.stats.childCount).toBe(3);
  });

  it("orders roots by literal createdAt when given the created comparator", () => {
    const threads = [
      createThread({
        id: "active-old",
        status: "active",
        createdAt: 10,
        latestAttentionAt: 5,
        runtimeStatus: "active",
      }),
      createThread({
        id: "idle-new",
        status: "idle",
        createdAt: 50,
        latestAttentionAt: 5,
      }),
    ];

    expect(summarizeItems(buildProjectThreadGroups(threads))).toEqual([
      "active-old",
      "idle-new",
    ]);

    expect(
      summarizeItems(
        buildProjectThreadGroups(threads, compareByCreatedAtDescending),
      ),
    ).toEqual(["idle-new", "active-old"]);
  });
});

describe("worktree grouping preference", () => {
  const worktreeSiblings = [
    createThread({
      id: "wt-a",
      environment: makeSidebarEnvironment({ id: "env_wt", isWorktree: true }),
      sectionId: "sec_work",
      createdAt: 10,
    }),
    createThread({
      id: "wt-b",
      environment: makeSidebarEnvironment({ id: "env_wt", isWorktree: true }),
      sectionId: "sec_work",
      createdAt: 20,
    }),
  ];
  const sections = [{ id: "sec_work", name: "Work" }];

  it.each([false, true])(
    "respects sections with environment grouping %s",
    (groupEnvironmentThreads) => {
      const threads = [
        ...worktreeSiblings,
        createThread({
          id: "later",
          environment: makeSidebarEnvironment({
            id: "env_wt",
            isWorktree: true,
          }),
          sectionId: "sec_later",
          createdAt: 30,
        }),
        createThread({
          id: "loose",
          environment: makeSidebarEnvironment({
            id: "env_wt",
            isWorktree: true,
          }),
          createdAt: 40,
        }),
      ];
      const items = buildSectionThreadList(
        threads,
        compareStandardThreads,
        [...sections, { id: "sec_later", name: "Later" }],
        groupEnvironmentThreads,
      );
      expect(summarizeItems(items)).toEqual([
        {
          section: "chronological::sec_work",
          name: "Work",
          items: groupEnvironmentThreads
            ? [{ env: "env_wt", threads: ["wt-b", "wt-a"] }]
            : ["wt-b", "wt-a"],
        },
        {
          section: "chronological::sec_later",
          name: "Later",
          items: ["later"],
        },
        "loose",
      ]);
      expect(summarizeItems(buildProjectThreadGroups(threads))).toEqual([
        { env: "env_wt", threads: ["loose", "later", "wt-b", "wt-a"] },
      ]);
    },
  );

  it("keeps separate environment groups and their descendants in each section", () => {
    const threads = [
      ...worktreeSiblings,
      createThread({
        id: "later-a",
        environment: makeSidebarEnvironment({ id: "env_wt", isWorktree: true }),
        sectionId: "sec_later",
        createdAt: 30,
      }),
      createThread({
        id: "later-b",
        environment: makeSidebarEnvironment({ id: "env_wt", isWorktree: true }),
        sectionId: "sec_later",
        createdAt: 40,
      }),
      createThread({ id: "child", parentThreadId: "wt-a", createdAt: 50 }),
    ];
    const items = buildSectionThreadList(
      threads,
      compareStandardThreads,
      sections,
      true,
    );
    expect(summarizeItems(items)).toEqual([
      {
        section: "chronological::sec_work",
        name: "Work",
        items: [
          {
            env: "env_wt",
            threads: ["wt-b", { id: "wt-a", children: ["child"] }],
          },
        ],
      },
      {
        section: "chronological::sec_later",
        name: "Section",
        items: [{ env: "env_wt", threads: ["later-b", "later-a"] }],
      },
    ]);
    expect(
      items.map((item) =>
        item.kind === "section" ? item.group.threadCount : 0,
      ),
    ).toEqual([3, 2]);
  });

  it("keeps worktree siblings flat under a project when disabled", () => {
    const items = buildProjectThreadGroups(
      worktreeSiblings,
      compareStandardThreads,
      false,
    );

    expect(summarizeItems(items)).toEqual(["wt-b", "wt-a"]);
  });
});

describe("section bucketing", () => {
  it("buckets threads into flat sections by section id, sections above loose threads", () => {
    const items = buildSectionThreadList(
      [
        createThread({ id: "a", title: "Plan", sectionId: "sec_work_q3" }),
        createThread({ id: "b", title: "Notes", sectionId: "sec_work_q3" }),
        createThread({ id: "c", title: "Q4", sectionId: "sec_work" }),
        createThread({ id: "d", title: "Standalone" }),
      ],
      compareStandardThreads,
      [
        { id: "sec_work", name: "Work" },
        { id: "sec_work_q3", name: "Work/Q3" },
      ],
    );

    expect(summarizeItems(items)).toEqual([
      { section: "chronological::sec_work", name: "Work", items: ["c"] },
      {
        section: "chronological::sec_work_q3",
        name: "Work/Q3",
        items: ["a", "b"],
      },
      "d",
    ]);
  });

  it("does not derive sections from slashes in titles", () => {
    const items = buildSectionThreadList([
      createThread({ id: "a", title: "Work/Q3/Plan" }),
      createThread({ id: "b", title: "Work/Notes" }),
    ]);

    expect(summarizeItems(items)).toEqual(["a", "b"]);
  });

  it("keeps a section thread's own children nested under it and ignores child sections", () => {
    const items = buildSectionThreadList(
      [
        createThread({
          id: "parent",
          title: "Project",
          sectionId: "sec_work",
        }),
        createThread({
          id: "child",
          parentThreadId: "parent",
          title: "Path",
          sectionId: "sec_ignored",
        }),
      ],
      compareStandardThreads,
      [
        { id: "sec_work", name: "Work" },
        { id: "sec_ignored", name: "Ignored/Child" },
      ],
    );

    expect(summarizeItems(items)).toEqual([
      {
        section: "chronological::sec_work",
        name: "Work",
        items: [{ id: "parent", children: ["child"] }],
      },
      {
        section: "chronological::sec_ignored",
        name: "Ignored/Child",
        items: [],
      },
    ]);
  });

  it("orders explicit sections by name rather than descendant recency", () => {
    const threads = [
      createThread({
        id: "old-active",
        title: "x",
        sectionId: "sec_archive",
        status: "active",
        createdAt: 10,
        latestAttentionAt: 5,
        runtimeStatus: "active",
      }),
      createThread({
        id: "new-idle",
        title: "y",
        sectionId: "sec_work",
        status: "idle",
        createdAt: 50,
        latestAttentionAt: 5,
      }),
    ];

    const sections = [
      { id: "sec_archive", name: "Archive" },
      { id: "sec_empty", name: "Empty" },
      { id: "sec_work", name: "Work" },
    ];

    expect(
      summarizeItems(
        buildSectionThreadList(threads, compareStandardThreads, sections),
      ),
    ).toEqual([
      {
        section: "chronological::sec_archive",
        name: "Archive",
        items: ["old-active"],
      },
      { section: "chronological::sec_empty", name: "Empty", items: [] },
      {
        section: "chronological::sec_work",
        name: "Work",
        items: ["new-idle"],
      },
    ]);

    expect(
      summarizeItems(
        buildSectionThreadList(threads, compareByCreatedAtDescending, sections),
      ),
    ).toEqual([
      {
        section: "chronological::sec_archive",
        name: "Archive",
        items: ["old-active"],
      },
      { section: "chronological::sec_empty", name: "Empty", items: [] },
      {
        section: "chronological::sec_work",
        name: "Work",
        items: ["new-idle"],
      },
    ]);
  });

  it("applies alpha descending order to section rows", () => {
    const items = buildSectionThreadList([], compareAlphaDescending, [
      { id: "sec_archive", name: "Archive" },
      { id: "sec_empty", name: "Empty" },
      { id: "sec_work", name: "Work" },
    ]);

    expect(summarizeItems(items)).toEqual([
      { section: "chronological::sec_work", name: "Work", items: [] },
      { section: "chronological::sec_empty", name: "Empty", items: [] },
      { section: "chronological::sec_archive", name: "Archive", items: [] },
    ]);
  });

  it("hands the section group its descendant count and threads", () => {
    const items = buildSectionThreadList(
      [
        createThread({
          id: "busy",
          title: "Busy",
          sectionId: "sec_work",
          hasPendingInteraction: true,
        }),
        createThread({ id: "quiet", title: "Quiet", sectionId: "sec_work" }),
      ],
      compareStandardThreads,
      [{ id: "sec_work", name: "Work" }],
    );

    expect(items).toHaveLength(1);
    const section = items[0];
    if (section.kind !== "section") {
      throw new Error("expected a section item");
    }
    expect(section.group.threadCount).toBe(2);
    expect(section.group.hiddenThreads.map((thread) => thread.id)).toEqual([
      "busy",
      "quiet",
    ]);
  });

  it("combines threads from different projects that share the same section id", () => {
    const items = buildSectionThreadList(
      [
        createThread({
          id: "a",
          projectId: "proj_1",
          title: "One",
          sectionId: "sec_work",
          createdAt: 20,
        }),
        createThread({
          id: "b",
          projectId: "proj_2",
          title: "Two",
          sectionId: "sec_work",
          createdAt: 10,
        }),
      ],
      compareByCreatedAtDescending,
      [{ id: "sec_work", name: "Work" }],
    );

    expect(summarizeItems(items)).toEqual([
      { section: "chronological::sec_work", name: "Work", items: ["a", "b"] },
    ]);
  });
});

describe("resolveSidebarProjectId", () => {
  it("files a child from another project under its root ancestor's project", () => {
    const root = createThread({ id: "thr_root", projectId: "proj_a" });
    const child = createThread({
      id: "thr_child",
      parentThreadId: "thr_root",
      projectId: "proj_b",
    });
    const grandchild = createThread({
      id: "thr_grandchild",
      parentThreadId: "thr_child",
      projectId: "proj_c",
    });
    const threadById = new Map(
      [root, child, grandchild].map((thread) => [thread.id, thread]),
    );

    expect(resolveSidebarProjectId(root, threadById)).toBe("proj_a");
    expect(resolveSidebarProjectId(child, threadById)).toBe("proj_a");
    expect(resolveSidebarProjectId(grandchild, threadById)).toBe("proj_a");
  });

  it("falls back to the thread's own project when the parent is not listed", () => {
    const orphan = createThread({
      id: "thr_orphan",
      parentThreadId: "thr_missing",
      projectId: "proj_b",
    });
    expect(
      resolveSidebarProjectId(orphan, new Map([[orphan.id, orphan]])),
    ).toBe("proj_b");
  });

  it("stops at a cycle instead of looping", () => {
    const left = createThread({
      id: "thr_left",
      parentThreadId: "thr_right",
      projectId: "proj_a",
    });
    const right = createThread({
      id: "thr_right",
      parentThreadId: "thr_left",
      projectId: "proj_b",
    });
    const threadById = new Map([
      [left.id, left],
      [right.id, right],
    ]);
    expect(resolveSidebarProjectId(left, threadById)).toBe("proj_b");
  });

  it("memoizes ancestor walks across siblings and descendants", () => {
    const root = createThread({ id: "thr_root", projectId: "proj_a" });
    const child = createThread({
      id: "thr_child",
      parentThreadId: "thr_root",
      projectId: "proj_b",
    });
    const grandchildren = Array.from({ length: 5 }, (_, index) =>
      createThread({
        id: `thr_grandchild_${index}`,
        parentThreadId: "thr_child",
        projectId: "proj_c",
      }),
    );
    const all = [root, child, ...grandchildren];
    const lookups: string[] = [];
    const threadById = new Map(all.map((thread) => [thread.id, thread]));
    const spyingMap: ReadonlyMap<string, SidebarThread> = {
      ...threadById,
      get: (id: string) => {
        lookups.push(id);
        return threadById.get(id);
      },
    } as unknown as ReadonlyMap<string, SidebarThread>;
    const resolve = createSidebarProjectIdResolver(spyingMap);

    expect(all.map(resolve)).toEqual(Array(all.length).fill("proj_a"));
    expect(lookups).toEqual([
      "thr_root",
      "thr_child",
      "thr_child",
      "thr_child",
      "thr_child",
      "thr_child",
    ]);
  });
});
