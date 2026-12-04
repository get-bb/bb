import { describe, expect, it } from "vitest";
import {
  ALL_ENVIRONMENTS_LIMIT,
  describeEnvironment,
  listEnvironments,
  type EnvironmentRecord,
  type EnvironmentSource,
} from "./environment-list.js";

const worktree: EnvironmentRecord = {
  id: "env_1",
  name: "fix",
  hostId: "host_a",
  path: "/work/fix",
  status: "ready",
  environmentProviderId: "git-worktree",
  heldBy: "thread:thr_1",
};

const starting: EnvironmentRecord = {
  id: "env_2",
  name: null,
  hostId: "host_z",
  path: null,
  status: "creating",
  environmentProviderId: null,
  heldBy: "thread:thr_1",
};

const someoneElses: EnvironmentRecord = {
  id: "env_3",
  name: "theirs",
  hostId: "host_a",
  path: "/work/theirs",
  status: "ready",
  environmentProviderId: "git-worktree",
  heldBy: null,
};

function source(overrides: Partial<EnvironmentSource>): EnvironmentSource {
  return {
    madeBy: async () => [],
    all: async () => [],
    ...overrides,
  };
}

const machineName = (hostId: string): string => `name-of-${hostId}`;

describe("the environments the machines tool lists", () => {
  it("are none for a thread that has made none, and none without a thread", async () => {
    expect(
      await listEnvironments({
        source: source({}),
        threadId: "thr_1",
        all: false,
        machineName,
      }),
    ).toEqual({ environments: [], more: false });
    expect(
      await listEnvironments({
        source: source({ madeBy: async () => [worktree] }),
        threadId: undefined,
        all: false,
        machineName,
      }),
    ).toEqual({ environments: [], more: false });
  });

  it("are the ones this thread made, each with its machine, state and path, without the removed ones", async () => {
    const asked: string[] = [];
    const listing = await listEnvironments({
      source: source({
        madeBy: async (threadId) => {
          asked.push(threadId);
          return [worktree, starting, { ...worktree, status: "destroyed" }];
        },
      }),
      threadId: "thr_1",
      all: false,
      machineName,
    });

    expect(asked).toEqual(["thr_1"]);
    expect(listing.more).toBe(false);
    expect(listing.environments.map(describeEnvironment)).toEqual([
      'git-worktree "fix" (id env_1) on machine name-of-host_a: ready, at /work/fix, made by this thread',
      "environment (id env_2) on machine name-of-host_z: creating, made by this thread",
    ]);
  });

  it("are every environment when all are asked for, marking this thread's own and saying when there are more", async () => {
    const few = await listEnvironments({
      source: source({ all: async () => [worktree, someoneElses] }),
      threadId: "thr_1",
      all: true,
      machineName,
    });
    expect(few.more).toBe(false);
    expect(
      few.environments.map((environment) => [
        environment.id,
        environment.madeByThisThread,
      ]),
    ).toEqual([
      ["env_1", true],
      ["env_3", false],
    ]);

    const limits: number[] = [];
    const many = await listEnvironments({
      source: source({
        all: async (limit) => {
          limits.push(limit);
          return Array.from({ length: limit }, (_, index) => ({
            ...someoneElses,
            id: `env_${index}`,
          }));
        },
      }),
      threadId: "thr_1",
      all: true,
      machineName,
    });
    expect(limits).toEqual([ALL_ENVIRONMENTS_LIMIT + 1]);
    expect(many.environments).toHaveLength(ALL_ENVIRONMENTS_LIMIT);
    expect(many.more).toBe(true);
  });
});
