import { describe, expect, it } from "vitest";
import type { Environment } from "@bb/domain";
import {
  formatEnvironmentDisplay,
  type EnvironmentDisplayHostContext,
  type EnvironmentDisplayProvider,
  type EnvironmentDisplayProviderLookup,
} from "../src/environment-display.js";

const localHostContext: EnvironmentDisplayHostContext = {
  locality: "local",
  identity: null,
};

const worktreeProvider: EnvironmentDisplayProvider = {
  id: "git-worktree",
  displayName: "Worktree",
  icon: "FolderGit",
};

const worktreeProviderLookup: EnvironmentDisplayProviderLookup = {
  status: "loaded",
  provider: worktreeProvider,
};

function makeEnvironment(overrides?: Partial<Environment>): Environment {
  return {
    id: "env_test",
    name: null,
    projectId: "proj_test",
    hostId: "host_test",
    path: "/workspace",
    additionalPaths: [],
    isGitRepo: true,
    isWorktree: false,
    baseBranch: null,
    branchName: null,
    defaultBranch: null,
    mergeBaseBranch: null,
    status: "ready",
    environmentProviderId: null,
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    managed: false,
    heldBy: null,
    statusMessage: null,
    workspaceProvisionType: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("formatEnvironmentDisplay", () => {
  describe("lifecycle", () => {
    it("reports an unavailable environment for a gone worktree instead of 'Provisioning' (#1789)", () => {
      const result = formatEnvironmentDisplay({
        environment: makeEnvironment({
          path: null,
          status: "destroyed",
          environmentProviderId: "git-worktree",
        }),
        host: localHostContext,
        providerLookup: worktreeProviderLookup,
      });
      expect(result.modeLabel).toBe("Environment unavailable");
      expect(result.compactModeLabel).toBe("Environment unavailable");
      expect(result.lifecycle).toBe("destroyed");
    });
  });
});
