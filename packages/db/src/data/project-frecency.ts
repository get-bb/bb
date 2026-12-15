import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";
import { threads } from "../schema.js";

export const PROJECT_FRECENCY_HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;

export interface ListProjectFrecencyScoresByProjectIdsArgs {
  projectIds: readonly string[];
  nowMs?: number;
}

export function computeFrecencyContribution(
  activityAtMs: number,
  nowMs: number,
): number {
  const ageMs = Math.max(0, nowMs - activityAtMs);
  return Math.pow(2, -ageMs / PROJECT_FRECENCY_HALF_LIFE_MS);
}

export function computeProjectFrecencyScore(
  activityTimestampsMs: readonly number[],
  nowMs = Date.now(),
): number {
  let score = 0;
  for (const activityAtMs of activityTimestampsMs) {
    score += computeFrecencyContribution(activityAtMs, nowMs);
  }
  return score;
}

export function listProjectFrecencyScoresByProjectIds(
  db: DbQueryConnection,
  args: ListProjectFrecencyScoresByProjectIdsArgs,
): Map<string, number> {
  const byProjectId = new Map<string, number>();
  if (args.projectIds.length === 0) {
    return byProjectId;
  }

  const nowMs = args.nowMs ?? Date.now();
  const rows = db
    .select({
      projectId: threads.projectId,
      createdAt: threads.createdAt,
      latestAttentionAt: threads.latestAttentionAt,
    })
    .from(threads)
    .where(
      and(
        inArray(threads.projectId, [...args.projectIds]),
        isNull(threads.deletedAt),
        isNull(threads.parentThreadId),
        eq(threads.visibility, "visible"),
      ),
    )
    .all();

  for (const row of rows) {
    const activityAtMs = Math.max(row.createdAt, row.latestAttentionAt);
    const contribution = computeFrecencyContribution(activityAtMs, nowMs);
    byProjectId.set(
      row.projectId,
      (byProjectId.get(row.projectId) ?? 0) + contribution,
    );
  }

  return byProjectId;
}
