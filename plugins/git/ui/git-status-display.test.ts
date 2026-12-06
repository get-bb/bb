import { describe, expect, it } from "vitest";
import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk";
import type { WorkspaceStatus } from "../contract.js";
import {
  makeWorkspaceMergeBase,
  makeWorkspaceStatus,
  makeWorkspaceWorkingTree,
} from "../testing.js";
import {
  getGitStatusDisplay,
  gitStatusErrorMessage,
} from "./git-status-display.js";

interface MakeStatusOptions {
  aheadCount?: number;
  behindCount?: number;
  changedFiles?: number;
  deletions?: number;
  insertions?: number;
  state: WorkspaceStatus["workingTree"]["state"];
}

function makeStatus(options: MakeStatusOptions): WorkspaceStatus {
  const aheadCount = options.aheadCount ?? 0;
  const behindCount = options.behindCount ?? 0;
  const hasUncommittedChanges =
    options.state === "untracked" ||
    options.state === "dirty_uncommitted" ||
    options.state === "dirty_and_committed_unmerged";
  const fileCount = options.changedFiles ?? 0;
  const files = Array.from({ length: fileCount }, (_, index) => ({
    path: `file-${index}.ts`,
    status: "M" as const,
    insertions: null,
    deletions: null,
  }));
  return makeWorkspaceStatus({
    workingTree: makeWorkspaceWorkingTree({
      hasUncommittedChanges,
      state: options.state,
      insertions: options.insertions ?? 0,
      deletions: options.deletions ?? 0,
      files,
    }),
    mergeBase: makeWorkspaceMergeBase({
      baseRef: "origin/main",
      aheadCount,
      behindCount,
      squashMergeCheckComplete: true,
      hasCommittedUnmergedChanges: aheadCount > 0,
    }),
  });
}

describe("workspace-status", () => {
  it("qualifies counts when squash detection could not finish", () => {
    const status = makeStatus({
      state: "committed_unmerged",
      aheadCount: 2,
      behindCount: 3,
    });
    if (!status.mergeBase) throw new Error("Missing comparison fixture");
    status.mergeBase.squashMergeCheckComplete = false;
    expect(getGitStatusDisplay(status, { showBranchComparison: true })).toEqual(
      {
        label: "Diverged",
        summary: "2 ahead, 3 behind relative to main",
        warning:
          "Squash-merge check incomplete; counts may include already-merged commits.",
      },
    );
  });

  it("reports a deleted workspace before the read error", () => {
    expect(
      getGitStatusDisplay(undefined, {
        errorMessage: "Environment unavailable",
        workspaceDeleted: true,
      }),
    ).toMatchObject({ label: "Unknown", summary: "Workspace not found." });
  });
});

describe("gitStatusErrorMessage", () => {
  it("shows the Git plugin's refusal message", () => {
    expect(
      gitStatusErrorMessage(
        new experimental_PluginRpcCallError({
          code: "conflict",
          message: "Workspace is still starting.",
        }),
      ),
    ).toBe("Workspace is still starting.");
  });

  it("hides transport and handler failures behind a generic message", () => {
    expect(
      gitStatusErrorMessage(
        new experimental_PluginRpcCallError({
          code: "transport_error",
          message: "bb connect hit a temporary problem",
        }),
      ),
    ).toBe("Workspace status unavailable.");
    expect(gitStatusErrorMessage(new Error("boom"))).toBe(
      "Workspace status unavailable.",
    );
    expect(gitStatusErrorMessage(null)).toBeNull();
  });
});
