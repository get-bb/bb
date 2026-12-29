// @vitest-environment jsdom

import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { makeWorkspaceStatus } from "../testing.js";
import { gitStatusTag } from "../contract.js";
import { useGitStatus } from "./queries.js";
import { gitApp, gitService } from "./test-thread-context.js";

afterEach(cleanup);

function Status() {
  const { workspace, errorMessage } = useGitStatus("env-1");
  return (
    <output aria-label="status">
      {workspace?.branch.currentBranch ?? "none"}|{errorMessage ?? "ok"}
    </output>
  );
}

it("keeps the last known status when a refresh fails", async () => {
  let fail = false;
  const service = gitService({
    status: ({ keys }) =>
      Object.fromEntries(
        keys.map((key) => [
          key,
          fail
            ? { outcome: "failed" as const, message: "git timed out" }
            : {
                outcome: "available" as const,
                workspace: makeWorkspaceStatus({
                  branch: {
                    currentBranch: "feature",
                    defaultBranch: "main",
                  },
                }),
              },
        ]),
      ),
  });
  const rendered = renderSlot(
    { component: Status },
    {},
    {
      services: [service],
      pluginId: "bb--git",
      appContext: gitApp,
    },
  );
  const status = () =>
    screen.getByRole("status", { name: "status" }).textContent;
  await waitFor(() => expect(status()).toBe("feature|ok"));

  fail = true;
  service.refreshTags([gitStatusTag("env-1")]);
  await rendered.settled();

  await waitFor(() => expect(status()).toBe("feature|git timed out"));
});
