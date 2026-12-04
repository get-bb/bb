import { describe, expect, it } from "vitest";
import {
  describeThreadEnvironments,
  listThreadEnvironments,
  NOTHING_MADE_TEXT,
  type ThreadEnvironmentSource,
} from "./thread-environments.js";

function source(
  overrides: Partial<ThreadEnvironmentSource>,
): ThreadEnvironmentSource {
  return {
    machines: async () => [],
    environments: async () => [],
    machineName: async (hostId) => `name-of-${hostId}`,
    ...overrides,
  };
}

const worktree = {
  id: "env_1",
  name: "fix",
  hostId: "host_a",
  path: "/work/fix",
  status: "ready",
  environmentProviderId: "git-worktree",
};

describe("what the thread_environments tool lists", () => {
  it("is nothing for a thread that has made nothing, and nothing without a thread", async () => {
    const none = await listThreadEnvironments(source({}), "thr_1");
    expect(none).toEqual({ machines: [], environments: [] });
    expect(describeThreadEnvironments(none)).toBe(NOTHING_MADE_TEXT);
    expect(
      await listThreadEnvironments(
        source({ environments: async () => [worktree] }),
        undefined,
      ),
    ).toEqual({ machines: [], environments: [] });
  });

  it("names each machine the thread made with its state, and each environment with its machine, state and path, without the removed ones", async () => {
    const made = await listThreadEnvironments(
      source({
        machines: async (threadId) => [
          {
            id: "host_a",
            name: `tests-of-${threadId}`,
            status: "connected",
            lifecycle: { phase: "active", suspendedAt: null },
          },
          {
            id: "host_b",
            name: "paused",
            status: "disconnected",
            lifecycle: { phase: "active", suspendedAt: 5 },
          },
          {
            id: "host_c",
            name: "starting",
            status: "disconnected",
            lifecycle: { phase: "creating", suspendedAt: null },
          },
        ],
        environments: async () => [
          worktree,
          {
            id: "env_2",
            name: null,
            hostId: "host_z",
            path: null,
            status: "creating",
            environmentProviderId: null,
          },
          { ...worktree, id: "env_3", status: "destroyed" },
        ],
      }),
      "thr_1",
    );

    expect(made.environments.map((environment) => environment.id)).toEqual([
      "env_1",
      "env_2",
    ]);
    expect(describeThreadEnvironments(made).split("\n")).toEqual([
      "machine tests-of-thr_1 (id host_a): online",
      "machine paused (id host_b): paused, wakes on the next command",
      "machine starting (id host_c): creating",
      'git-worktree "fix" (id env_1) on machine tests-of-thr_1: ready, at /work/fix',
      "environment (id env_2) on machine name-of-host_z: creating",
      "bb removes these after this thread is archived or deleted. Remove one sooner with hosts.delete or environments.delete.",
    ]);
  });
});
