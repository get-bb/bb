import { describe, expect, it, vi } from "vitest";
import {
  createTerminalFixedPanelTab,
  createWorkspaceFilePreviewFixedPanelTab,
} from "@bb/client-core";
import { makeTerminalSession } from "@/test/fixtures/terminal-sessions";
import { renderHookStatically } from "@/test/render-hook-statically";
import {
  NO_WORKSPACE_TAGS,
  usePanelTabPresenter,
} from "./usePanelTabPresenter";

vi.mock("@/hooks/queries/plugin-settings-queries", () => ({
  usePluginList: () => ({ data: undefined }),
}));
vi.mock("@/hooks/queries/plugin-catalog-queries", () => ({
  usePluginCatalogSearch: () => ({ data: undefined }),
}));

const TAGS = new Map([
  ["env_a", "bee:repo/feature-a"],
  ["env_b", "bee:repo/feature-b"],
]);

function fileTab(environmentId: string, ref: "working-tree" | "head") {
  return createWorkspaceFilePreviewFixedPanelTab({
    environmentId,
    projectId: null,
    tab: {
      lineRange: null,
      path: "src/a.ts",
      source: { kind: ref },
      statusLabel: null,
    },
  });
}

function present(workspaceTags: ReadonlyMap<string, string>) {
  const running = makeTerminalSession({
    id: "term_running",
    environmentId: "env_a",
    status: "running",
    title: "zsh",
  });
  const exited = makeTerminalSession({
    id: "term_exited",
    environmentId: "env_b",
    status: "exited",
    title: "zsh",
  });
  const elsewhere = makeTerminalSession({
    id: "term_elsewhere",
    environmentId: "env_untagged",
    status: "running",
    title: "zsh",
  });
  const tabs = [
    createTerminalFixedPanelTab({ terminalId: running.id }),
    createTerminalFixedPanelTab({ terminalId: exited.id }),
    createTerminalFixedPanelTab({ terminalId: elsewhere.id }),
    fileTab("env_a", "working-tree"),
    fileTab("env_b", "head"),
  ];
  const presentTab = renderHookStatically(() =>
    usePanelTabPresenter({
      tabs,
      terminalsById: new Map(
        [running, exited, elsewhere].map((session) => [session.id, session]),
      ),
      pluginActions: [],
      workspaceTags,
    }),
  );
  return tabs.map((tab) => {
    const { label, statusLabel } = presentTab(tab);
    return statusLabel === null ? label : `${label} (${statusLabel})`;
  });
}

describe("panel tab titles", () => {
  it("titles a terminal tab with its worktree and tags a file tab with it, next to their own status", () => {
    expect(present(TAGS)).toEqual([
      "bee:repo/feature-a",
      "bee:repo/feature-b (exited)",
      "zsh",
      "a.ts (bee:repo/feature-a)",
      "a.ts (bee:repo/feature-b · HEAD)",
    ]);
  });

  it("adds nothing when no tags are given", () => {
    expect(present(NO_WORKSPACE_TAGS)).toEqual([
      "zsh",
      "zsh (exited)",
      "zsh",
      "a.ts",
      "a.ts (HEAD)",
    ]);
  });
});
