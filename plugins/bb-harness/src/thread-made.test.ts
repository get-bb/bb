import { describe, expect, it } from "vitest";
import { describeThreadMade, type ThreadMadeSource } from "./thread-made.js";

function source(overrides: Partial<ThreadMadeSource>): ThreadMadeSource {
  return {
    machines: async () => [],
    environments: async () => [],
    machineName: async (hostId) => `name-of-${hostId}`,
    ...overrides,
  };
}

describe("what a thread is told it has made", () => {
  it("is nothing when the thread has made nothing", async () => {
    expect(await describeThreadMade(source({}), "thr_1")).toBe("");
  });

  it("names each machine with its state and each environment with its machine, state and path", async () => {
    const text = await describeThreadMade(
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
          {
            id: "env_1",
            name: "fix",
            hostId: "host_a",
            path: "/work/fix",
            status: "ready",
            environmentProviderId: "git-worktree",
          },
          {
            id: "env_2",
            name: null,
            hostId: "host_z",
            path: null,
            status: "creating",
            environmentProviderId: null,
          },
        ],
      }),
      "thr_1",
    );

    expect(text.split("\n")).toEqual([
      "What this thread made",
      "bb removes these after this thread is archived or deleted. Remove one sooner with hosts.delete or environments.delete.",
      "- machine tests-of-thr_1 (id host_a): online",
      "- machine paused (id host_b): paused, wakes on the next command",
      "- machine starting (id host_c): creating",
      '- git-worktree "fix" (id env_1) on machine tests-of-thr_1: ready, at /work/fix',
      "- environment (id env_2) on machine name-of-host_z: creating",
    ]);
  });
});
