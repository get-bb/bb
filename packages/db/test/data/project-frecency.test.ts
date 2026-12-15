import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { noopNotifier } from "../../src/notifier.js";
import { createProject } from "../../src/data/projects.js";
import {
  PROJECT_FRECENCY_HALF_LIFE_MS,
  computeProjectFrecencyScore,
  listProjectFrecencyScoresByProjectIds,
} from "../../src/data/project-frecency.js";
import {
  archiveThread,
  createThread,
  markThreadDeleted,
} from "../../src/data/threads.js";
import { upsertHost } from "../../src/data/hosts.js";
import { getOwnerUserId } from "../../src/data/users.js";
import { threads } from "../../src/schema.js";
import { createMigratedConnection } from "../../src/testing.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function setup() {
  const db = createMigratedConnection();
  const ownerUserId = getOwnerUserId(db);
  const host = upsertHost(db, noopNotifier, { name: "frecency-host" });
  const makeProject = (name: string) =>
    createProject(db, noopNotifier, {
      name,
      source: {
        type: "local_path",
        hostId: host.id,
        path: `/tmp/${name}`,
      },
    }).project;

  const makeThread = (
    projectId: string,
    activityAtMs: number,
    options: {
      parentThreadId?: string;
      visibility?: "visible" | "hidden";
    } = {},
  ) => {
    const thread = createThread(db, noopNotifier, {
      projectId,
      providerId: "codex",
      createdByUserId: ownerUserId,
      parentThreadId: options.parentThreadId,
      visibility: options.visibility,
    });
    db.update(threads)
      .set({
        createdAt: activityAtMs,
        latestAttentionAt: activityAtMs,
        updatedAt: activityAtMs,
      })
      .where(eq(threads.id, thread.id))
      .run();
    return thread;
  };

  return { db, makeProject, makeThread };
}

describe("project-frecency", () => {
  it("decays contributions exponentially with a 7-day half-life", () => {
    const now = 1_800_000_000_000;
    expect(computeProjectFrecencyScore([], now)).toBe(0);
    expect(computeProjectFrecencyScore([now], now)).toBeCloseTo(1, 6);
    expect(
      computeProjectFrecencyScore([now - PROJECT_FRECENCY_HALF_LIFE_MS], now),
    ).toBeCloseTo(0.5, 6);
    expect(
      computeProjectFrecencyScore(
        [now - 2 * PROJECT_FRECENCY_HALF_LIFE_MS],
        now,
      ),
    ).toBeCloseTo(0.25, 6);
  });

  it("prioritizes recent and frequent projects over single-use and stale projects", () => {
    const { db, makeProject, makeThread } = setup();
    const now = 1_800_000_000_000;

    const frequentRecent = makeProject("bb");
    const singleRecent = makeProject("obsidian");
    const staleFrequent = makeProject("old-repo");
    const unused = makeProject("empty");

    for (let day = 0; day < 5; day += 1) {
      makeThread(frequentRecent.id, now - day * DAY_MS);
    }
    makeThread(singleRecent.id, now - 5 * 60 * 1000);
    for (let i = 0; i < 20; i += 1) {
      makeThread(staleFrequent.id, now - 60 * DAY_MS);
    }

    const scores = listProjectFrecencyScoresByProjectIds(db, {
      projectIds: [
        frequentRecent.id,
        singleRecent.id,
        staleFrequent.id,
        unused.id,
      ],
      nowMs: now,
    });

    const bbScore = scores.get(frequentRecent.id) ?? 0;
    const obsidianScore = scores.get(singleRecent.id) ?? 0;
    const oldRepoScore = scores.get(staleFrequent.id) ?? 0;
    const unusedScore = scores.get(unused.id) ?? 0;

    expect(bbScore).toBeGreaterThan(obsidianScore);
    expect(obsidianScore).toBeGreaterThan(oldRepoScore);
    expect(oldRepoScore).toBeGreaterThan(unusedScore);
    expect(unusedScore).toBe(0);
  });

  it("counts archived threads at their real activity time and ignores deleted, hidden, and child threads", () => {
    const { db, makeProject, makeThread } = setup();
    const now = 1_800_000_000_000;

    const project = makeProject("bb");
    const archivedOld = makeThread(project.id, now - 14 * DAY_MS);
    archiveThread(db, noopNotifier, archivedOld.id);

    const activeParent = makeThread(project.id, now - 7 * DAY_MS);
    makeThread(project.id, now, { parentThreadId: activeParent.id });
    makeThread(project.id, now, { visibility: "hidden" });

    const deleted = makeThread(project.id, now);
    markThreadDeleted(db, noopNotifier, { threadId: deleted.id });

    const scores = listProjectFrecencyScoresByProjectIds(db, {
      projectIds: [project.id],
      nowMs: now,
    });

    expect(scores.get(project.id)).toBeCloseTo(0.75, 6);
  });
});
