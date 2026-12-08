import { describe, expect, it } from "vitest";
import {
  noopNotifier,
  updateHost,
  upsertHost,
  type EnvironmentRow,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import {
  toEnvironmentResponse,
  toEnvironmentResponses,
} from "../../../src/services/environments/environment-response.js";

function setupDb() {
  const db = createMigratedConnection();
  upsertHost(db, noopNotifier, { id: "host_1", name: "Host" });
  return db;
}

function makeRow(overrides: Partial<EnvironmentRow> = {}): EnvironmentRow {
  return {
    id: "env_1",
    name: null,
    projectId: "proj_1",
    hostId: "host_1",
    path: "/tmp/workspace",
    additionalPaths: [],
    setupFolderPaths: [],
    isGitRepo: true,
    isWorktree: false,
    branchName: "main",
    baseBranch: null,
    defaultBranch: "main",
    mergeBaseBranch: null,
    environmentProviderPluginId: null,
    environmentProviderId: null,
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    providerOwnsPath: false,
    heldBy: null,
    createPending: false,
    retireAt: null,
    teardownAttempt: 0,
    teardownStatus: null,
    teardownMessage: null,
    resource: null,
    ownerThreadId: null,
    attempt: 0,
    statusMessage: null,
    pendingLog: "",
    claimPath: null,
    status: "ready",
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

describe("toEnvironmentResponse", () => {
  it.each([
    [{}, "active"],
    [{ phase: "removing" }, "removing"],
    [{ phase: "removing", teardownStatus: "failed" }, "cleanup-failed"],
    [{ phase: "destroyed" }, "removed"],
    [{ destroyedAt: 1 }, "removed"],
  ] as const)(
    "reports host %o as hostLifecycle %s in single and batched reads",
    (hostUpdate, expected) => {
      const db = setupDb();
      updateHost(db, noopNotifier, "host_1", hostUpdate);
      expect(toEnvironmentResponse(db, makeRow()).hostLifecycle).toBe(expected);
      expect(
        toEnvironmentResponses(db, [makeRow()]).map((row) => row.hostLifecycle),
      ).toEqual([expected]);
    },
  );

  it("does not leak the row's internal ownership column", () => {
    expect(toEnvironmentResponse(setupDb(), makeRow())).not.toHaveProperty(
      "providerOwnsPath",
    );
  });
});
