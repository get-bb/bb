import { openSecondaryPanelTabInState } from "@bb/client-core";
import { describe, expect, it } from "vitest";
import {
  createEmptyFixedPanelTabsState,
  createHostFilePreviewFixedPanelTab,
  createTerminalFixedPanelTab,
  type FixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import {
  buildScopedTerminalSecondaryFileTabs,
  buildTerminalSyncedSecondaryFileTabs,
  pruneTerminalTabsForSessions,
  pruneTerminalTabsInFixedPanelState,
  syncScopedTerminalTabsInFixedPanelState,
  syncTerminalTabsInFixedPanelState,
  type PanelTerminalScope,
} from "./terminalPanelTabs";
import { makeTerminalSession as terminalSession } from "@/test/fixtures/terminal-sessions";

const NO_PENDING_TERMINALS = {
  closing: new Set<string>(),
  starting: new Set<string>(),
};

interface TabIdentity {
  id: string;
}

function tabIds(tabs: readonly TabIdentity[]): string[] {
  return tabs.map((tab) => tab.id);
}

describe("terminalPanelTabs", () => {
  it("prunes terminal tabs whose sessions exited, vanished, or are closing but keeps disconnected and starting ones", () => {
    const infoTab = createHostFilePreviewFixedPanelTab({
      environmentId: "env_1",
      tab: {
        lineRange: null,
        path: "/workspace/file.ts",
      },
      threadId: "thr_1",
    });
    const disconnectedTerminal = createTerminalFixedPanelTab({
      terminalId: "term_disconnected",
    });
    const exitedTerminal = createTerminalFixedPanelTab({
      terminalId: "term_exited",
    });
    const missingTerminal = createTerminalFixedPanelTab({
      terminalId: "term_missing",
    });
    const runningTerminal = createTerminalFixedPanelTab({
      terminalId: "term_running",
    });
    const startingTerminal = createTerminalFixedPanelTab({
      terminalId: "term_starting",
    });
    const closingTerminal = createTerminalFixedPanelTab({
      terminalId: "term_closing",
    });

    expect(
      pruneTerminalTabsForSessions({
        pendingTerminalIds: {
          closing: new Set(["term_closing"]),
          starting: new Set(["term_starting"]),
        },
        tabs: [
          infoTab,
          disconnectedTerminal,
          exitedTerminal,
          missingTerminal,
          runningTerminal,
          startingTerminal,
          closingTerminal,
        ],
        terminalSessions: [
          terminalSession({
            id: "term_disconnected",
            status: "disconnected",
          }),
          terminalSession({ id: "term_exited", status: "exited" }),
          terminalSession({ id: "term_running" }),
          terminalSession({ id: "term_closing" }),
        ],
      }),
    ).toEqual([
      infoTab,
      disconnectedTerminal,
      runningTerminal,
      startingTerminal,
    ]);
  });

  it("adds server terminal sessions missing from local tabs", () => {
    const tabs = buildTerminalSyncedSecondaryFileTabs({
      orderedTabs: [],
      pendingTerminalIds: NO_PENDING_TERMINALS,
      terminalSessions: [
        terminalSession({ id: "term_1" }),
        terminalSession({ id: "term_2" }),
      ],
    });

    expect(tabIds(tabs)).toEqual([
      "terminal:term_1:none",
      "terminal:term_2:none",
    ]);
  });

  it("does not add tabs for sessions this client is closing", () => {
    const tabs = buildTerminalSyncedSecondaryFileTabs({
      orderedTabs: [],
      pendingTerminalIds: {
        closing: new Set(["term_closing"]),
        starting: new Set<string>(),
      },
      terminalSessions: [
        terminalSession({ id: "term_closing" }),
        terminalSession({ id: "term_open" }),
      ],
    });

    expect(tabIds(tabs)).toEqual(["terminal:term_open:none"]);
  });

  it("preserves local terminal tab order when sessions still exist", () => {
    const localTerminal2 = createTerminalFixedPanelTab({
      terminalId: "term_2",
    });
    const localFile = createHostFilePreviewFixedPanelTab({
      environmentId: "env_1",
      tab: {
        lineRange: null,
        path: "/workspace/file.ts",
      },
      threadId: "thr_1",
    });
    const localTerminal1 = createTerminalFixedPanelTab({
      terminalId: "term_1",
    });
    const tabs = buildTerminalSyncedSecondaryFileTabs({
      orderedTabs: [localTerminal2, localFile, localTerminal1],
      pendingTerminalIds: NO_PENDING_TERMINALS,
      terminalSessions: [
        terminalSession({ id: "term_1" }),
        terminalSession({ id: "term_2" }),
        terminalSession({ id: "term_3" }),
      ],
    });

    expect(tabIds(tabs)).toEqual([
      "terminal:term_2:none",
      "host-file-preview:%2Fworkspace%2Ffile.ts:thread%3Athr_1%3Aenvironment%3Aenv_1",
      "terminal:term_1:none",
      "terminal:term_3:none",
    ]);
  });

  it("drops stale local terminal tabs when sessions disappear elsewhere", () => {
    const tabs = buildTerminalSyncedSecondaryFileTabs({
      orderedTabs: [
        createTerminalFixedPanelTab({ terminalId: "term_stale" }),
        createTerminalFixedPanelTab({ terminalId: "term_1" }),
      ],
      pendingTerminalIds: NO_PENDING_TERMINALS,
      terminalSessions: [terminalSession({ id: "term_1" })],
    });

    expect(tabIds(tabs)).toEqual(["terminal:term_1:none"]);
  });

  it("syncs missing server terminal sessions into fixed panel state", () => {
    const fileTab = createHostFilePreviewFixedPanelTab({
      environmentId: "env_1",
      tab: {
        lineRange: null,
        path: "/workspace/file.ts",
      },
      threadId: "thr_1",
    });
    const state = createEmptyFixedPanelTabsState({
      secondary: {
        activeTabId: fileTab.id,
        isOpen: true,
        tabs: [fileTab],
      },
    });
    const nextState = syncTerminalTabsInFixedPanelState({
      state,
      pendingTerminalIds: NO_PENDING_TERMINALS,
      terminalSessions: [
        terminalSession({ id: "term_1" }),
        terminalSession({ id: "term_2" }),
      ],
    });

    expect(tabIds(nextState.secondary.tabs)).toEqual([
      "host-file-preview:%2Fworkspace%2Ffile.ts:thread%3Athr_1%3Aenvironment%3Aenv_1",
      "terminal:term_1:none",
      "terminal:term_2:none",
    ]);
    expect(nextState.secondary.activeTabId).toBe(fileTab.id);
  });

  it("removes stale fixed terminal tabs and selects the remaining neighbor", () => {
    const staleTerminalTab = createTerminalFixedPanelTab({
      terminalId: "term_stale",
    });
    const currentTerminalTab = createTerminalFixedPanelTab({
      terminalId: "term_1",
    });
    const state = createEmptyFixedPanelTabsState({
      secondary: {
        activeTabId: staleTerminalTab.id,
        isOpen: true,
        tabs: [staleTerminalTab, currentTerminalTab],
      },
    });
    const nextState = syncTerminalTabsInFixedPanelState({
      state,
      pendingTerminalIds: NO_PENDING_TERMINALS,
      terminalSessions: [terminalSession({ id: "term_1" })],
    });

    expect(tabIds(nextState.secondary.tabs)).toEqual(["terminal:term_1:none"]);
    expect(nextState.secondary.activeTabId).toBe(currentTerminalTab.id);
  });

  it("removes an exited terminal without disturbing the active file tab", () => {
    const terminalTab = createTerminalFixedPanelTab({
      terminalId: "term_exited",
    });
    const activeFileTab = createHostFilePreviewFixedPanelTab({
      environmentId: "env_1",
      tab: {
        lineRange: null,
        path: "/workspace/proposal.md",
      },
      threadId: "thr_1",
    });
    const state = createEmptyFixedPanelTabsState({
      secondary: {
        activeTabId: activeFileTab.id,
        isOpen: true,
        tabs: [terminalTab, activeFileTab],
      },
    });

    const nextState = syncTerminalTabsInFixedPanelState({
      state,
      pendingTerminalIds: NO_PENDING_TERMINALS,
      terminalSessions: [
        terminalSession({
          id: "term_exited",
          status: "exited",
          title: "zsh",
        }),
      ],
    });

    expect(nextState.secondary.tabs).toEqual([activeFileTab]);
    expect(nextState.secondary.activeTabId).toBe(activeFileTab.id);
  });

  it("keeps fixed panel state identity when terminal tabs already match", () => {
    const terminalTab = createTerminalFixedPanelTab({ terminalId: "term_1" });
    const state = createEmptyFixedPanelTabsState({
      secondary: {
        activeTabId: terminalTab.id,
        isOpen: true,
        tabs: [terminalTab],
      },
    });

    expect(
      syncTerminalTabsInFixedPanelState({
        state,
        pendingTerminalIds: NO_PENDING_TERMINALS,
        terminalSessions: [terminalSession({ id: "term_1" })],
      }),
    ).toBe(state);
  });

  it("keeps disconnected terminals in fixed panel state", () => {
    const disconnectedTerminal = createTerminalFixedPanelTab({
      terminalId: "term_disconnected",
    });
    const otherDisconnectedTerminal = createTerminalFixedPanelTab({
      terminalId: "term_other_disconnected",
    });
    const state = createEmptyFixedPanelTabsState({
      secondary: {
        activeTabId: disconnectedTerminal.id,
        isOpen: true,
        tabs: [disconnectedTerminal, otherDisconnectedTerminal],
      },
    });
    const nextState = syncTerminalTabsInFixedPanelState({
      state,
      pendingTerminalIds: NO_PENDING_TERMINALS,
      terminalSessions: [
        terminalSession({
          id: "term_disconnected",
          status: "disconnected",
        }),
        terminalSession({
          id: "term_other_disconnected",
          status: "disconnected",
        }),
      ],
    });

    expect(tabIds(nextState.secondary.tabs)).toEqual([
      "terminal:term_disconnected:none",
      "terminal:term_other_disconnected:none",
    ]);
    expect(nextState.secondary.activeTabId).toBe(disconnectedTerminal.id);
  });
});

it("returns to the source if session synchronization removes an active terminal before its close callback", () => {
  const source = createHostFilePreviewFixedPanelTab({
    environmentId: "env_1",
    threadId: "thr_1",
    tab: { path: "/source.txt", lineRange: null },
  });
  const neighbor = createHostFilePreviewFixedPanelTab({
    environmentId: "env_1",
    threadId: "thr_1",
    tab: { path: "/neighbor.txt", lineRange: null },
  });
  const terminal = createTerminalFixedPanelTab({ terminalId: "closing" });
  const state = openSecondaryPanelTabInState({
    state: createEmptyFixedPanelTabsState({
      secondary: {
        tabs: [source, neighbor],
        activeTabId: source.id,
        isOpen: true,
      },
    }),
    tab: terminal,
  });
  const next = syncTerminalTabsInFixedPanelState({
    state,
    pendingTerminalIds: NO_PENDING_TERMINALS,
    terminalSessions: [],
  });
  expect(next.secondary.activeTabId).toBe(source.id);
});

describe("scoped terminal tabs", () => {
  const projectA: PanelTerminalScope = {
    kind: "host_path",
    hostId: "host_1",
    cwd: "/a",
  };
  const projectB: PanelTerminalScope = {
    kind: "host_path",
    hostId: "host_1",
    cwd: "/b",
  };
  const fileTab = createHostFilePreviewFixedPanelTab({
    environmentId: "env_1",
    threadId: "thr_1",
    tab: { path: "/notes.md", lineRange: null },
  });

  function sessionIn(
    id: string,
    cwd: string,
    status: "running" | "exited" = "running",
  ) {
    return terminalSession({
      id,
      threadId: null,
      environmentId: null,
      hostId: "host_1",
      initialCwd: cwd,
      status,
    });
  }

  function ownTab(terminalId: string, scope: PanelTerminalScope) {
    return createTerminalFixedPanelTab({ terminalId, target: scope });
  }

  function stateWith(tabs: readonly FixedPanelTab[], activeTabId: string) {
    return createEmptyFixedPanelTabsState({
      secondary: { tabs, activeTabId, isOpen: true },
    });
  }

  it("never adds a tab for a session in its scope that it did not open", () => {
    const state = stateWith([fileTab], fileTab.id);
    const pluginSession = sessionIn("term_plugin", "/a");

    expect(
      syncScopedTerminalTabsInFixedPanelState({
        pendingTerminalIds: NO_PENDING_TERMINALS,
        scope: projectA,
        state,
        terminalSessions: [pluginSession],
      }),
    ).toBe(state);
    expect(
      buildScopedTerminalSecondaryFileTabs({
        orderedTabs: [fileTab],
        pendingTerminalIds: NO_PENDING_TERMINALS,
        scope: projectA,
        terminalSessions: [pluginSession],
      }),
    ).toEqual([fileTab]);
  });

  it("keeps its own tabs in order across a project switch and drops the ones that exited while hidden", () => {
    const first = ownTab("term_first", projectA);
    const second = ownTab("term_second", projectA);
    const state = stateWith([first, fileTab, second], first.id);
    const todaysPrune = pruneTerminalTabsInFixedPanelState({
      pendingTerminalIds: NO_PENDING_TERMINALS,
      state,
      terminalSessions: [],
    });

    const onB = syncScopedTerminalTabsInFixedPanelState({
      pendingTerminalIds: NO_PENDING_TERMINALS,
      scope: projectB,
      state,
      terminalSessions: [],
    });
    expect(tabIds(onB.secondary.tabs)).toEqual(tabIds(state.secondary.tabs));
    expect(onB.secondary.activeTabId).toBe(todaysPrune.secondary.activeTabId);
    expect(onB.secondary.isOpen).toBe(todaysPrune.secondary.isOpen);
    expect(
      syncScopedTerminalTabsInFixedPanelState({
        pendingTerminalIds: NO_PENDING_TERMINALS,
        scope: projectB,
        state: onB,
        terminalSessions: [],
      }),
    ).toBe(onB);
    expect(
      buildScopedTerminalSecondaryFileTabs({
        orderedTabs: [first, fileTab, second],
        pendingTerminalIds: NO_PENDING_TERMINALS,
        scope: projectB,
        terminalSessions: [],
      }),
    ).toEqual([fileTab]);

    const projectASessions = [
      sessionIn("term_first", "/a"),
      sessionIn("term_plugin", "/a"),
      sessionIn("term_second", "/a", "exited"),
    ];
    const backOnA = syncScopedTerminalTabsInFixedPanelState({
      pendingTerminalIds: NO_PENDING_TERMINALS,
      scope: projectA,
      state: onB,
      terminalSessions: projectASessions,
    });
    expect(backOnA.secondary.tabs).toEqual([first, fileTab]);
    expect(
      buildScopedTerminalSecondaryFileTabs({
        orderedTabs: [first, fileTab, second],
        pendingTerminalIds: NO_PENDING_TERMINALS,
        scope: projectA,
        terminalSessions: projectASessions,
      }),
    ).toEqual([first, fileTab]);
  });

  it("closes the active tab of a host-path terminal that exited and selects the tab today's prune selects", () => {
    const terminal = ownTab("term_exited", projectA);
    const state = openSecondaryPanelTabInState({
      state: stateWith([fileTab], fileTab.id),
      tab: terminal,
    });
    const sessions = [sessionIn("term_exited", "/a", "exited")];

    const next = syncScopedTerminalTabsInFixedPanelState({
      pendingTerminalIds: NO_PENDING_TERMINALS,
      scope: projectA,
      state,
      terminalSessions: sessions,
    });

    expect(next).toEqual(
      pruneTerminalTabsInFixedPanelState({
        pendingTerminalIds: NO_PENDING_TERMINALS,
        state,
        terminalSessions: sessions,
      }),
    );
    expect(next.secondary.activeTabId).toBe(fileTab.id);
  });

  it("gives a stored tab without a scope the scope of its live session and drops it otherwise", () => {
    const live = createTerminalFixedPanelTab({ terminalId: "term_live" });
    const gone = createTerminalFixedPanelTab({ terminalId: "term_gone" });

    const next = syncScopedTerminalTabsInFixedPanelState({
      pendingTerminalIds: NO_PENDING_TERMINALS,
      scope: projectA,
      state: stateWith([live, gone], live.id),
      terminalSessions: [sessionIn("term_live", "/a")],
    });

    expect(next.secondary.tabs).toEqual([ownTab("term_live", projectA)]);
    expect(next.secondary.activeTabId).toBe(live.id);
  });
});
