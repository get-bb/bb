// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Shell } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { fakeService } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import {
  Git,
  PullRequestStatus,
  useWorkspaceChanges,
  useWorkspacePullRequests,
} from "./reads.js";

afterEach(cleanup);

function Rows() {
  const changes = useWorkspaceChanges(["env_1", "env_2"]);
  const pullRequests = useWorkspacePullRequests(["env_1", "env_2"]);
  return <output>{JSON.stringify([[...changes], [...pullRequests]])}</output>;
}

it("reads changes and pull requests for each workspace and skips the ones that have none", async () => {
  const app = await loadPluginApp(
    async () => ({
      default: definePlugin({
        inject: [Git, PullRequestStatus, Shell],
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
            env_1: {
              outcome: "available",
              workspace: {
                allChanges: { insertions: 3, deletions: 1 },
                branch: { currentBranch: "fix" },
              },
            },
            env_2: { outcome: "unavailable" },
          }),
        }),
        fakeService(PullRequestStatus, {
          pullRequests: () => ({
            env_1: { outcome: "none" },
            env_2: {
              outcome: "available",
              pullRequest: {
                number: 7,
                title: "Fix it",
                state: "OPEN",
                url: "https://example.com/7",
                attention: "checks_failed",
              },
            },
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
