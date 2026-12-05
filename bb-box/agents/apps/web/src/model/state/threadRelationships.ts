import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2ThreadProjection,
  type ThreadId,
} from "@bb-box/agents-shared/types";

import type { EnvironmentThreadShell, ThreadRuntimeSummary } from "./models.ts";

/** The status of the run that holds the thread's activity, while one does. */
export const threadActivityStatusOf = (
  thread: Pick<EnvironmentThreadShell, "runtime">,
): ThreadRuntimeSummary["status"] | null =>
  thread.runtime != null && thread.runtime.activeRunId !== null
    ? thread.runtime.status
    : null;

/** How the thread's work stands: its active run's status, else its latest run's, else idle. */
const threadStatusOf = (
  thread: Pick<EnvironmentThreadShell, "runtime">,
): ThreadRuntimeSummary["status"] => thread.runtime?.status ?? "idle";

export type ThreadRelationshipKind =
  | "parent"
  | "fork"
  | "subagent"
  | "transfer";

export interface ThreadRelationshipNode {
  readonly threadId: ThreadId;
  readonly thread: EnvironmentThreadShell | null;
  readonly missing: boolean;
}

export interface ThreadRelationshipEdge {
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly kind: ThreadRelationshipKind;
  readonly status: string | null;
}

export interface ThreadRelationshipGraph {
  readonly nodes: ReadonlyMap<ThreadId, ThreadRelationshipNode>;
  readonly edges: ReadonlyArray<ThreadRelationshipEdge>;
}

export interface ThreadRelationshipWalkRow {
  readonly threadId: ThreadId;
  readonly fromThreadId: ThreadId;
  readonly depth: number;
  readonly edge: ThreadRelationshipEdge;
}

function edgeKey(edge: ThreadRelationshipEdge): string {
  return `${edge.sourceThreadId}\u001f${edge.targetThreadId}\u001f${edge.kind}`;
}

export function deriveThreadRelationshipGraph(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** The thread's own relationships, once its state is held: the sub-threads it started. */
  readonly owner: {
    readonly threadId: ThreadId;
    readonly subagents: ReadonlyArray<{
      readonly childThreadId: ThreadId | null;
      readonly status: OrchestrationV2ThreadProjection["subagents"][number]["status"];
    }>;
  } | null;
}): ThreadRelationshipGraph {
  const threadsById = new Map<ThreadId, EnvironmentThreadShell>();
  for (const thread of input.threads) {
    // Callers order shells from most to least authoritative. In particular,
    // live shells precede archived snapshots, which may still contain a stale
    // copy during archive refresh.
    if (!threadsById.has(thread.id)) {
      threadsById.set(thread.id, thread);
    }
  }
  const threads = [...threadsById.values()];
  const nodes = new Map<ThreadId, ThreadRelationshipNode>(
    threads.map((thread) => [
      thread.id,
      { threadId: thread.id, thread, missing: false },
    ]),
  );
  const edgesByKey = new Map<string, ThreadRelationshipEdge>();
  const ensureNode = (threadId: ThreadId) => {
    if (!nodes.has(threadId)) {
      nodes.set(threadId, { threadId, thread: null, missing: true });
    }
  };
  const addEdge = (edge: ThreadRelationshipEdge) => {
    ensureNode(edge.sourceThreadId);
    ensureNode(edge.targetThreadId);
    edgesByKey.set(
      edgeKey(edge),
      edge.kind === "subagent" && edge.status === "rolled_back"
        ? { ...edge, status: "interrupted" }
        : edge,
    );
  };

  for (const thread of threads) {
    const parentThreadId = thread.lineage.parentThreadId;
    if (parentThreadId === null) continue;
    addEdge({
      sourceThreadId: parentThreadId,
      targetThreadId: thread.id,
      kind:
        thread.lineage.relationshipToParent === "subagent"
          ? "subagent"
          : "fork",
      status: threadStatusOf(thread),
    });
  }

  if (input.owner !== null) {
    const ownerThreadId = input.owner.threadId;
    for (const subagent of input.owner.subagents) {
      if (subagent.childThreadId === null) continue;
      const child = threadsById.get(subagent.childThreadId);
      addEdge({
        sourceThreadId: ownerThreadId,
        targetThreadId: subagent.childThreadId,
        kind: "subagent",
        status:
          (child === undefined ? null : threadActivityStatusOf(child)) ??
          (child?.latestRun != null &&
          !isOrchestrationV2WorkActive(subagent.status)
            ? child.latestRun.status
            : subagent.status),
      });
    }
  }

  return { nodes, edges: [...edgesByKey.values()] };
}

export function immediateThreadRelationships(
  graph: ThreadRelationshipGraph,
  threadId: ThreadId,
): ReadonlyArray<ThreadRelationshipWalkRow> {
  const visited = new Set<ThreadId>();
  const rows: ThreadRelationshipWalkRow[] = [];

  for (const edge of graph.edges) {
    const relatedId =
      edge.sourceThreadId === threadId
        ? edge.targetThreadId
        : edge.targetThreadId === threadId
          ? edge.sourceThreadId
          : null;
    if (relatedId === null || visited.has(relatedId)) continue;
    visited.add(relatedId);
    rows.push({ threadId: relatedId, fromThreadId: threadId, depth: 1, edge });
  }

  return rows;
}

export function isParentThreadRelationship(
  edge: ThreadRelationshipEdge,
  currentThreadId: ThreadId,
): boolean {
  return edge.kind !== "transfer" && edge.targetThreadId === currentThreadId;
}

export function threadRelationshipRowStatus(
  graph: ThreadRelationshipGraph,
  row: Pick<ThreadRelationshipWalkRow, "threadId" | "edge">,
): string | null {
  if (
    row.edge.kind === "transfer" ||
    row.threadId === row.edge.targetThreadId
  ) {
    return row.edge.status;
  }
  const thread = graph.nodes.get(row.threadId)?.thread;
  return thread == null ? null : threadStatusOf(thread);
}

function threadCreatedAtMillis(
  node: ThreadRelationshipNode | undefined,
): number | null {
  const createdAt = node?.thread?.createdAt;
  if (typeof createdAt !== "string") return null;
  const millis = Date.parse(createdAt);
  return Number.isFinite(millis) ? millis : null;
}

/**
 * Web-specific by design: the panel pins the parent row first and a distinct
 * merge-back target second so their actions stay where the user expects, and
 * only then falls back to newest-created-first. Mobile does not share that
 * exception, so this is not the canonical relationship order and should not be
 * reused as one.
 */
export function orderWebThreadLineageRows(input: {
  readonly graph: ThreadRelationshipGraph;
  readonly rows: ReadonlyArray<ThreadRelationshipWalkRow>;
  readonly currentThreadId: ThreadId;
  readonly mergeTargetThreadId: ThreadId | null;
}): ReadonlyArray<ThreadRelationshipWalkRow> {
  const pinRank = (row: ThreadRelationshipWalkRow): number => {
    if (isParentThreadRelationship(row.edge, input.currentThreadId)) return 0;
    if (row.threadId === input.mergeTargetThreadId) return 1;
    return 2;
  };

  return [...input.rows].sort((left, right) => {
    const rankDelta = pinRank(left) - pinRank(right);
    if (rankDelta !== 0) return rankDelta;
    const leftCreatedAt = threadCreatedAtMillis(
      input.graph.nodes.get(left.threadId),
    );
    const rightCreatedAt = threadCreatedAtMillis(
      input.graph.nodes.get(right.threadId),
    );
    if (leftCreatedAt !== rightCreatedAt) {
      if (leftCreatedAt === null) return 1;
      if (rightCreatedAt === null) return -1;
      return rightCreatedAt - leftCreatedAt;
    }
    return left.threadId < right.threadId
      ? -1
      : left.threadId > right.threadId
        ? 1
        : 0;
  });
}
