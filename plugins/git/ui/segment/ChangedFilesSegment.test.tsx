// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  ExperimentalEnvironmentState,
  ExperimentalThreadContextSegmentProps,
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
  GIT_SHOW_CHANGES_SETTING,
  gitFilesTag,
  type DiffFileEntry,
  type GitDiffRepo,
  type GitStatusRow,
} from "../../contract.js";
import { gitRpcContract } from "../../rpc-contract.js";
import { countOtherRepoChanges } from "../../server/other-repo-changes.js";
import {
  makeWorkspaceStatus,
  makeWorkspaceWorkingTree,
} from "../../testing.js";
import { GitChangesContextCardRow } from "../context-card/GitChangesContextCardRow.js";
import { DiffTab } from "../diff/DiffTab.js";
import {
  changedFilesSegmentPart,
  useChangedFilesSegmentVisible,
} from "./ChangedFilesSegment.js";

afterEach(cleanup);

let threadCount = 0;
let THREAD_ID = "thr-segment-0";

beforeEach(() => {
  threadCount += 1;
  THREAD_ID = `thr-segment-${threadCount}`;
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

const STATUS: Readonly<Record<string, GitStatusRow>> = {
  "env-a": { outcome: "available", workspace: dirty(5, 50, 9) },
  "env-b": { outcome: "available", workspace: dirty(2, 10, 1) },
  "env-clean": { outcome: "available", workspace: makeWorkspaceStatus() },
  "env-paused": { outcome: "failed", message: "Host is suspended" },
  "env-multi": { outcome: "available", workspace: dirty(2, 10, 1) },
  "env-multi-2": { outcome: "available", workspace: dirty(1, 2, 0) },
  "env-clean-other": { outcome: "available", workspace: makeWorkspaceStatus() },
  "env-later-other": { outcome: "available", workspace: makeWorkspaceStatus() },
  "env-folder-other": {
    outcome: "not_applicable",
    reason: "non_git_environment",
    message: "Not a git repository",
  },
};

const SHARED_REPO: GitDiffRepo = {
  label: "../shared",
  rootPath: "/work/shared",
  source: "folder",
  error: null,
};

const MULTI_REPOS: readonly GitDiffRepo[] = [
  { label: "", rootPath: "/work/env-multi/app", source: "main", error: null },
  SHARED_REPO,
];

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
  } satisfies DiffFileEntry;
}

const SHARED_UNCOMMITTED: readonly DiffFileEntry[] = [
  changed("../shared/lib.ts", 5, 2),
  changed("../shared/new.ts", 7, 0),
];

const MULTI_UNCOMMITTED: Readonly<Record<string, readonly DiffFileEntry[]>> = {
  "env-multi": [
    changed("src/file-0.ts", 6, 1),
    changed("src/file-1.ts", 4, 0),
    ...SHARED_UNCOMMITTED,
  ],
  "env-multi-2": [changed("src/file-0.ts", 2, 0), ...SHARED_UNCOMMITTED],
  "env-clean-other": [...SHARED_UNCOMMITTED],
  "env-folder-other": [...SHARED_UNCOMMITTED],
};

const REPOS_BY_ENV: Readonly<Record<string, readonly GitDiffRepo[]>> = {
  "env-multi": MULTI_REPOS,
  "env-multi-2": MULTI_REPOS,
  "env-clean-other": MULTI_REPOS,
  "env-later-other": MULTI_REPOS,
  "env-folder-other": [SHARED_REPO],
};

const laterEdits = new Map<string, readonly DiffFileEntry[]>();
afterEach(() => laterEdits.clear());

function thread(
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

function environments(): Record<string, ExperimentalEnvironmentState> {
  return Object.fromEntries(
    Object.keys(STATUS).map((id): [string, ExperimentalEnvironmentState] => [
      id,
      {
        status: "ready",
        environment: {
          ...makeEnvironment({
            id,
            path: `/work/${id}/app`,
            branchName: `bb/${id}`,
          }),
          label: "Worktree",
          workspaceTag: `app/bb/${id}`,
          unavailableLabel: id === "env-paused" ? "Paused" : null,
          host: null,
        },
      },
    ]),
  );
}

function uncommittedFiles(environmentId: string) {
  return {
    outcome: "available" as const,
    files: [
      ...(MULTI_UNCOMMITTED[environmentId] ?? []),
      ...(laterEdits.get(environmentId) ?? []),
    ],
    truncated: false,
    shortstat: "",
    mergeBaseRef: null,
    initialPatches: [],
    repos: [...(REPOS_BY_ENV[environmentId] ?? [])],
  };
}

function options(workEnvironmentIds: readonly string[]) {
  const rpc: Partial<PluginRpcTestHandlers<typeof gitRpcContract>> = {
    status: ({ keys }) =>
      Object.fromEntries(
        keys.map((key): [string, GitStatusRow] => [
          key,
          STATUS[key] ?? { outcome: "failed", message: "unknown" },
        ]),
      ),
    repos: ({ environmentId }) => ({
      repos: (REPOS_BY_ENV[environmentId] ?? []).map(
        ({ label, rootPath, source }) => ({
          label,
          rootPath,
          source,
        }),
      ),
    }),
    files: ({ environmentId }) => uncommittedFiles(environmentId),
    otherRepoChanges: ({ keys }) =>
      Object.fromEntries(
        keys.map((key) => [
          key,
          {
            repos: (REPOS_BY_ENV[key] ?? []).some(
              (repo) => repo.source !== "main",
            )
              ? countOtherRepoChanges(uncommittedFiles(key))
              : null,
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
    settings: { [GIT_SHOW_CHANGES_SETTING]: true },
    sdk: {
      environments: { get: async () => ({ path: "/work/app" }) },
    } as never,
    threads: thread(workEnvironmentIds),
    environments: environments(),
  };
}

function VisibleProbe({ visible }: { visible: boolean }) {
  return <output aria-label="Segment visible">{String(visible)}</output>;
}

function segmentVisible() {
  return screen.getByRole("status", { name: "Segment visible" }).textContent;
}

const Summary = changedFilesSegmentPart("summary");
const Details = changedFilesSegmentPart("details", ({ input }) => (
  <span
    data-testid="worktree-badges"
    data-environment-id={input.environmentId}
  />
));
const Action = changedFilesSegmentPart("action");

function Segment({ expanded }: { expanded: boolean }) {
  const props: ExperimentalThreadContextSegmentProps = {
    threadId: THREAD_ID,
    projectId: "proj-1",
    environment: null,
    segments: [{ key: "bb--git/changed-files", pluginId: "bb--git" }],
    isExpanded: expanded,
    onToggle: () => {},
    toggleRef: () => {},
    collapseRef: () => {},
  };
  const visible = useChangedFilesSegmentVisible(props);
  return (
    <>
      <VisibleProbe visible={visible} />
      <Summary {...props} />
      <Action {...props} />
      <Details {...props} />
      <DiffTab threadId={THREAD_ID} environment={null} />
    </>
  );
}

function renderSegment(workEnvironmentIds: readonly string[], expanded = true) {
  return renderSlot(
    { component: () => <Segment expanded={expanded} /> },
    {},
    options(workEnvironmentIds),
  );
}

describe("the changed-files line of a thread that runs in an environment", () => {
  it("reads that environment alone, as before, and draws the usual line and card row, whatever worktrees the thread also made", async () => {
    const props: ExperimentalThreadContextSegmentProps = {
      threadId: THREAD_ID,
      projectId: "proj-1",
      environment: { id: "env-b" },
      segments: [{ key: "bb--git/changed-files", pluginId: "bb--git" }],
      isExpanded: false,
      onToggle: () => {},
      toggleRef: () => {},
      collapseRef: () => {},
    };
    function Bound() {
      const visible = useChangedFilesSegmentVisible(props);
      return (
        <>
          <VisibleProbe visible={visible} />
          <Summary {...props} />
          <GitChangesContextCardRow
            threadId={THREAD_ID}
            projectId="proj-1"
            environment={{ id: "env-b" }}
          />
        </>
      );
    }
    const rendered = renderSlot(
      { component: Bound },
      {},
      options(["env-a", "env-multi"]),
    );

    expect(
      await screen.findByRole("button", {
        name: "Changed files: Uncommitted, 2 files, +10 -1",
      }),
    ).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(segmentVisible()).toBe("true");
    expect(rendered.container.textContent).not.toContain("worktree");
    expect(
      rendered.rpcCalls
        .map((call) => [call.method, JSON.stringify(call.input)].join(" "))
        .sort(),
    ).toEqual(['repos {"environmentId":"env-b"}', 'status {"keys":["env-b"]}']);
  });
});

describe("the changed-files line of a thread that runs in no environment", () => {
  it("adds up the worktrees that have changes, and opens the Diff tab on the one picked", async () => {
    const rendered = renderSegment(["env-a", "env-clean", "env-b"]);

    const summary = await screen.findByRole("button", {
      name: "Changed files: 2 worktrees, 7 files, +60 -10",
    });
    expect(summary.textContent).toContain("2 worktrees");
    expect(segmentVisible()).toBe("true");
    const rows = [
      ...rendered.container.querySelectorAll("[data-worktree-changes]"),
    ];
    expect(
      rows.map((row) => row.getAttribute("data-worktree-changes")),
    ).toEqual(["env-a", "env-b"]);
    expect(rows[1]?.textContent).toContain("bb/env-b");
    expect(rows[1]?.textContent).toContain("2 files");
    expect(screen.getByRole("button", { name: "Worktree" }).textContent).toBe(
      "bb/env-a",
    );

    fireEvent.click(rows[1] as Element);

    expect(rendered.experimental_panelCalls).toEqual([
      {
        method: "openTab",
        options: {
          tab: {
            id: "diff",
            context: { kind: "thread" },
            availability: "fixed",
          },
        },
      },
    ]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Worktree" }).textContent).toBe(
        "bb/env-b",
      ),
    );
  });

  it("is the usual line, with its files, when only one worktree has changes", async () => {
    const rendered = renderSegment(["env-clean", "env-b"]);

    expect(
      await screen.findByRole("button", {
        name: "Changed files: Uncommitted, 2 files, +10 -1",
      }),
    ).toBeTruthy();
    expect(
      rendered.container.querySelectorAll("[data-worktree-changes]"),
    ).toHaveLength(0);
    fireEvent.keyDown(await screen.findByRole("button", { name: "Worktree" }), {
      key: "Enter",
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "bb/env-clean" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Worktree" }).textContent).toBe(
        "bb/env-clean",
      ),
    );
    fireEvent.click(await screen.findByRole("button", { name: /file-1\.ts/u }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Worktree" }).textContent).toBe(
        "bb/env-b",
      ),
    );
    expect(rendered.experimental_panelCalls).toHaveLength(1);
  });

  it("names a paused worktree without counting it, lists it with its state, and is hidden when nothing changed", async () => {
    const paused = renderSegment(["env-paused", "env-a"]);
    const summary = await screen.findByRole("button", {
      name: "Changed files: 1 worktree, 5 files, +50 -9, 1 paused",
    });
    expect(summary.textContent).toContain("1 worktree · ");
    expect(summary.textContent).toContain(" · 1 paused");
    expect(
      [...paused.container.querySelectorAll("[data-worktree-changes]")].map(
        (row) => row.textContent,
      ),
    ).toEqual(["bb/env-a5 files, +50 -9", "bb/env-pausedPaused"]);
    expect(
      paused.rpcCalls.filter(
        (call) =>
          call.method !== "status" &&
          JSON.stringify(call.input).includes("env-paused"),
      ),
    ).toEqual([]);
    paused.unmount();

    renderSegment(["env-clean", "env-paused"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(segmentVisible()).toBe("false");
    expect(screen.queryByRole("button", { name: /Changed files/u })).toBeNull();
  });
});

describe("worktrees whose environments hold several git repositories", () => {
  it("counts every repository of each worktree in the line and its rows", async () => {
    const rendered = renderSegment(["env-a", "env-multi"], true);

    expect(
      await screen.findByRole("button", {
        name: "Changed files: 2 worktrees, 9 files, +72 -12",
      }),
    ).toBeTruthy();
    expect(
      [...rendered.container.querySelectorAll("[data-worktree-changes]")].map(
        (row) => row.textContent,
      ),
    ).toEqual(["bb/env-a5 files, +50 -9", "bb/env-multi4 files, +22 -3"]);
    expect(
      [...rendered.container.querySelectorAll("[data-worktree-changes]")].map(
        (row) =>
          row
            .querySelector('[data-testid="worktree-badges"]')
            ?.getAttribute("data-environment-id"),
      ),
    ).toEqual(["env-a", "env-multi"]);
  });

  it("counts a folder that two worktrees share once in the total, and in each worktree's own row", async () => {
    const rendered = renderSegment(["env-multi", "env-multi-2"]);

    expect(
      await screen.findByRole("button", {
        name: "Changed files: 2 worktrees, 5 files, +24 -3",
      }),
    ).toBeTruthy();
    expect(
      [...rendered.container.querySelectorAll("[data-worktree-changes]")].map(
        (row) => row.textContent,
      ),
    ).toEqual(["bb/env-multi4 files, +22 -3", "bb/env-multi-23 files, +14 -2"]);
  });

  it("keeps the worktree total when the only changed worktree has other repositories, so their files are not dropped", async () => {
    renderSegment(["env-clean", "env-multi"]);
    expect(
      await screen.findByRole("button", {
        name: "Changed files: 1 worktree, 4 files, +22 -3",
      }),
    ).toBeTruthy();
  });

  it("shows the segment when a worktree has a clean main repo and dirty otherRepos", async () => {
    const rendered = renderSegment(["env-clean-other"]);

    expect(
      await screen.findByRole("button", {
        name: "Changed files: 1 worktree, 2 files, +12 -2",
      }),
    ).toBeTruthy();
    await waitFor(() => expect(segmentVisible()).toBe("true"));
    expect(
      [...rendered.container.querySelectorAll("[data-worktree-changes]")].map(
        (row) => row.textContent,
      ),
    ).toEqual(["bb/env-clean-other2 files, +12 -2"]);
  });

  it("shows the segment once a worktree's other repo changes while its main repo stays clean", async () => {
    const rendered = renderSegment(["env-later-other"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(segmentVisible()).toBe("false");

    laterEdits.set("env-later-other", SHARED_UNCOMMITTED);
    await rendered.experimental_invalidateRpc([gitFilesTag("env-later-other")]);

    expect(
      await screen.findByRole("button", {
        name: "Changed files: 1 worktree, 2 files, +12 -2",
      }),
    ).toBeTruthy();
    expect(segmentVisible()).toBe("true");
  });

  it("shows the segment when a not_applicable folder worktree has dirty otherRepos", async () => {
    const rendered = renderSegment(["env-folder-other"]);

    expect(
      await screen.findByRole("button", {
        name: "Changed files: 1 worktree, 2 files, +12 -2",
      }),
    ).toBeTruthy();
    await waitFor(() => expect(segmentVisible()).toBe("true"));
    expect(
      [...rendered.container.querySelectorAll("[data-worktree-changes]")].map(
        (row) => row.textContent,
      ),
    ).toEqual(["bb/env-folder-other2 files, +12 -2"]);
  });
});

describe("the card row of a thread that runs in no environment", () => {
  it("draws no total for several worktrees, since the Worktrees section lists each", async () => {
    const rendered = renderSlot(
      {
        component: () => (
          <>
            <Segment expanded={false} />
            <GitChangesContextCardRow
              threadId={THREAD_ID}
              projectId="proj-1"
              environment={null}
            />
          </>
        ),
      },
      {},
      options(["env-clean", "env-b", "env-a"]),
    );

    expect(
      await screen.findByRole("button", {
        name: /Changed files: 2 worktrees/u,
      }),
    ).toBeTruthy();
    expect(rendered.container.textContent).not.toContain("Changes");
    expect(screen.queryByTitle(/All changes/u)).toBeNull();
  });

  it("draws a lone worktree as its own row, which opens the Diff tab on it", async () => {
    const rendered = renderSlot(
      {
        component: () => (
          <GitChangesContextCardRow
            threadId={THREAD_ID}
            projectId="proj-1"
            environment={null}
          />
        ),
      },
      {},
      options(["env-b"]),
    );

    const row = await screen.findByRole("button", { name: /env-b/u });
    await waitFor(() =>
      expect(row.textContent).toMatch(/^bb\/env-b\+\d+ -\d+$/u),
    );
    fireEvent.click(row);
    expect(rendered.experimental_panelCalls).toMatchObject([
      { method: "openTab", options: { tab: { id: GIT_DIFF_TAB_ID } } },
    ]);
  });
});
