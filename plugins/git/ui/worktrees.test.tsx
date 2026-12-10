// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExperimentalEnvironmentState,
  ExperimentalThreadState,
} from "@get-bb/plugin-sdk/app";
import {
  renderSlot,
  type PluginRpcTestHandlers,
} from "@get-bb/plugin-sdk/testing/app";
import {
  makeEnvironment,
  makeThreadWithRuntime,
} from "@bb/test-helpers/domain-fixtures";
import {
  GIT_DIFF_TAB_ID,
  type DiffFileEntry,
  type GitDiffRepo,
  type GitStatusRow,
} from "../contract.js";
import { gitRpcContract } from "../rpc-contract.js";
import { countOtherRepoChanges } from "../server/other-repo-changes.js";
import { makeWorkspaceStatus, makeWorkspaceWorkingTree } from "../testing.js";
import { WorktreesContextCardSection } from "./context-card/WorktreesContextCardSection.js";
import { DiffTab } from "./diff/DiffTab.js";
import { useDiffTabVisible } from "./diff/diff-tab-visible.js";
import { WorktreesInfoSection } from "./info/WorktreesInfoSection.js";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    range: { startIndex: 0, endIndex: count - 1 },
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        start: index * 40,
      })),
    getTotalSize: () => count * 40,
    measureElement: () => {},
    scrollToIndex: () => {},
  }),
}));

afterEach(cleanup);

let threadCount = 0;
let THREAD_ID = "thr-worktrees-0";
const resume = vi.fn(async () => ({}));

beforeEach(() => {
  threadCount += 1;
  THREAD_ID = `thr-worktrees-${threadCount}`;
  resume.mockClear();
});

function dirty(files: number, insertions: number, deletions: number) {
  return makeWorkspaceStatus({
    workingTree: makeWorkspaceWorkingTree({
      hasUncommittedChanges: true,
      state: "dirty_uncommitted",
      insertions,
      deletions,
      files: Array.from({ length: files }, (_, index) => ({
        path: `src/file-${index}.ts`,
        status: "M" as const,
        insertions: 1,
        deletions: 0,
      })),
    }),
  });
}

interface Fixture {
  machine: string;
  name: string;
  environmentName?: string;
  unavailable?: string;
  status?: GitStatusRow;
  repos?: readonly GitDiffRepo[];
  uncommitted?: readonly DiffFileEntry[];
}

function repo(label: string, source: GitDiffRepo["source"]): GitDiffRepo {
  return { label, rootPath: `/work/repos/${label}`, source, error: null };
}

function changed(path: string, additions: number, deletions: number) {
  return {
    path,
    previousPath: null,
    changeKind: "modified" as const,
    additions,
    deletions,
    binary: false,
    origin: "tracked" as const,
    loadMode: "auto" as const,
    revision: `rev-${path}`,
  };
}

const FIXTURES: Readonly<Record<string, Fixture>> = {
  "env-ui": {
    machine: "bee",
    name: "bb/auth-ui",
    environmentName: "Auth UI",
    status: { outcome: "available", workspace: dirty(3, 48, 6) },
  },
  "env-flaky": {
    machine: "chinamax",
    name: "bb/flaky",
    status: { outcome: "available", workspace: dirty(4, 12, 4) },
  },
  "env-clean": {
    machine: "bee",
    name: "bb/clean",
    status: { outcome: "available", workspace: makeWorkspaceStatus() },
  },
  "env-multi": {
    machine: "bee",
    name: "mono/feature",
    status: { outcome: "available", workspace: dirty(2, 10, 1) },
    repos: [
      { ...repo("", "main"), rootPath: "/work/env-multi" },
      repo("../shared", "folder"),
    ],
    uncommitted: [
      changed("src/file-0.ts", 6, 1),
      changed("src/file-1.ts", 4, 0),
      changed("../shared/lib.ts", 5, 2),
      changed("../shared/new.ts", 7, 0),
    ],
  },
  "env-folder": {
    machine: "bee",
    name: "repos",
    status: {
      outcome: "not_applicable",
      reason: "non_git_environment",
      message: "Not a git repository.",
    },
    repos: [repo("api", "discovered"), repo("web", "discovered")],
    uncommitted: [changed("api/a.ts", 3, 1), changed("web/b.ts", 4, 0)],
  },
  "env-paused": { machine: "xmimea", name: "bb/e2e", unavailable: "Paused" },
  "env-setup": {
    machine: "chinamax",
    name: "bb/retry",
    unavailable: "Setting up",
  },
  "env-offline": {
    machine: "macbook",
    name: "docs/auth",
    unavailable: "Offline",
  },
};

function environments(): Record<string, ExperimentalEnvironmentState> {
  return Object.fromEntries(
    Object.entries(FIXTURES).map(
      ([id, fixture]): [string, ExperimentalEnvironmentState] => [
        id,
        {
          status: "ready",
          environment: {
            ...makeEnvironment({
              id,
              name: fixture.environmentName ?? null,
              path: `/work/${id}`,
              branchName: fixture.name.split("/").slice(1).join("/") || null,
            }),
            label: "Worktree",
            workspaceTag: `${fixture.machine}:${fixture.name}`,
            unavailableLabel: fixture.unavailable ?? null,
            host: {
              id: `host-${fixture.machine}`,
              name: fixture.machine,
              connected: fixture.unavailable !== "Offline",
              local: false,
              named: true,
              machineProvider: null,
              icon: "machine:unknown",
            },
          },
        },
      ],
    ),
  );
}

function threads(
  workEnvironmentIds: readonly string[],
): Record<string, ExperimentalThreadState> {
  return {
    [THREAD_ID]: {
      status: "ready",
      thread: {
        ...makeThreadWithRuntime({ id: THREAD_ID, environmentId: null }),
        workEnvironmentIds,
      },
    },
  };
}

function uncommittedFiles(environmentId: string) {
  return {
    outcome: "available" as const,
    files: [...(FIXTURES[environmentId]?.uncommitted ?? [])],
    truncated: false,
    shortstat: "",
    mergeBaseRef: null,
    initialPatches: [],
    repos: [...(FIXTURES[environmentId]?.repos ?? [])],
  };
}

function options(workEnvironmentIds: readonly string[]) {
  const rpc: Partial<PluginRpcTestHandlers<typeof gitRpcContract>> = {
    status: ({ keys }) =>
      Object.fromEntries(
        keys.map((key): [string, GitStatusRow] => [
          key,
          FIXTURES[key]?.status ?? { outcome: "failed", message: "unknown" },
        ]),
      ),
    repos: ({ environmentId }) => ({
      repos: (FIXTURES[environmentId]?.repos ?? []).map(
        ({ label, rootPath, source }) => ({ label, rootPath, source }),
      ),
    }),
    files: ({ environmentId }) => uncommittedFiles(environmentId),
    otherRepoChanges: ({ keys }) =>
      Object.fromEntries(
        keys.map((key) => [
          key,
          {
            repos: (FIXTURES[key]?.repos ?? []).some(
              (repo) => repo.source !== "main",
            )
              ? countOtherRepoChanges(uncommittedFiles(key))
              : null,
          },
        ]),
      ),
    patches: ({ keys }) =>
      Object.fromEntries(
        keys.map((key) => [
          key,
          {
            outcome: "not_applicable" as const,
            reason: "non_git_environment" as const,
            message: "No patch in this test.",
          },
        ]),
      ),
    viewed: () => ({ files: [] }),
    branches: () => ({
      branches: [],
      branchesTruncated: false,
      remoteBranches: [],
      remoteBranchesTruncated: false,
      selectedBranch: null,
    }),
  };
  return {
    rpc: rpc as PluginRpcTestHandlers<typeof gitRpcContract>,
    experimental_rpcContract: gitRpcContract,
    pluginId: "bb--git",
    sdk: {
      environments: { get: async () => ({ path: "/work/app" }) },
      hosts: { experimental_resume: resume },
    } as never,
    threads: threads(workEnvironmentIds),
    environments: environments(),
  };
}

interface RecordedRpcCalls {
  rpcCalls: readonly { method: string; input: unknown }[];
}

function callsAbout(rendered: RecordedRpcCalls, environmentId: string) {
  return rendered.rpcCalls.filter((call) =>
    JSON.stringify(call.input).includes(`"${environmentId}"`),
  );
}

function rows(): string[] {
  return [...document.querySelectorAll("[data-worktree]")].map(
    (row) => row.textContent ?? "",
  );
}

function renderCard(workEnvironmentIds: readonly string[]) {
  return renderSlot(
    { component: WorktreesContextCardSection },
    { threadId: THREAD_ID, projectId: "proj-1", environment: null },
    options(workEnvironmentIds),
  );
}

function renderDiff(workEnvironmentIds: readonly string[]) {
  return renderSlot(
    { component: DiffTab },
    { threadId: THREAD_ID, environment: null },
    options(workEnvironmentIds),
  );
}

describe("the Worktrees section of the thread context card", () => {
  it("lists usable worktrees first, each with its machine, and its uncommitted lines or the state that stops bb reading it", async () => {
    const rendered = renderCard([
      "env-paused",
      "env-ui",
      "env-setup",
      "env-clean",
      "env-flaky",
    ]);

    await waitFor(() =>
      expect(rows()).toEqual([
        "bee:bb/auth-ui+48 -6",
        "bee:bb/clean",
        "chinamax:bb/flaky+12 -4",
        "xmimea:bb/e2ePaused",
        "chinamax:bb/retrySetting up",
      ]),
    );
    expect(screen.getByText("Worktrees")).toBeTruthy();
    expect(callsAbout(rendered, "env-paused")).toEqual([]);
    expect(callsAbout(rendered, "env-setup")).toEqual([]);
  });

  it("opens the Diff tab on the worktree whose row is clicked", async () => {
    const card = renderCard(["env-ui", "env-flaky"]);
    fireEvent.click(await screen.findByRole("button", { name: /bb\/flaky/ }));

    expect(card.experimental_panelCalls).toMatchObject([
      { method: "openTab", options: { tab: { id: GIT_DIFF_TAB_ID } } },
    ]);
    cleanup();
    renderDiff(["env-ui", "env-flaky"]);
    expect(
      (await screen.findByRole("button", { name: "Worktree" })).textContent,
    ).toBe("chinamax:bb/flaky");
  });

  it("draws nothing and reads nothing for a thread that runs in an environment or made no worktree", async () => {
    const bound = renderSlot(
      { component: WorktreesContextCardSection },
      {
        threadId: THREAD_ID,
        projectId: "proj-1",
        environment: { id: "env-ui" },
      },
      options(["env-flaky"]),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(bound.container.textContent).toBe("");
    expect(bound.rpcCalls).toEqual([]);
    cleanup();

    const empty = renderCard([]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(empty.container.textContent).toBe("");
    expect(empty.rpcCalls).toEqual([]);
  });

  it("checks the Diff tab of a thread that runs in an environment with that environment's status alone, whatever worktrees it also made", async () => {
    function Visible() {
      const visible = useDiffTabVisible({
        threadId: THREAD_ID,
        environment: { id: "env-ui" },
      });
      return <output>{String(visible)}</output>;
    }
    const rendered = renderSlot(
      { component: Visible },
      {},
      options(["env-flaky", "env-multi"]),
    );
    await waitFor(() =>
      expect(rendered.rpcCalls.map((call) => call.method)).toContain("status"),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("status").textContent).toBe("true");
    expect(rendered.rpcCalls).toEqual([
      { method: "status", input: { keys: ["env-ui"] } },
    ]);
  });
});

describe("a worktree whose environment holds several git repositories", () => {
  it("adds the uncommitted changes of its other repositories to its own, and counts a folder of repositories by what is inside it", async () => {
    const rendered = renderCard(["env-multi", "env-folder", "env-ui"]);

    await waitFor(() =>
      expect(rows()).toEqual([
        "bee:mono/feature+22 -3",
        "bee:repos+7 -1",
        "bee:bb/auth-ui+48 -6",
      ]),
    );
    expect(
      callsAbout(rendered, "env-ui").filter((call) => call.method === "files"),
    ).toEqual([]);
  });

  it("shows its files under a heading for each repository when it is picked in the Diff tab", async () => {
    renderDiff(["env-ui", "env-multi", "env-folder"]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Worktree" }).textContent).toBe(
        "bee:bb/auth-ui",
      ),
    );
    await screen.findByTestId("git-diff-toolbar-selector-slot");
    fireEvent.keyDown(screen.getByRole("button", { name: "Worktree" }), {
      key: "Enter",
    });
    await waitFor(() =>
      expect(
        screen.getAllByRole("menuitem").map((item) => item.textContent),
      ).toEqual([
        "bee:bb/auth-ui3 files +48 -6",
        "bee:mono/feature4 files +22 -3",
        "bee:repos2 files +7 -1",
      ]),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: /mono\/feature/ }));
    const headers = () =>
      [...document.querySelectorAll("[data-repo-header]")].map((header) =>
        header.getAttribute("data-repo-header"),
      );
    await waitFor(() =>
      expect(headers()).toEqual(["/work/env-multi", "/work/repos/../shared"]),
    );

    fireEvent.keyDown(screen.getByRole("button", { name: "Worktree" }), {
      key: "Enter",
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: /repos/ }));
    await waitFor(() =>
      expect(headers()).toEqual(["/work/repos/api", "/work/repos/web"]),
    );
  });
});

describe("the Worktrees section of the Info tab", () => {
  it("groups worktrees by machine with the machine's state, and resumes a paused machine only when asked", async () => {
    const rendered = renderSlot(
      { component: WorktreesInfoSection },
      { threadId: THREAD_ID, projectId: "proj-1", environment: null },
      options([
        "env-ui",
        "env-clean",
        "env-flaky",
        "env-paused",
        "env-offline",
      ]),
    );

    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(
      [...document.querySelectorAll("[data-worktree-machine]")].map(
        (line) => line.textContent,
      ),
    ).toEqual(["bee", "chinamax", "xmimeaPausedResume", "macbookOffline"]);
    expect(screen.getByText("on 4 machines")).toBeTruthy();
    expect(rows()[0]).toBe("Auth UI3 files +48 -6");
    expect(rows()[1]).toBe("clean");
    expect(rows()[3]).toBe("e2ePaused");
    expect(resume).not.toHaveBeenCalled();
    expect(callsAbout(rendered, "env-paused")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(resume).toHaveBeenCalledWith({ hostId: "host-xmimea" });
  });

  it("names the only machine in the heading, and shows a worktree's branch and folder only when it is opened", async () => {
    renderSlot(
      { component: WorktreesInfoSection },
      { threadId: THREAD_ID, projectId: "proj-1", environment: null },
      options(["env-ui", "env-clean"]),
    );

    await waitFor(() =>
      expect(rows()).toEqual(["Auth UI3 files +48 -6", "clean"]),
    );
    expect(
      [...document.querySelectorAll("[data-worktree-machine]")].map(
        (line) => line.textContent,
      ),
    ).toEqual(["bee"]);
    expect(document.querySelector("[data-worktree-details]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Auth UI/ }));
    expect(
      await screen.findByRole("button", { name: "Copy directory" }),
    ).toBeTruthy();
  });
});

describe("the Diff tab's worktree selector", () => {
  it("opens on the first worktree with changes, lists every worktree with its changes or state, and remembers the pick", async () => {
    const rendered = renderDiff([
      "env-clean",
      "env-flaky",
      "env-ui",
      "env-paused",
    ]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Worktree" }).textContent).toBe(
        "chinamax:bb/flaky",
      ),
    );

    fireEvent.keyDown(screen.getByRole("button", { name: "Worktree" }), {
      key: "Enter",
    });
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "bee:bb/clean",
      "chinamax:bb/flaky4 files +12 -4",
      "bee:bb/auth-ui3 files +48 -6",
      "xmimea:bb/e2ePaused",
    ]);

    const paused = items[3];
    if (paused === undefined) throw new Error("no paused worktree listed");
    fireEvent.click(paused);
    expect(await screen.findByText("xmimea is paused")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Worktree" }).textContent).toBe(
      "xmimea:bb/e2e",
    );
    expect(callsAbout(rendered, "env-paused")).toEqual([]);
    expect(resume).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(resume).toHaveBeenCalledWith({ hostId: "host-xmimea" });
  });
});
