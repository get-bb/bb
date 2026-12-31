// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Shell } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { fakeService } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { Git, type WorkspaceStatus } from "@get-bb/plugins/git";
import {
  PullRequestStatus,
  type PullRequest,
} from "@get-bb/plugins/github-pr-status";
import { useWorkspaceChanges, useWorkspacePullRequests } from "./reads.js";

afterEach(cleanup);

const totals = {
  insertions: 3,
  deletions: 1,
  lineStatsComplete: true,
  fileCount: 1,
};
const workspace: WorkspaceStatus = {
  workingTree: {
    ...totals,
    files: [],
    hasUncommittedChanges: true,
    state: "dirty_uncommitted",
  },
  checkout: { kind: "branch", branchName: "fix", headSha: null },
  branch: { currentBranch: "fix", defaultBranch: "main" },
  mergeBase: null,
  allChanges: totals,
};
const pullRequest: PullRequest = {
  number: 7,
  title: "Fix it",
  state: "open",
  url: "https://example.com/7",
  baseRefName: "main",
  headRefName: "fix",
  updatedAt: "2026-12-28T00:00:00.000Z",
  autoMerge: false,
  inMergeQueue: null,
  checks: {
    state: "failing",
    totalCount: 1,
    passedCount: 0,
    failedCount: 1,
    pendingCount: 0,
  },
  review: { state: "none", reviewRequestCount: 0 },
  mergeability: { state: "blocked", mergeStateStatus: null, mergeable: null },
  attention: "checks_failed",
};

function Rows() {
  const changes = useWorkspaceChanges(["env_1", "env_2"]);
  const pullRequests = useWorkspacePullRequests(["env_1", "env_2"]);
  return <output>{JSON.stringify([[...changes], [...pullRequests]])}</output>;
}

it("reads changes and pull requests for each workspace and skips the ones that have none", async () => {
  const app = await loadPluginApp(
    async () => ({
      default: definePlugin({
        inject: [Shell],
        optional: [Git, PullRequestStatus],
        apply(ctx) {
          ctx.shell.navPanel.add({
            id: "rows",
            title: "Rows",
            icon: "Folder",
            path: "rows",
            component: Rows,
          });
        },
      }),
    }),
    {
      pluginId: "conductor",
    },
  );
  renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      services: [
        fakeService(Git, {
          status: () => ({
            env_1: { outcome: "available", workspace },
            env_2: { outcome: "failed", message: "Git status unavailable." },
          }),
        }),
        fakeService(PullRequestStatus, {
          pullRequests: () => ({
            env_1: { outcome: "absent" },
            env_2: { outcome: "available", pullRequest },
          }),
        }),
      ],
    },
  );
  await screen.findByText(
    JSON.stringify([
      [["env_1", { insertions: 3, deletions: 1, branch: "fix" }]],
      [
        [
          "env_2",
          {
            number: 7,
            title: "Fix it",
            url: "https://example.com/7",
            state: "open",
            needsAttention: true,
          },
        ],
      ],
    ]),
  );
});
