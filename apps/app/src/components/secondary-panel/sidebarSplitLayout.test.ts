import { describe, expect, it } from "vitest";
import { MAX_PANES, countPanes, listPanes } from "@/lib/split-layout";
import {
  FIXED_PANEL_TABS_IDLE_EXPIRY_MS,
  createGitDiffFixedPanelTab,
  getFixedPanelTabsStateStorageKey,
} from "@/lib/fixed-panel-tabs-state";
import {
  adjacentSidebarTab,
  SIDEBAR_FIXED_INFO_TAB_ID,
  createSidebarSplitState,
  getSidebarTabPlacement,
  focusSidebarPane,
  getSidebarGroupForPane,
  isCanonicalSidebarSplitState,
  moveSidebarPaneToSide,
  moveSidebarTab,
  parseSidebarSplitState,
  pruneSidebarSplitStorage,
  reconcileSidebarSplitState,
  removeSidebarSplit,
  reorderSidebarTab,
  restoreSidebarTabPlacement,
  resizeSidebarSplit,
  selectSidebarTab,
  serializeSidebarSplitState,
  setSidebarPaneMaximized,
  sidebarPaneNode,
  sidebarSplitStorageKey,
  type SidebarSplitState,
  type SidebarSplitStorage,
} from "./sidebarSplitLayout";

const SIDEBAR_DIFF_TAB_ID = createGitDiffFixedPanelTab().id;
const TABS = [SIDEBAR_FIXED_INFO_TAB_ID, SIDEBAR_DIFF_TAB_ID, "file-a"];

function createMemoryStorage(
  initialEntries: Record<string, string>,
): SidebarSplitStorage & { has(key: string): boolean } {
  const entries = new Map(Object.entries(initialEntries));
  return {
    get length() {
      return entries.size;
    },
    getItem: (key) => entries.get(key) ?? null,
    has: (key) => entries.has(key),
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => {
      entries.delete(key);
    },
  };
}

function persistedStateWithPaneCount(count: number): SidebarSplitState {
  const groups = Object.fromEntries(
    Array.from({ length: count }, (_, index) => {
      const groupId = `group-${index}`;
      const tabId = `tab-${index}`;
      return [
        groupId,
        {
          id: groupId,
          tabIds: [tabId],
          activeTabId: tabId,
          previousTabId: null,
        },
      ];
    }),
  );
  return {
    version: 1,
    groups,
    layout: {
      root: {
        type: "split",
        dir: "row",
        sizes: Array.from({ length: count }, () => 1 / count),
        children: Array.from({ length: count }, (_, index) =>
          sidebarPaneNode(`pane-${index}`, `group-${index}`),
        ),
      },
      focusedPaneId: "pane-0",
    },
    maximizedPaneId: null,
  };
}

function splitOff(
  state: ReturnType<typeof createSidebarSplitState>,
  tabId: string,
  side: "left" | "right" | "top" | "bottom" = "right",
) {
  return moveSidebarTab(
    state,
    state.layout.focusedPaneId,
    tabId,
    { paneId: state.layout.focusedPaneId, zone: side },
    { groupId: `group-${tabId}` },
  );
}

describe("sidebar split layout", () => {
  it("keeps a legacy Diff tab in its saved split pane", () => {
    const saved = createSidebarSplitState(
      [
        "terminal:keep:none",
        "git-diff:git-diff:none",
        "thread-info:thread-info:none",
      ],
      "git-diff:git-diff:none",
    );
    const restored = parseSidebarSplitState(
      serializeSidebarSplitState(saved),
      [
        "terminal:keep:none",
        "plugin-fixed:bb--git:diff",
        "plugin-fixed:bb--core:info",
      ],
      "plugin-fixed:bb--git:diff",
    );
    const group = Object.values(restored.groups)[0];
    expect(group?.tabIds).toEqual([
      "terminal:keep:none",
      "plugin-fixed:bb--git:diff",
      "plugin-fixed:bb--core:info",
    ]);
    expect(group?.activeTabId).toBe("plugin-fixed:bb--git:diff");
    expect(restored.layout).toEqual(saved.layout);
  });

  it("defaults old or invalid persisted state to the unchanged single pane", () => {
    const state = parseSidebarSplitState(
      JSON.stringify({ version: 0 }),
      TABS,
      SIDEBAR_FIXED_INFO_TAB_ID,
    );
    expect(countPanes(state.layout.root)).toBe(1);
    expect(
      getSidebarGroupForPane(state, state.layout.focusedPaneId)?.tabIds,
    ).toEqual(TABS);
  });

  it("parses raw v1 states written both with and without maximize state", () => {
    const split = splitOff(
      createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID),
      "file-a",
    );
    const withoutMaximize = parseSidebarSplitState(
      JSON.stringify(
        Object.fromEntries(
          Object.entries(split).filter(([key]) => key !== "maximizedPaneId"),
        ),
      ),
      TABS,
      SIDEBAR_FIXED_INFO_TAB_ID,
    );
    const withNullMaximize = parseSidebarSplitState(
      JSON.stringify({ ...split, maximizedPaneId: null }),
      TABS,
      SIDEBAR_FIXED_INFO_TAB_ID,
    );
    expect(withoutMaximize).toEqual(split);
    expect(withNullMaximize).toEqual(split);
  });

  it("restores a valid maximized pane and clears only a stale maximize id", () => {
    const split = splitOff(
      createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID),
      "file-a",
    );
    const maximized = setSidebarPaneMaximized(
      split,
      split.layout.focusedPaneId,
    );
    expect(
      parseSidebarSplitState(
        serializeSidebarSplitState(maximized),
        TABS,
        SIDEBAR_FIXED_INFO_TAB_ID,
      ),
    ).toEqual(maximized);

    const stale = parseSidebarSplitState(
      JSON.stringify({ ...maximized, maximizedPaneId: "pane-missing" }),
      TABS,
      SIDEBAR_FIXED_INFO_TAB_ID,
    );
    expect(stale.layout).toEqual(split.layout);
    expect(stale.groups).toEqual(split.groups);
    expect(stale.maximizedPaneId).toBeNull();
  });

  it("preserves state identity for no-op reconciliation, selection, and focus", () => {
    const state = createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID);
    expect(
      reconcileSidebarSplitState(state, TABS, SIDEBAR_FIXED_INFO_TAB_ID),
    ).toBe(state);
    expect(
      selectSidebarTab(
        state,
        state.layout.focusedPaneId,
        SIDEBAR_FIXED_INFO_TAB_ID,
      ),
    ).toBe(state);
    expect(focusSidebarPane(state, state.layout.focusedPaneId)).toBe(state);
  });

  it("recognizes only the exact reconstructible unsplit default", () => {
    const canonical = createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID);
    expect(
      isCanonicalSidebarSplitState(canonical, TABS, SIDEBAR_FIXED_INFO_TAB_ID),
    ).toBe(true);

    const differentIdentity = createSidebarSplitState(
      TABS,
      SIDEBAR_FIXED_INFO_TAB_ID,
      { groupId: "group-restored", paneId: "pane-restored" },
    );
    expect(
      isCanonicalSidebarSplitState(
        differentIdentity,
        TABS,
        SIDEBAR_FIXED_INFO_TAB_ID,
      ),
    ).toBe(false);

    const reordered = createSidebarSplitState(
      [...TABS].reverse(),
      SIDEBAR_FIXED_INFO_TAB_ID,
    );
    expect(
      isCanonicalSidebarSplitState(reordered, TABS, SIDEBAR_FIXED_INFO_TAB_ID),
    ).toBe(false);
  });

  it("prunes split records with the fixed-tab cache's 14-day retention", () => {
    const now = 50 * 24 * 60 * 60 * 1000;
    const freshThreadId = "thread-fresh";
    const boundaryThreadId = "thread-boundary";
    const expiredThreadId = "thread-expired";
    const missingThreadId = "thread-missing";
    const freshSplitKey = sidebarSplitStorageKey(freshThreadId);
    const boundarySplitKey = sidebarSplitStorageKey(boundaryThreadId);
    const expiredSplitKey = sidebarSplitStorageKey(expiredThreadId);
    const missingSplitKey = sidebarSplitStorageKey(missingThreadId);
    const storage = createMemoryStorage({
      [freshSplitKey]: "fresh-layout",
      [boundarySplitKey]: "boundary-layout",
      [expiredSplitKey]: "expired-layout",
      [missingSplitKey]: "orphaned-layout",
      [getFixedPanelTabsStateStorageKey({ threadId: freshThreadId })]:
        JSON.stringify({ lastUsedAt: now - 1_000 }),
      [getFixedPanelTabsStateStorageKey({ threadId: boundaryThreadId })]:
        JSON.stringify({
          lastUsedAt: now - FIXED_PANEL_TABS_IDLE_EXPIRY_MS,
        }),
      [getFixedPanelTabsStateStorageKey({ threadId: expiredThreadId })]:
        JSON.stringify({
          lastUsedAt: now - FIXED_PANEL_TABS_IDLE_EXPIRY_MS - 1,
        }),
      unrelated: "keep-me",
    });

    pruneSidebarSplitStorage({ storage, now });

    expect(storage.has(freshSplitKey)).toBe(true);
    expect(storage.has(boundarySplitKey)).toBe(true);
    expect(storage.has(expiredSplitKey)).toBe(false);
    expect(storage.has(missingSplitKey)).toBe(false);
    expect(storage.has("unrelated")).toBe(true);
  });

  it("rejects persisted layouts that exceed the shared pane cap", () => {
    const oversized = persistedStateWithPaneCount(MAX_PANES + 1);
    const availableTabIds = Array.from(
      { length: MAX_PANES + 1 },
      (_, index) => `tab-${index}`,
    );
    const parsed = parseSidebarSplitState(
      JSON.stringify(oversized),
      availableTabIds,
      "tab-0",
    );
    expect(isCanonicalSidebarSplitState(parsed, availableTabIds, "tab-0")).toBe(
      true,
    );
  });

  it.each([
    {
      name: "duplicate pane ids",
      mutate: (state: SidebarSplitState) => {
        if (state.layout.root.type === "split") {
          const second = state.layout.root.children[1];
          if (second?.type === "pane") second.paneId = "pane-0";
        }
      },
    },
    {
      name: "duplicate group references",
      mutate: (state: SidebarSplitState) => {
        if (state.layout.root.type === "split") {
          state.layout.root.children[1] = sidebarPaneNode("pane-1", "group-0");
        }
      },
    },
    {
      name: "a stale focused pane",
      mutate: (state: SidebarSplitState) => {
        state.layout.focusedPaneId = "pane-missing";
      },
    },
    {
      name: "a mismatched group key and id",
      mutate: (state: SidebarSplitState) => {
        const group = state.groups["group-0"];
        if (group !== undefined) group.id = "group-renamed";
      },
    },
    {
      name: "an orphan group",
      mutate: (state: SidebarSplitState) => {
        state.groups.orphan = {
          id: "orphan",
          tabIds: ["orphan-tab"],
          activeTabId: "orphan-tab",
          previousTabId: null,
        };
      },
    },
    {
      name: "non-normalized split sizes",
      mutate: (state: SidebarSplitState) => {
        if (state.layout.root.type === "split") {
          state.layout.root.sizes = [0.75, 0.75];
        }
      },
    },
  ])("falls back safely for $name", ({ mutate }) => {
    const malformed = persistedStateWithPaneCount(2);
    mutate(malformed);
    const availableTabIds = ["tab-0", "tab-1"];
    const parsed = parseSidebarSplitState(
      JSON.stringify(malformed),
      availableTabIds,
      "tab-0",
    );
    expect(isCanonicalSidebarSplitState(parsed, availableTabIds, "tab-0")).toBe(
      true,
    );
  });

  it("round-trips a split and reconciles newly opened tabs into the focused pane", () => {
    const split = splitOff(
      createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID),
      "file-a",
    );
    const restored = parseSidebarSplitState(
      serializeSidebarSplitState(split),
      [...TABS, "terminal-a"],
      "terminal-a",
    );
    expect(countPanes(restored.layout.root)).toBe(2);
    expect(
      getSidebarGroupForPane(restored, restored.layout.focusedPaneId)?.tabIds,
    ).toContain("terminal-a");
  });

  it("restores closed tabs to their prior visible order", () => {
    const firstTabId = "browser:first";
    const secondTabId = "browser:second";
    let state = createSidebarSplitState(
      [SIDEBAR_FIXED_INFO_TAB_ID, firstTabId, secondTabId],
      secondTabId,
    );
    const firstPlacement = getSidebarTabPlacement(state, firstTabId);
    if (firstPlacement === null) throw new Error("Missing first tab placement");

    state = reconcileSidebarSplitState(
      state,
      [SIDEBAR_FIXED_INFO_TAB_ID, secondTabId],
      secondTabId,
    );
    const secondPlacement = getSidebarTabPlacement(state, secondTabId);
    if (secondPlacement === null)
      throw new Error("Missing second tab placement");
    state = reconcileSidebarSplitState(
      state,
      [SIDEBAR_FIXED_INFO_TAB_ID],
      SIDEBAR_FIXED_INFO_TAB_ID,
    );
    state = restoreSidebarTabPlacement(
      reconcileSidebarSplitState(
        state,
        [SIDEBAR_FIXED_INFO_TAB_ID, secondTabId],
        secondTabId,
      ),
      secondTabId,
      secondPlacement,
    );
    state = restoreSidebarTabPlacement(
      reconcileSidebarSplitState(
        state,
        [SIDEBAR_FIXED_INFO_TAB_ID, secondTabId, firstTabId],
        firstTabId,
      ),
      firstTabId,
      firstPlacement,
    );

    expect(
      getSidebarGroupForPane(state, state.layout.focusedPaneId)?.tabIds,
    ).toEqual([SIDEBAR_FIXED_INFO_TAB_ID, firstTabId, secondTabId]);
  });

  it("preserves browser, terminal, and plugin tabs across persistence", () => {
    const liveTabIds = [
      SIDEBAR_FIXED_INFO_TAB_ID,
      "browser:docs:env-a",
      "terminal:term-a:none",
      "plugin-panel:side-chat:thread-a",
    ];
    let state = splitOff(
      createSidebarSplitState(liveTabIds, liveTabIds[1] ?? ""),
      liveTabIds[1] ?? "",
      "bottom",
    );
    const browserPaneId = state.layout.focusedPaneId;
    const sourcePane = listPanes(state.layout.root).find(
      (pane) => pane.paneId !== browserPaneId,
    );
    expect(sourcePane).toBeDefined();
    if (sourcePane === undefined) return;
    state = moveSidebarTab(
      state,
      sourcePane.paneId,
      liveTabIds[2] ?? "",
      { paneId: browserPaneId, zone: "right" },
      { groupId: "group-terminal" },
    );

    const restored = parseSidebarSplitState(
      serializeSidebarSplitState(state),
      liveTabIds,
      liveTabIds[2] ?? "",
    );
    const restoredTabIds = listPanes(restored.layout.root).flatMap(
      (pane) => getSidebarGroupForPane(restored, pane.paneId)?.tabIds ?? [],
    );
    expect(new Set(restoredTabIds)).toEqual(new Set(liveTabIds));
    expect(restoredTabIds).toHaveLength(liveTabIds.length);
  });

  it("keeps fixed tabs singleton while removing closed tabs", () => {
    const split = splitOff(
      createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID),
      SIDEBAR_DIFF_TAB_ID,
    );
    const duplicate = {
      ...split,
      groups: Object.fromEntries(
        Object.entries(split.groups).map(([id, group]) => [
          id,
          { ...group, tabIds: [...group.tabIds, SIDEBAR_FIXED_INFO_TAB_ID] },
        ]),
      ),
    };
    const reconciled = reconcileSidebarSplitState(
      duplicate,
      [SIDEBAR_FIXED_INFO_TAB_ID, SIDEBAR_DIFF_TAB_ID],
      SIDEBAR_FIXED_INFO_TAB_ID,
    );
    const allIds = listPanes(reconciled.layout.root).flatMap(
      (pane) => getSidebarGroupForPane(reconciled, pane.paneId)?.tabIds ?? [],
    );
    expect(
      allIds.filter((id) => id === SIDEBAR_FIXED_INFO_TAB_ID),
    ).toHaveLength(1);
    expect(allIds).not.toContain("file-a");
    const activeTabId = getSidebarGroupForPane(
      reconciled,
      reconciled.layout.focusedPaneId,
    )?.activeTabId;
    expect(allIds).toContain(activeTabId);
  });

  it("repairs the surviving active tab after a stale focused pane is pruned", () => {
    const split = splitOff(
      createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID),
      "file-a",
    );
    const reconciled = reconcileSidebarSplitState(
      split,
      [SIDEBAR_FIXED_INFO_TAB_ID, SIDEBAR_DIFF_TAB_ID],
      SIDEBAR_FIXED_INFO_TAB_ID,
    );
    const survivor = getSidebarGroupForPane(
      reconciled,
      reconciled.layout.focusedPaneId,
    );
    expect(countPanes(reconciled.layout.root)).toBe(1);
    expect(survivor?.activeTabId).toBe(SIDEBAR_FIXED_INFO_TAB_ID);
  });

  it("moves one tab, groups on center, and preserves pane-local reorder", () => {
    let state = splitOff(
      createSidebarSplitState([...TABS, "file-b"], SIDEBAR_FIXED_INFO_TAB_ID),
      "file-b",
    );
    const destinationPaneId = state.layout.focusedPaneId;
    const sourcePaneId = listPanes(state.layout.root).find(
      (pane) => pane.paneId !== destinationPaneId,
    )?.paneId;
    expect(sourcePaneId).toBeDefined();
    if (sourcePaneId === undefined) return;
    state = moveSidebarTab(
      state,
      sourcePaneId,
      "file-a",
      { paneId: destinationPaneId, zone: "center" },
      { groupId: "unused" },
    );
    state = reorderSidebarTab(state, destinationPaneId, "file-a", "file-b");
    expect(getSidebarGroupForPane(state, destinationPaneId)?.tabIds).toEqual([
      "file-a",
      "file-b",
    ]);
  });

  it("does not overwrite a restored group when a split id collides", () => {
    const state = splitOff(
      createSidebarSplitState([...TABS, "file-b"], SIDEBAR_FIXED_INFO_TAB_ID),
      "file-a",
    );
    const sourcePane = listPanes(state.layout.root).find((pane) =>
      getSidebarGroupForPane(state, pane.paneId)?.tabIds.includes("file-b"),
    );
    expect(sourcePane).toBeDefined();
    if (sourcePane === undefined) return;
    const collided = moveSidebarTab(
      state,
      sourcePane.paneId,
      "file-b",
      { paneId: sourcePane.paneId, zone: "bottom" },
      { groupId: "group-file-a" },
    );
    expect(collided).toBe(state);
  });

  it("removes the focused split while rehoming every tab and its active selection", () => {
    const split = splitOff(
      createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID),
      "file-a",
    );
    const removedPaneId = split.layout.focusedPaneId;

    const unsplit = removeSidebarSplit(split, removedPaneId);
    const survivor = getSidebarGroupForPane(
      unsplit,
      unsplit.layout.focusedPaneId,
    );

    expect(countPanes(unsplit.layout.root)).toBe(1);
    expect(survivor?.tabIds).toEqual([
      SIDEBAR_FIXED_INFO_TAB_ID,
      SIDEBAR_DIFF_TAB_ID,
      "file-a",
    ]);
    expect(survivor?.activeTabId).toBe("file-a");
  });

  it("removes an unfocused split without stealing focus or active selection", () => {
    const split = splitOff(
      createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID),
      "file-a",
    );
    const focusedPaneId = split.layout.focusedPaneId;
    const removedPaneId = listPanes(split.layout.root).find(
      (pane) => pane.paneId !== focusedPaneId,
    )?.paneId;
    expect(removedPaneId).toBeDefined();
    if (removedPaneId === undefined) return;

    const unsplit = removeSidebarSplit(split, removedPaneId);
    const survivor = getSidebarGroupForPane(unsplit, focusedPaneId);

    expect(unsplit.layout.focusedPaneId).toBe(focusedPaneId);
    expect(survivor?.tabIds).toEqual([
      "file-a",
      SIDEBAR_FIXED_INFO_TAB_ID,
      SIDEBAR_DIFF_TAB_ID,
    ]);
    expect(survivor?.activeTabId).toBe("file-a");
  });

  it("does not remove the only sidebar pane or an unknown pane", () => {
    const state = createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID);

    expect(removeSidebarSplit(state, state.layout.focusedPaneId)).toBe(state);
    expect(removeSidebarSplit(state, "pane-missing")).toBe(state);
  });

  it("clears maximize state when removing a split leaves one pane", () => {
    const split = splitOff(
      createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID),
      "file-a",
    );
    const maximized = setSidebarPaneMaximized(
      split,
      split.layout.focusedPaneId,
    );

    const unsplit = removeSidebarSplit(
      maximized,
      maximized.layout.focusedPaneId,
    );

    expect(countPanes(unsplit.layout.root)).toBe(1);
    expect(unsplit.maximizedPaneId).toBeNull();
  });

  it("carries maximize state to the focused survivor during reconciliation", () => {
    let state = splitOff(
      createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID),
      "file-a",
    );
    const source = listPanes(state.layout.root).find((pane) =>
      getSidebarGroupForPane(state, pane.paneId)?.tabIds.includes(
        SIDEBAR_DIFF_TAB_ID,
      ),
    );
    expect(source).toBeDefined();
    if (source === undefined) return;
    state = moveSidebarTab(
      state,
      source.paneId,
      SIDEBAR_DIFF_TAB_ID,
      { paneId: source.paneId, zone: "bottom" },
      { groupId: "group-diff" },
    );
    state = setSidebarPaneMaximized(state, state.layout.focusedPaneId);

    const reconciled = reconcileSidebarSplitState(
      state,
      [SIDEBAR_FIXED_INFO_TAB_ID, "file-a"],
      "file-a",
    );

    expect(countPanes(reconciled.layout.root)).toBe(2);
    expect(reconciled.maximizedPaneId).toBe(reconciled.layout.focusedPaneId);
  });

  it("moves panes through the shared split operations", () => {
    const split = splitOff(
      createSidebarSplitState(TABS, SIDEBAR_FIXED_INFO_TAB_ID),
      "file-a",
    );
    const panes = listPanes(split.layout.root);
    const sourcePaneId = panes[0]?.paneId;
    const targetPaneId = panes[1]?.paneId;
    expect(sourcePaneId).toBeDefined();
    expect(targetPaneId).toBeDefined();
    if (sourcePaneId === undefined || targetPaneId === undefined) return;

    const moved = moveSidebarPaneToSide(
      setSidebarPaneMaximized(split, sourcePaneId),
      sourcePaneId,
      targetPaneId,
      "top",
    );
    expect(moved.layout.root.type).toBe("split");
    if (moved.layout.root.type !== "split") return;
    expect(moved.layout.root.dir).toBe("col");
    expect(moved.maximizedPaneId).toBe(sourcePaneId);
  });

  it("uses the existing split cap and clamps divider fractions", () => {
    let state = createSidebarSplitState(
      Array.from({ length: MAX_PANES + 1 }, (_, index) => `tab-${index}`),
      "tab-0",
    );
    for (let index = 1; index <= MAX_PANES; index += 1) {
      const sourcePane = listPanes(state.layout.root).find((pane) =>
        getSidebarGroupForPane(state, pane.paneId)?.tabIds.includes(
          `tab-${index}`,
        ),
      );
      if (sourcePane === undefined) continue;
      state = moveSidebarTab(
        state,
        sourcePane.paneId,
        `tab-${index}`,
        { paneId: state.layout.focusedPaneId, zone: "bottom" },
        { groupId: `group-${index}` },
      );
    }
    expect(countPanes(state.layout.root)).toBe(MAX_PANES);
    const resized = resizeSidebarSplit(state, [], 0, 0.01);
    if (resized.layout.root.type !== "split") throw new Error("expected split");
    const pairTotal =
      (resized.layout.root.sizes[0] ?? 0) + (resized.layout.root.sizes[1] ?? 0);
    expect(
      (resized.layout.root.sizes[0] ?? 0) / pairTotal,
    ).toBeGreaterThanOrEqual(0.15);
  });
});

describe("adjacentSidebarTab", () => {
  it("includes the new-tab control between pane groups without changing the selected tab", () => {
    const initial = createSidebarSplitState(["a", "b"], "a");
    const left = initial.layout.focusedPaneId;
    const state = moveSidebarTab(
      initial,
      left,
      "b",
      { paneId: left, zone: "right" },
      { groupId: "right" },
    );
    const right = state.layout.focusedPaneId;
    expect(adjacentSidebarTab(state, 1, [], { focused: false })).toEqual({
      paneId: right,
      tabId: null,
    });
    expect(adjacentSidebarTab(state, -1, [], { focused: true })).toEqual({
      paneId: right,
      tabId: "b",
    });
    expect(adjacentSidebarTab(state, 1, [], { focused: true })).toEqual({
      paneId: left,
      tabId: "a",
    });
    expect(adjacentSidebarTab(state, -1, [], { focused: false })).toEqual({
      paneId: left,
      tabId: null,
    });
    const maximized = setSidebarPaneMaximized(state, right);
    expect(adjacentSidebarTab(maximized, 1, [], { focused: true })).toEqual({
      paneId: right,
      tabId: "b",
    });
    expect(getSidebarGroupForPane(state, right)?.activeTabId).toBe("b");
  });

  it("follows fixed headers before reordered movable tabs and wraps both ways", () => {
    const initial = createSidebarSplitState(
      ["file-a", "info", "file-b", "diff"],
      "info",
    );
    const paneId = initial.layout.focusedPaneId;
    const state = reorderSidebarTab(initial, paneId, "file-b", "file-a");
    const fixed = ["info", "diff"];
    expect(adjacentSidebarTab(state, -1, fixed)?.tabId).toBe("file-a");
    expect(adjacentSidebarTab(state, 1, fixed)?.tabId).toBe("diff");
    const diff = selectSidebarTab(state, paneId, "diff");
    expect(adjacentSidebarTab(diff, 1, fixed)?.tabId).toBe("file-b");
    const last = selectSidebarTab(state, paneId, "file-a");
    expect(adjacentSidebarTab(last, 1, fixed)?.tabId).toBe("info");
  });

  it("crosses nested groups in visual reading order and excludes maximized-away panes", () => {
    let state = createSidebarSplitState(["a", "b", "c"], "a");
    const left = state.layout.focusedPaneId;
    state = moveSidebarTab(
      state,
      left,
      "b",
      { paneId: left, zone: "right" },
      { groupId: "right" },
    );
    const right = state.layout.focusedPaneId;
    state = moveSidebarTab(
      state,
      left,
      "c",
      { paneId: left, zone: "bottom" },
      { groupId: "bottom" },
    );
    const bottom = state.layout.focusedPaneId;
    state = selectSidebarTab(state, left, "a");
    expect(adjacentSidebarTab(state, 1, [])).toEqual({
      paneId: right,
      tabId: "b",
    });
    expect(adjacentSidebarTab(state, -1, [])).toEqual({
      paneId: bottom,
      tabId: "c",
    });
    state = setSidebarPaneMaximized(state, left);
    expect(adjacentSidebarTab(state, 1, [])).toEqual({
      paneId: left,
      tabId: "a",
    });
    expect(adjacentSidebarTab(state, -1, [])).toEqual({
      paneId: left,
      tabId: "a",
    });
  });
});

describe("pane tab history", () => {
  function twoPanes(activeTabId: string) {
    const state = splitOff(
      createSidebarSplitState(["a", "b", "c", "d"], activeTabId),
      "d",
    );
    const right = state.layout.focusedPaneId;
    const left = listPanes(state.layout.root).find(
      (pane) => pane.paneId !== right,
    )?.paneId;
    if (left === undefined) throw new Error("expected two panes");
    return { state, left, right };
  }

  it("returns a pane to its own previous tab when its active tab closes", () => {
    const { state, left } = twoPanes("a");
    const visited = selectSidebarTab(
      selectSidebarTab(state, left, "c"),
      left,
      "a",
    );
    expect(getSidebarGroupForPane(visited, left)?.previousTabId).toBe("c");

    const closed = reconcileSidebarSplitState(visited, ["b", "c", "d"], "b");

    expect(getSidebarGroupForPane(closed, left)).toMatchObject({
      activeTabId: "c",
      previousTabId: null,
    });
  });

  it("falls back to a neighbour within the pane when it has no history", () => {
    const { state, left } = twoPanes("b");
    expect(getSidebarGroupForPane(state, left)?.previousTabId).toBeNull();

    const closedMiddle = reconcileSidebarSplitState(
      state,
      ["a", "c", "d"],
      "d",
    );
    expect(getSidebarGroupForPane(closedMiddle, left)?.activeTabId).toBe("c");

    const closedLast = reconcileSidebarSplitState(
      closedMiddle,
      ["a", "d"],
      "d",
    );
    expect(getSidebarGroupForPane(closedLast, left)?.activeTabId).toBe("a");
  });

  it("forgets a previous tab that was closed or moved to another pane", () => {
    const { state, left, right } = twoPanes("a");
    const visited = selectSidebarTab(
      selectSidebarTab(state, left, "c"),
      left,
      "a",
    );

    const closed = reconcileSidebarSplitState(visited, ["a", "b", "d"], "a");
    expect(getSidebarGroupForPane(closed, left)?.previousTabId).toBeNull();

    const moved = moveSidebarTab(
      visited,
      left,
      "c",
      { paneId: right, zone: "center" },
      { groupId: "unused" },
    );
    expect(getSidebarGroupForPane(moved, left)?.previousTabId).toBeNull();
  });

  it("returns a pane to what it showed before a tab was moved into it", () => {
    const { state, left, right } = twoPanes("a");
    const moved = moveSidebarTab(
      state,
      left,
      "b",
      { paneId: right, zone: "center" },
      { groupId: "unused" },
    );
    expect(getSidebarGroupForPane(moved, right)).toMatchObject({
      activeTabId: "b",
      previousTabId: "d",
    });

    const closed = reconcileSidebarSplitState(moved, ["a", "c", "d"], "a");
    expect(getSidebarGroupForPane(closed, right)?.activeTabId).toBe("d");
  });

  it("starts a new split pane with no history", () => {
    const { state, right } = twoPanes("a");
    expect(getSidebarGroupForPane(state, right)?.previousTabId).toBeNull();
  });

  it("keeps the surviving pane's history when another pane closes", () => {
    const { state, left } = twoPanes("a");
    const visited = selectSidebarTab(
      selectSidebarTab(state, left, "b"),
      left,
      "a",
    );

    const closed = reconcileSidebarSplitState(visited, ["a", "b", "c"], "a");

    expect(countPanes(closed.layout.root)).toBe(1);
    expect(
      getSidebarGroupForPane(closed, closed.layout.focusedPaneId),
    ).toMatchObject({ activeTabId: "a", previousTabId: "b" });
  });

  it("remembers the survivor's visible tab when a focused split is undone", () => {
    const { state, left, right } = twoPanes("a");

    const unsplitFocused = removeSidebarSplit(state, right);
    expect(getSidebarGroupForPane(unsplitFocused, left)).toMatchObject({
      activeTabId: "d",
      previousTabId: "a",
    });

    const visited = selectSidebarTab(
      selectSidebarTab(state, left, "b"),
      left,
      "a",
    );
    const unsplitOther = removeSidebarSplit(visited, right);
    expect(getSidebarGroupForPane(unsplitOther, left)).toMatchObject({
      activeTabId: "a",
      previousTabId: "b",
    });
  });

  it("loads saved layouts without history and round-trips saved history", () => {
    const { state, left } = twoPanes("a");
    const visited = selectSidebarTab(
      selectSidebarTab(state, left, "c"),
      left,
      "a",
    );
    const withoutHistory = JSON.stringify({
      ...visited,
      groups: Object.fromEntries(
        Object.entries(visited.groups).map(([groupId, group]) => [
          groupId,
          {
            id: group.id,
            tabIds: group.tabIds,
            activeTabId: group.activeTabId,
          },
        ]),
      ),
    });
    const tabIds = ["a", "b", "c", "d"];

    const legacy = parseSidebarSplitState(withoutHistory, tabIds, "a");
    expect(countPanes(legacy.layout.root)).toBe(2);
    expect(getSidebarGroupForPane(legacy, left)?.previousTabId).toBeNull();

    const restored = parseSidebarSplitState(
      serializeSidebarSplitState(visited),
      tabIds,
      "a",
    );
    expect(restored).toEqual(visited);
  });

  it("drops a saved previous tab that is not in its pane instead of the layout", () => {
    const { state, left } = twoPanes("a");
    const leftGroupId = Object.values(state.groups).find((group) =>
      group.tabIds.includes("a"),
    )?.id;
    if (leftGroupId === undefined) throw new Error("expected left group");
    const stored = JSON.stringify({
      ...state,
      groups: {
        ...state.groups,
        [leftGroupId]: { ...state.groups[leftGroupId], previousTabId: "d" },
      },
    });

    const parsed = parseSidebarSplitState(stored, ["a", "b", "c", "d"], "a");

    expect(countPanes(parsed.layout.root)).toBe(2);
    expect(getSidebarGroupForPane(parsed, left)?.previousTabId).toBeNull();
  });

  it("treats a single pane with history as the canonical unsplit layout", () => {
    const single = createSidebarSplitState(["a", "b"], "a");
    const visited = selectSidebarTab(
      selectSidebarTab(single, single.layout.focusedPaneId, "b"),
      single.layout.focusedPaneId,
      "a",
    );

    expect(isCanonicalSidebarSplitState(visited, ["a", "b"], "a")).toBe(true);
  });
});
