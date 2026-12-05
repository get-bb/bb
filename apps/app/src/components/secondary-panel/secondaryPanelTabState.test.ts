import { describe, expect, it } from "vitest";
import {
  createAttachmentFilePreviewFixedPanelTab,
  createBrowserFixedPanelTab,
  createEmptyFixedPanelTabsState,
  createGitDiffFixedPanelTab,
  createHostFilePreviewFixedPanelTab,
  createNewTabFixedPanelTab,
  createPluginFixedPanelTab,
  createPluginPageFixedPanelTab,
  createPluginPanelFixedPanelTab,
  parseFixedPanelTabsState,
  serializeFixedPanelTabsState,
  createTerminalFixedPanelTab,
  createThreadInfoFixedPanelTab,
  createThreadStorageFilePreviewFixedPanelTab,
  createWorkspaceFilePreviewFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import {
  activateSecondaryPanelTabInState,
  buildOrderedSecondaryPanelFileTabs,
  closeSecondaryPanelTabInState,
  openSecondaryPanelTabInState,
  reconcileFixedPanelViewTabsInState,
  updateSecondaryPanelTabInState,
  reorderSecondaryPanelFileTabInState,
  replaceNewTabWithSecondaryPanelTabInState,
  removeWorkspaceTabsForOtherEnvironments,
} from "@bb/client-core";

function makeWorkspaceTab(environmentId: string) {
  return createWorkspaceFilePreviewFixedPanelTab({
    environmentId,
    projectId: null,
    tab: {
      lineRange: null,
      path: "src/index.ts",
      source: { kind: "working-tree" },
      statusLabel: null,
    },
  });
}

describe("secondaryPanelTabState", () => {
  it("opens, activates, and closes secondary panel tabs by canonical id", () => {
    const workspaceTab = makeWorkspaceTab("env-1");
    const hostTab = createHostFilePreviewFixedPanelTab({
      environmentId: "env-1",
      tab: {
        lineRange: null,
        path: "/tmp/log.txt",
      },
      threadId: "thr-1",
    });
    const tabs = [
      createThreadInfoFixedPanelTab(),
      createGitDiffFixedPanelTab(),
      workspaceTab,
      hostTab,
      createThreadStorageFilePreviewFixedPanelTab({
        environmentId: "env-1",
        isPinned: false,
        tab: { lineRange: null, path: "artifact.txt" },
        threadId: "thr-1",
      }),
      createBrowserFixedPanelTab({ environmentId: "env-1", url: "" }),
      createNewTabFixedPanelTab(),
      createTerminalFixedPanelTab({ terminalId: "term-1" }),
    ];
    let state = createEmptyFixedPanelTabsState();

    for (const tab of tabs) {
      state = openSecondaryPanelTabInState({ state, tab });
    }

    expect(state.secondary.isOpen).toBe(true);
    expect(state.secondary.tabs.map((tab) => tab.id)).toEqual(
      tabs.map((tab) => tab.id),
    );

    state = activateSecondaryPanelTabInState(state, workspaceTab.id);
    expect(state.secondary.activeTabId).toBe(workspaceTab.id);

    state = closeSecondaryPanelTabInState(state, workspaceTab.id);
    expect(state.secondary.activeTabId).toBe(tabs.at(-1)?.id);
    expect(state.secondary.tabs.some((tab) => tab.id === workspaceTab.id)).toBe(
      false,
    );
  });

  it("activates the previous file tab when closing the last active file tab", () => {
    const firstTab = createHostFilePreviewFixedPanelTab({
      environmentId: "env-1",
      tab: {
        lineRange: null,
        path: "/tmp/first.txt",
      },
      threadId: "thr-1",
    });
    const secondTab = createHostFilePreviewFixedPanelTab({
      environmentId: "env-1",
      tab: {
        lineRange: null,
        path: "/tmp/second.txt",
      },
      threadId: "thr-1",
    });
    const state = createEmptyFixedPanelTabsState({
      secondary: {
        activeTabId: secondTab.id,
        isOpen: true,
        tabs: [createThreadInfoFixedPanelTab(), firstTab, secondTab],
      },
    });

    const nextState = closeSecondaryPanelTabInState(state, secondTab.id);

    expect(nextState.secondary.activeTabId).toBe(firstTab.id);
    expect(nextState.secondary.tabs.map((tab) => tab.id)).toEqual([
      createThreadInfoFixedPanelTab().id,
      firstTab.id,
    ]);
  });

  it("activates a remaining fixed tab when closing the last content tab", () => {
    const fileTab = createHostFilePreviewFixedPanelTab({
      environmentId: "env-1",
      tab: {
        lineRange: null,
        path: "/tmp/only.txt",
      },
      threadId: "thr-1",
    });
    const state = createEmptyFixedPanelTabsState({
      secondary: {
        activeTabId: fileTab.id,
        isOpen: true,
        tabs: [createThreadInfoFixedPanelTab(), fileTab],
      },
    });

    const nextState = closeSecondaryPanelTabInState(state, fileTab.id);

    expect(nextState.secondary.activeTabId).toBe(
      createThreadInfoFixedPanelTab().id,
    );
    expect(nextState.secondary.tabs.map((tab) => tab.id)).toEqual([
      createThreadInfoFixedPanelTab().id,
    ]);
    expect(nextState.secondary.isOpen).toBe(true);
  });

  it("restores pinned plugin tabs and their order after visibility and registration changes", () => {
    const info = createThreadInfoFixedPanelTab();
    const first = createPluginFixedPanelTab({
      pluginId: "example",
      tabId: "status",
    });
    const second = createPluginFixedPanelTab({
      pluginId: "other",
      tabId: "status",
    });
    const original = createEmptyFixedPanelTabsState({
      secondary: {
        tabs: [second, info, first],
        activeTabId: first.id,
        isOpen: true,
      },
    });
    const restored = parseFixedPanelTabsState({
      storedValue: serializeFixedPanelTabsState({ state: original }),
      initialValue: createEmptyFixedPanelTabsState(),
      now: original.lastUsedAt,
    });
    const hidden = reconcileFixedPanelViewTabsInState({
      state: restored,
      fixedTabs: [info, second],
    });
    expect(hidden.secondary.tabs).toEqual([second, info, first]);
    expect(hidden.secondary.activeTabId).toBe(info.id);
    const reloaded = reconcileFixedPanelViewTabsInState({
      state: hidden,
      fixedTabs: [info, first, second],
    });
    expect(reloaded.secondary.tabs).toEqual([second, info, first]);
    expect(
      buildOrderedSecondaryPanelFileTabs({
        tabs: reloaded.secondary.tabs,
        resolvedEnvironmentId: undefined,
        workEnvironmentIds: [],
      }),
    ).toEqual([]);
  });

  it("reconciles every surface's fixed tabs ahead of closable content", () => {
    const infoTab = createThreadInfoFixedPanelTab();
    const diffTab = createGitDiffFixedPanelTab();
    const contentTab = makeWorkspaceTab("env-1");
    const state = createEmptyFixedPanelTabsState({
      secondary: {
        activeTabId: contentTab.id,
        isOpen: true,
        tabs: [contentTab, infoTab],
      },
    });

    const nextState = reconcileFixedPanelViewTabsInState({
      fixedTabs: [infoTab, diffTab],
      state,
    });

    expect(nextState.secondary).toEqual({
      activeTabId: contentTab.id,
      isOpen: true,
      tabs: [infoTab, diffTab, contentTab],
    });
  });

  it("opens the first plugin-page fixed tab only on first initialization", () => {
    const navigationTab = createPluginPageFixedPanelTab({
      fixedTabId: "navigation",
      pageId: "tasks",
      pluginId: "tasks",
    });
    const initial = reconcileFixedPanelViewTabsInState({
      fixedTabs: [navigationTab],
      openFirstFixedTabWhenEmpty: true,
      state: createEmptyFixedPanelTabsState(),
    });

    expect(initial.secondary).toEqual({
      activeTabId: navigationTab.id,
      isOpen: true,
      tabs: [navigationTab],
    });

    const hidden = {
      ...initial,
      secondary: { ...initial.secondary, isOpen: false },
    };
    expect(
      reconcileFixedPanelViewTabsInState({
        fixedTabs: [navigationTab],
        openFirstFixedTabWhenEmpty: true,
        state: hidden,
      }),
    ).toBe(hidden);
  });

  it("falls back while retaining a hidden fixed tab’s saved position", () => {
    const firstTab = createPluginPageFixedPanelTab({
      fixedTabId: "navigation",
      pageId: "docs",
      pluginId: "docs",
    });
    const secondTab = createPluginPageFixedPanelTab({
      fixedTabId: "outline",
      pageId: "docs",
      pluginId: "docs",
    });
    const state = createEmptyFixedPanelTabsState({
      secondary: {
        activeTabId: firstTab.id,
        isOpen: true,
        tabs: [firstTab, secondTab],
      },
    });

    const nextState = reconcileFixedPanelViewTabsInState({
      fixedTabs: [secondTab],
      state,
    });

    expect(nextState.secondary).toEqual({
      activeTabId: secondTab.id,
      isOpen: true,
      tabs: [firstTab, secondTab],
      previousActiveTabId: firstTab.id,
    });
    expect(
      reconcileFixedPanelViewTabsInState({
        fixedTabs: [firstTab, secondTab],
        state: nextState,
      }).secondary.tabs,
    ).toEqual([firstTab, secondTab]);
  });

  it("retains an active Diff tab until eligibility is authoritative", () => {
    const infoTab = createThreadInfoFixedPanelTab();
    const diffTab = createGitDiffFixedPanelTab();
    const state = createEmptyFixedPanelTabsState({
      secondary: {
        activeTabId: diffTab.id,
        isOpen: true,
        tabs: [infoTab, diffTab],
      },
    });

    const whileLoading = reconcileFixedPanelViewTabsInState({
      fixedTabs: [infoTab, diffTab],
      state,
    });
    expect(whileLoading).toBe(state);

    const onceIneligible = reconcileFixedPanelViewTabsInState({
      fixedTabs: [infoTab],
      state,
    });
    expect(onceIneligible.secondary).toEqual({
      activeTabId: infoTab.id,
      isOpen: true,
      tabs: [infoTab, diffTab],
      previousActiveTabId: diffTab.id,
    });
  });

  it("closes the panel and removes its sole New tab launcher", () => {
    const newTab = createNewTabFixedPanelTab();
    const state = openSecondaryPanelTabInState({
      state: createEmptyFixedPanelTabsState(),
      tab: newTab,
    });

    const nextState = closeSecondaryPanelTabInState(state, newTab.id);

    expect(nextState.secondary).toEqual({
      activeTabId: null,
      isOpen: false,
      tabs: [],
    });
  });

  it("does not collide workspace tabs for the same path in different environments", () => {
    const firstTab = makeWorkspaceTab("env-1");
    const secondTab = makeWorkspaceTab("env-2");
    let state = createEmptyFixedPanelTabsState();

    state = openSecondaryPanelTabInState({ state, tab: firstTab });
    state = openSecondaryPanelTabInState({ state, tab: secondTab });

    expect(firstTab.id).not.toBe(secondTab.id);
    expect(state.secondary.tabs).toHaveLength(2);
  });

  it("can keep workspace tabs visible outside the current environment", () => {
    const firstTab = makeWorkspaceTab("env-1");
    const secondTab = makeWorkspaceTab("env-2");

    expect(
      buildOrderedSecondaryPanelFileTabs({
        includeWorkspaceTabsOutsideEnvironment: true,
        resolvedEnvironmentId: "env-2",
        tabs: [firstTab, secondTab],
        workEnvironmentIds: [],
      }).map((tab) => tab.id),
    ).toEqual([firstTab.id, secondTab.id]);
  });

  it("shows an opened attachment preview among the panel's file tabs", () => {
    const attachmentTab = createAttachmentFilePreviewFixedPanelTab({
      name: "Pasted text.txt",
      path: "Pasted-text-1791431248908-krajcq.txt",
      projectId: "proj_app",
    });
    const state = openSecondaryPanelTabInState({
      state: createEmptyFixedPanelTabsState(),
      tab: attachmentTab,
    });

    expect(state.secondary.activeTabId).toBe(attachmentTab.id);
    expect(
      buildOrderedSecondaryPanelFileTabs({
        resolvedEnvironmentId: "env-1",
        tabs: state.secondary.tabs,
        workEnvironmentIds: [],
      }),
    ).toEqual([attachmentTab]);
  });

  it("keeps the workspace tabs of a thread's worktrees when the thread runs in no environment, and drops those of any other", () => {
    const workTab = createWorkspaceFilePreviewFixedPanelTab({
      environmentId: "env-work",
      projectId: null,
      tab: {
        lineRange: null,
        path: "src/a.ts",
        source: { kind: "working-tree" },
        statusLabel: null,
      },
    });
    const strayTab = createWorkspaceFilePreviewFixedPanelTab({
      environmentId: "env-stray",
      projectId: null,
      tab: {
        lineRange: null,
        path: "src/b.ts",
        source: { kind: "working-tree" },
        statusLabel: null,
      },
    });

    expect(
      buildOrderedSecondaryPanelFileTabs({
        resolvedEnvironmentId: null,
        tabs: [workTab, strayTab],
        workEnvironmentIds: ["env-work"],
      }),
    ).toEqual([workTab]);
    expect(
      removeWorkspaceTabsForOtherEnvironments([workTab, strayTab], null, [
        "env-work",
      ]),
    ).toEqual([workTab]);
    expect(
      removeWorkspaceTabsForOtherEnvironments([workTab, strayTab], null, []),
    ).toEqual([]);
  });

  it("replaces the transient new tab when selecting another tab", () => {
    const newTab = createNewTabFixedPanelTab();
    const workspaceTab = makeWorkspaceTab("env-1");
    let state = createEmptyFixedPanelTabsState();

    state = openSecondaryPanelTabInState({ state, tab: newTab });
    state = replaceNewTabWithSecondaryPanelTabInState({
      state,
      tab: workspaceTab,
    });

    expect(state.secondary.activeTabId).toBe(workspaceTab.id);
    expect(state.secondary.tabs.map((tab) => tab.id)).toEqual([
      workspaceTab.id,
    ]);
  });
});

describe("secondary panel close activation", () => {
  const source = createHostFilePreviewFixedPanelTab({
    environmentId: "env-1",
    threadId: "thr-1",
    tab: { path: "/tmp/source.txt", lineRange: null },
  });
  const neighbor = createHostFilePreviewFixedPanelTab({
    environmentId: "env-1",
    threadId: "thr-1",
    tab: { path: "/tmp/neighbor.txt", lineRange: null },
  });
  const detour = createHostFilePreviewFixedPanelTab({
    environmentId: "env-1",
    threadId: "thr-1",
    tab: { path: "/tmp/detour.txt", lineRange: null },
  });
  const initial = () =>
    createEmptyFixedPanelTabsState({
      lastUsedAt: 1000,
      secondary: {
        tabs: [source, neighbor],
        activeTabId: source.id,
        isOpen: true,
      },
    });

  it.each([
    detour,
    createBrowserFixedPanelTab({
      environmentId: "env-1",
      url: "https://example.com",
    }),
    createPluginPanelFixedPanelTab({
      pluginId: "side-chat",
      actionId: "side-chat",
      paramsJson: "{}",
      title: "Side chat",
    }),
  ])("returns from a nonadjacent $kind detour", (tab) => {
    const opened = openSecondaryPanelTabInState({ state: initial(), tab });
    expect(
      closeSecondaryPanelTabInState(opened, tab.id).secondary.activeTabId,
    ).toBe(source.id);
  });

  it("returns to the last activation after visiting an intermediate tab", () => {
    let state = openSecondaryPanelTabInState({ state: initial(), tab: detour });
    state = activateSecondaryPanelTabInState(state, neighbor.id);
    state = activateSecondaryPanelTabInState(state, detour.id);
    expect(
      closeSecondaryPanelTabInState(state, detour.id).secondary.activeTabId,
    ).toBe(neighbor.id);
  });

  it("keeps the active tab when closing an inactive tab and forgets a closed source", () => {
    let state = openSecondaryPanelTabInState({ state: initial(), tab: detour });
    state = closeSecondaryPanelTabInState(state, source.id);
    expect(state.secondary.activeTabId).toBe(detour.id);
    expect(
      closeSecondaryPanelTabInState(state, detour.id).secondary.activeTabId,
    ).toBe(neighbor.id);
  });

  it("preserves the return target through updates, reordering, and inactive close", () => {
    let state = openSecondaryPanelTabInState({ state: initial(), tab: detour });
    state = activateSecondaryPanelTabInState(state, detour.id);
    state = updateSecondaryPanelTabInState({
      state,
      tab: { ...detour, lineRange: { startLineNumber: 2, endLineNumber: 3 } },
    });
    state = reorderSecondaryPanelFileTabInState({
      state,
      activeTabId: neighbor.id,
      overTabId: source.id,
    });
    state = closeSecondaryPanelTabInState(state, neighbor.id);
    expect(
      closeSecondaryPanelTabInState(state, detour.id).secondary.activeTabId,
    ).toBe(source.id);
  });

  it("handles sequential detours without retaining a full activation stack", () => {
    let state = initial();
    for (let i = 0; i < 3; i++) {
      state = openSecondaryPanelTabInState({ state, tab: detour });
      state = closeSecondaryPanelTabInState(state, detour.id);
      expect(state.secondary.activeTabId).toBe(source.id);
    }
    state = openSecondaryPanelTabInState({ state, tab: detour });
    state = activateSecondaryPanelTabInState(state, source.id);
    state = activateSecondaryPanelTabInState(state, detour.id);
    state = activateSecondaryPanelTabInState(state, neighbor.id);
    state = closeSecondaryPanelTabInState(state, neighbor.id);
    expect(state.secondary.activeTabId).toBe(detour.id);
    expect(state.secondary.previousActiveTabId).toBeUndefined();
  });

  it.each([true, false])(
    "returns to a fixed source with other content tabs: %s",
    (hasNeighbor) => {
      const fixed = createGitDiffFixedPanelTab();
      let state = createEmptyFixedPanelTabsState({
        secondary: {
          tabs: [
            createThreadInfoFixedPanelTab(),
            fixed,
            ...(hasNeighbor ? [neighbor] : []),
          ],
          activeTabId: fixed.id,
          isOpen: true,
        },
      });
      state = openSecondaryPanelTabInState({ state, tab: detour });
      expect(
        closeSecondaryPanelTabInState(state, detour.id).secondary.activeTabId,
      ).toBe(fixed.id);
    },
  );

  it("preserves the source when New Tab is replaced by content", () => {
    let state = openSecondaryPanelTabInState({
      state: initial(),
      tab: createNewTabFixedPanelTab(),
    });
    state = replaceNewTabWithSecondaryPanelTabInState({ state, tab: detour });
    expect(
      closeSecondaryPanelTabInState(state, detour.id).secondary.activeTabId,
    ).toBe(source.id);
  });

  it("preserves the source when New Tab selects existing content", () => {
    const state = openSecondaryPanelTabInState({
      state: initial(),
      tab: createNewTabFixedPanelTab(),
    });
    const replaced = replaceNewTabWithSecondaryPanelTabInState({
      state,
      tab: neighbor,
    });
    expect(
      closeSecondaryPanelTabInState(replaced, neighbor.id).secondary
        .activeTabId,
    ).toBe(source.id);
  });

  it("does not revive a removed prior activation when the same tab is reopened in the background", () => {
    let state = openSecondaryPanelTabInState({ state: initial(), tab: detour });
    state = closeSecondaryPanelTabInState(state, source.id);
    expect(state.secondary.previousActiveTabId).toBeUndefined();
    state = updateSecondaryPanelTabInState({ state, tab: source });
    expect(state.secondary.previousActiveTabId).toBeUndefined();
  });

  it("strips activation history on serialization and reload without mutating live state", () => {
    const state = openSecondaryPanelTabInState({
      state: initial(),
      tab: detour,
    });
    const serialized = serializeFixedPanelTabsState({ state });
    expect(serialized).not.toContain("previousActiveTabId");
    expect(
      closeSecondaryPanelTabInState(state, detour.id).secondary.activeTabId,
    ).toBe(source.id);
    const restored = parseFixedPanelTabsState({
      initialValue: initial(),
      now: 1000,
      storedValue: serialized,
    });
    expect(restored.secondary.previousActiveTabId).toBeUndefined();
    expect(
      closeSecondaryPanelTabInState(restored, detour.id).secondary.activeTabId,
    ).toBe(neighbor.id);
    const normalized = createEmptyFixedPanelTabsState({
      secondary: state.secondary,
    });
    expect(normalized.secondary.previousActiveTabId).toBeUndefined();
  });
});
