import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "@bb-box/agents-shared/types";
import * as DateTime from "effect/DateTime";

import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
  orderWebThreadLineageRows,
  threadRelationshipRowStatus,
} from "./threadRelationships.ts";

/**
 * Rows as the tests wrote them in Agents' shell terms (`activityRunStatus`, `status`,
 * `latestRunId`, date-times) as the app's rows: the activity run's status is the runtime's while
 * it holds an active run, the latest run's otherwise.
 */
function asShells(threads: ReadonlyArray<Record<string, unknown>>): never {
  return threads.map((thread) => {
    const {
      activityRunStatus,
      status,
      latestRunId,
      createdAt,
      updatedAt,
      ...rest
    } = thread;
    const hasRun =
      latestRunId != null || (status !== undefined && status !== "idle");
    const runtimeStatus = activityRunStatus ?? (hasRun ? status : undefined);
    return {
      ...rest,
      latestRun: hasRun ? { runId: latestRunId ?? "run-latest", status } : null,
      runtime:
        runtimeStatus === undefined
          ? null
          : {
              status: runtimeStatus,
              activeRunId: activityRunStatus == null ? null : "run-active",
            },
      ...(createdAt === undefined
        ? {}
        : { createdAt: DateTime.formatIso(createdAt as DateTime.Utc) }),
      ...(updatedAt === undefined
        ? {}
        : { updatedAt: DateTime.formatIso(updatedAt as DateTime.Utc) }),
    };
  }) as never;
}

describe("thread relationships", () => {
  it.each([
    ["running", "completed"],
    ["completed", "running"],
    ["running", "running"],
    ["completed", "completed"],
    ["waiting", "failed"],
    ["interrupted", "pending"],
  ])("keeps parent %s independent of child %s", (parentStatus, childStatus) => {
    const parent = ThreadId.make("parent");
    const child = ThreadId.make("child");
    const graph = deriveThreadRelationshipGraph({
      threads: asShells([
        {
          id: parent,
          activityRunStatus: parentStatus,
          status: "cancelled",
          lineage: { parentThreadId: null },
        },
        {
          id: child,
          activityRunStatus: childStatus,
          lineage: { parentThreadId: parent, relationshipToParent: "fork" },
        },
      ]),
      owner: null,
    });
    expect(
      threadRelationshipRowStatus(
        graph,
        immediateThreadRelationships(graph, child)[0]!,
      ),
    ).toBe(parentStatus);
    expect(
      threadRelationshipRowStatus(
        graph,
        immediateThreadRelationships(graph, parent)[0]!,
      ),
    ).toBe(childStatus);
  });

  it("does not label a missing parent with its child's running status", () => {
    const parent = ThreadId.make("missing-parent");
    const child = ThreadId.make("child");
    const graph = deriveThreadRelationshipGraph({
      threads: asShells([
        {
          id: child,
          status: "running",
          lineage: { parentThreadId: parent, relationshipToParent: "subagent" },
        },
      ]),
      owner: null,
    });
    expect(
      threadRelationshipRowStatus(
        graph,
        immediateThreadRelationships(graph, child)[0]!,
      ),
    ).toBeNull();
  });

  it("keeps an older activity run visible over a newer cancelled run", () => {
    const parent = ThreadId.make("thread-parent");
    const child = ThreadId.make("thread-child");
    const graph = deriveThreadRelationshipGraph({
      threads: asShells([
        {
          id: child,
          title: "Active child",
          activityRunStatus: "running",
          status: "cancelled",
          forkedFrom: { type: "run", threadId: parent, runId: "run-parent" },
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent",
          },
        },
      ]),
      owner: null,
    });

    expect(graph.edges).toEqual([
      expect.objectContaining({ targetThreadId: child, status: "running" }),
    ]);
  });

  it("combines subagent edges with archived shell state", () => {
    const parent = ThreadId.make("thread-parent");
    const child = ThreadId.make("thread-child");
    const graph = deriveThreadRelationshipGraph({
      threads: asShells([
        {
          id: parent,
          title: "Parent",
          status: "completed",
          archivedAt: null,
          forkedFrom: null,
          lineage: {
            rootThreadId: parent,
            parentThreadId: null,
            relationshipToParent: null,
          },
        },
        {
          id: child,
          title: "Subagent",
          status: "completed",
          archivedAt: "2026-06-24T00:00:00.000Z",
          forkedFrom: null,
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent",
          },
        },
      ]),
      owner: {
        threadId: parent,
        subagents: [{ childThreadId: child, status: "completed" }],
      },
    });

    expect(graph.nodes.get(child)?.thread?.archivedAt).not.toBeNull();
    expect(graph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceThreadId: parent,
          targetThreadId: child,
          kind: "subagent",
        }),
      ]),
    );
  });

  it.each([
    ["running", "running", "running"],
    ["waiting", "completed", "waiting"],
    [null, "queued", "queued"],
    [null, "failed", "failed"],
    [null, "interrupted", "interrupted"],
    [null, "cancelled", "cancelled"],
    [null, "completed", "completed"],
    [null, "rolled_back", "interrupted"],
  ])(
    "shows child activity %s and latest status %s as %s after its delegated task settled",
    (childActivity, childStatus, expected) => {
      const parent = ThreadId.make("thread-parent");
      const child = ThreadId.make("thread-child");
      const graph = deriveThreadRelationshipGraph({
        threads: asShells([
          {
            id: parent,
            status: "completed",
            forkedFrom: null,
            lineage: { parentThreadId: null },
          },
          {
            id: child,
            status: childStatus,
            activityRunStatus: childActivity,
            latestRunId: "run-child-followup",
            forkedFrom: null,
            lineage: {
              parentThreadId: parent,
              relationshipToParent: "subagent",
            },
          },
        ]),
        owner: {
          threadId: parent,
          subagents: [{ childThreadId: child, status: "completed" }],
        },
      });

      const row = immediateThreadRelationships(graph, parent)[0]!;
      expect(threadRelationshipRowStatus(graph, row)).toBe(expected);
    },
  );

  it("keeps the live shell when an archived snapshot contains the same thread id", () => {
    const parent = ThreadId.make("thread-parent");
    const staleParent = ThreadId.make("thread-stale-parent");
    const child = ThreadId.make("thread-child");
    const liveChild = {
      id: child,
      title: "Live child",
      status: "running",
      archivedAt: null,
      forkedFrom: { type: "run", threadId: parent, runId: "run-live" },
      lineage: {
        rootThreadId: parent,
        parentThreadId: parent,
        relationshipToParent: "fork",
      },
    } as const;
    const staleArchivedChild = {
      ...liveChild,
      title: "Stale archived child",
      status: "completed",
      archivedAt: "2026-06-24T00:00:00.000Z",
      forkedFrom: { type: "run", threadId: staleParent, runId: "run-stale" },
      lineage: {
        rootThreadId: staleParent,
        parentThreadId: staleParent,
        relationshipToParent: "fork",
      },
    } as const;

    const graph = deriveThreadRelationshipGraph({
      threads: asShells([liveChild, staleArchivedChild]),
      owner: null,
    });

    expect(graph.nodes.get(child)?.thread).toMatchObject({
      title: "Live child",
      runtime: { status: "running" },
      archivedAt: null,
    });
    expect(graph.edges).toEqual([
      expect.objectContaining({
        sourceThreadId: parent,
        targetThreadId: child,
      }),
    ]);
    expect(graph.nodes.has(staleParent)).toBe(false);
  });
});

const current = ThreadId.make("thread-current");

function forkShell(input: {
  readonly id: ThreadId;
  readonly parentThreadId: ThreadId | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly status?: string;
}) {
  return {
    id: input.id,
    title: input.id,
    status: input.status ?? "completed",
    archivedAt: null,
    forkedFrom:
      input.parentThreadId === null
        ? null
        : {
            type: "run",
            threadId: input.parentThreadId,
            runId: `run-${input.id}`,
          },
    lineage: {
      rootThreadId: input.parentThreadId ?? input.id,
      parentThreadId: input.parentThreadId,
      relationshipToParent: input.parentThreadId === null ? null : "fork",
    },
    createdAt:
      input.createdAt === undefined
        ? undefined
        : DateTime.makeUnsafe(input.createdAt),
    updatedAt: DateTime.makeUnsafe(
      input.updatedAt ?? "2026-06-20T00:00:00.000Z",
    ),
  };
}

function orderedLineageIds(input: {
  readonly threads: ReadonlyArray<unknown>;
  readonly mergeTargetThreadId?: ThreadId | null;
  readonly owner?: unknown;
}): ReadonlyArray<ThreadId> {
  const graph = deriveThreadRelationshipGraph({
    threads: asShells(input.threads as never),
    owner: (input.owner ?? null) as never,
  });
  return orderWebThreadLineageRows({
    graph,
    rows: immediateThreadRelationships(graph, current),
    currentThreadId: current,
    mergeTargetThreadId: input.mergeTargetThreadId ?? null,
  }).map(({ threadId }) => threadId);
}

describe("web thread lineage ordering", () => {
  it("orders sibling forks newest created first", () => {
    const oldest = ThreadId.make("thread-fork-oldest");
    const middle = ThreadId.make("thread-fork-middle");
    const newest = ThreadId.make("thread-fork-newest");

    expect(
      orderedLineageIds({
        threads: [
          forkShell({
            id: current,
            parentThreadId: null,
            createdAt: "2026-06-01T00:00:00.000Z",
          }),
          forkShell({
            id: oldest,
            parentThreadId: current,
            createdAt: "2026-06-02T00:00:00.000Z",
          }),
          forkShell({
            id: middle,
            parentThreadId: current,
            createdAt: "2026-06-03T00:00:00.000Z",
          }),
          forkShell({
            id: newest,
            parentThreadId: current,
            createdAt: "2026-06-04T00:00:00.000Z",
          }),
        ],
      }),
    ).toEqual([newest, middle, oldest]);
  });

  it("does not reorder when related-thread activity arrives", () => {
    const first = ThreadId.make("thread-fork-a");
    const second = ThreadId.make("thread-fork-b");
    const third = ThreadId.make("thread-fork-c");
    const before = orderedLineageIds({
      threads: [
        forkShell({
          id: current,
          parentThreadId: null,
          createdAt: "2026-06-01T00:00:00.000Z",
        }),
        forkShell({
          id: first,
          parentThreadId: current,
          createdAt: "2026-06-02T00:00:00.000Z",
        }),
        forkShell({
          id: second,
          parentThreadId: current,
          createdAt: "2026-06-03T00:00:00.000Z",
        }),
        forkShell({
          id: third,
          parentThreadId: current,
          createdAt: "2026-06-04T00:00:00.000Z",
        }),
      ],
    });

    const after = orderedLineageIds({
      threads: [
        forkShell({
          id: second,
          parentThreadId: current,
          createdAt: "2026-06-03T00:00:00.000Z",
          updatedAt: "2026-07-30T00:00:00.000Z",
          status: "running",
        }),
        forkShell({
          id: third,
          parentThreadId: current,
          createdAt: "2026-06-04T00:00:00.000Z",
        }),
        forkShell({
          id: current,
          parentThreadId: null,
          createdAt: "2026-06-01T00:00:00.000Z",
        }),
        forkShell({
          id: first,
          parentThreadId: current,
          createdAt: "2026-06-02T00:00:00.000Z",
          updatedAt: "2026-07-31T00:00:00.000Z",
          status: "failed",
        }),
      ],
    });

    expect(before).toEqual([third, second, first]);
    expect(after).toEqual(before);
  });

  it("pins the parent first and a distinct merge-back target second", () => {
    const parent = ThreadId.make("thread-parent");
    const mergeTarget = ThreadId.make("thread-merge-target");
    const newestFork = ThreadId.make("thread-newest-fork");

    expect(
      orderedLineageIds({
        threads: [
          forkShell({
            id: parent,
            parentThreadId: null,
            createdAt: "2026-06-01T00:00:00.000Z",
          }),
          forkShell({
            id: current,
            parentThreadId: parent,
            createdAt: "2026-06-02T00:00:00.000Z",
          }),
          forkShell({
            id: mergeTarget,
            parentThreadId: current,
            createdAt: "2026-06-03T00:00:00.000Z",
          }),
          forkShell({
            id: newestFork,
            parentThreadId: current,
            createdAt: "2026-06-09T00:00:00.000Z",
          }),
        ],
        mergeTargetThreadId: mergeTarget,
      }),
    ).toEqual([parent, mergeTarget, newestFork]);
  });

  it("sinks missing nodes and shells without a decoded createdAt", () => {
    const missingChild = ThreadId.make("thread-missing-child");
    const undated = ThreadId.make("thread-undated-fork");
    const dated = ThreadId.make("thread-dated-fork");

    expect(
      orderedLineageIds({
        threads: [
          forkShell({
            id: current,
            parentThreadId: null,
            createdAt: "2026-06-01T00:00:00.000Z",
          }),
          forkShell({ id: undated, parentThreadId: current }),
          forkShell({
            id: dated,
            parentThreadId: current,
            createdAt: "2026-06-02T00:00:00.000Z",
          }),
        ],
        owner: {
          threadId: current,
          subagents: [{ childThreadId: missingChild, status: "completed" }],
        },
      }),
    ).toEqual([dated, missingChild, undated]);
  });

  it("breaks equal creation times by thread id", () => {
    const first = ThreadId.make("thread-fork-a");
    const second = ThreadId.make("thread-fork-b");
    const third = ThreadId.make("thread-fork-c");

    expect(
      orderedLineageIds({
        threads: [
          forkShell({
            id: current,
            parentThreadId: null,
            createdAt: "2026-06-01T00:00:00.000Z",
          }),
          forkShell({
            id: third,
            parentThreadId: current,
            createdAt: "2026-06-02T00:00:00.000Z",
          }),
          forkShell({
            id: first,
            parentThreadId: current,
            createdAt: "2026-06-02T00:00:00.000Z",
          }),
          forkShell({
            id: second,
            parentThreadId: current,
            createdAt: "2026-06-02T00:00:00.000Z",
          }),
        ],
      }),
    ).toEqual([first, second, third]);
  });
});
