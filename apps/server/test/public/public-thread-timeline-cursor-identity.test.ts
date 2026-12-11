import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { environments, updateThread } from "@bb/db";
import { defaultFeatureFlags, turnScope } from "@bb/domain";
import {
  threadTimelineResponseSchema,
  timelineTurnSummaryDetailsResponseSchema,
  type ThreadTimelineResponse,
  type TimelinePaginationCursor,
} from "@bb/server-contract";
import { readJson } from "../helpers/json.js";
import { seedEvent, seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const WORKSPACE = "/tmp/test-environment";

function seedThread(harness: TestAppHarness) {
  const { environment, thread } = seedThreadFixture(harness, {
    thread: { providerId: "codex" },
  });
  let sequence = 0;
  const append = (
    turnId: string,
    type: Parameters<typeof seedEvent>[1]["type"],
    data: Record<string, unknown>,
  ) => {
    sequence += 1;
    seedEvent(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      providerThreadId: "p1",
      scope: turnScope(turnId),
      sequence,
      type,
      data,
    });
  };
  for (let turn = 1; turn <= 4; turn += 1) {
    const turnId = `turn-${turn}`;
    append(turnId, "turn/started", {});
    append(turnId, "item/completed", {
      item: { type: "agentMessage", id: `${turnId}-answer`, text: `T${turn}` },
    });
    append(turnId, "turn/completed", { status: "completed" });
  }
  append("turn-5", "turn/started", {});
  append("turn-5", "item/completed", {
    item: {
      type: "fileChange",
      id: "edit",
      status: "completed",
      approvalStatus: null,
      changes: [{ path: `${WORKSPACE}/src/a.ts`, kind: "update", diff: "" }],
    },
  });
  append("turn-5", "turn/completed", { status: "completed" });
  return { environmentId: environment.id, threadId: thread.id };
}

async function readPage(
  harness: TestAppHarness,
  threadId: string,
  cursor: TimelinePaginationCursor | null,
): Promise<{ status: number; timeline: ThreadTimelineResponse | null }> {
  const query = new URLSearchParams({ includeNestedRows: "true" });
  if (cursor !== null) {
    query.set("beforeAnchorId", cursor.anchorId);
    query.set("beforeAnchorSeq", String(cursor.anchorSeq));
  }
  const response = await harness.app.request(
    `/api/v1/threads/${threadId}/timeline?${query}`,
  );
  return {
    status: response.status,
    timeline:
      response.status === 200
        ? threadTimelineResponseSchema.parse(await readJson(response))
        : null,
  };
}

async function olderCursorOf(
  harness: TestAppHarness,
  threadId: string,
): Promise<TimelinePaginationCursor> {
  const { timeline } = await readPage(harness, threadId, null);
  const cursor = timeline?.timelinePage.olderCursor ?? null;
  expect(cursor).not.toBeNull();
  return cursor!;
}

function editedPath(
  timeline: Pick<ThreadTimelineResponse, "rows"> | null,
): string | null {
  for (const row of timeline?.rows ?? []) {
    const rows = row.kind === "turn" ? (row.children ?? []) : [row];
    for (const child of rows) {
      if (child.kind === "work" && child.workKind === "file-change") {
        return child.change.path;
      }
    }
  }
  return null;
}

const SMALL_WINDOW = {
  featureFlags: { ...defaultFeatureFlags, timelineWindowEventBudget: 3 },
};

describe("timeline cursors follow the thread, not its name or workspace", () => {
  it("keeps an older-page cursor valid after the thread is renamed", async () => {
    await withTestHarness(SMALL_WINDOW, async (harness) => {
      const { threadId } = seedThread(harness);
      const cursor = await olderCursorOf(harness, threadId);
      const before = await readPage(harness, threadId, cursor);
      expect(before.status).toBe(200);

      updateThread(harness.db, harness.hub, threadId, { title: "Renamed" });

      const after = await readPage(harness, threadId, cursor);
      expect(after.status).toBe(200);
      expect(after.timeline?.rows).toEqual(before.timeline?.rows);
    });
  });

  it("keeps an older-page cursor valid after the workspace moves, and renders the new path", async () => {
    await withTestHarness(SMALL_WINDOW, async (harness) => {
      const { environmentId, threadId } = seedThread(harness);
      const latestBefore = await readPage(harness, threadId, null);
      expect(editedPath(latestBefore.timeline)).toBe("src/a.ts");
      const cursor = latestBefore.timeline?.timelinePage.olderCursor ?? null;
      expect(cursor).not.toBeNull();
      const before = await readPage(harness, threadId, cursor);
      expect(before.status).toBe(200);

      harness.db
        .update(environments)
        .set({ path: "/tmp/moved-environment" })
        .where(eq(environments.id, environmentId))
        .run();

      const after = await readPage(harness, threadId, cursor);
      expect(after.status).toBe(200);
      expect(after.timeline?.rows).toEqual(before.timeline?.rows);
      const latestAfter = await readPage(harness, threadId, null);
      expect(editedPath(latestAfter.timeline)).toBe(`${WORKSPACE}/src/a.ts`);
    });
  });

  it("keeps a turn-details cursor valid after a rename or workspace move, and renders the new path", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { providerId: "codex" },
      });
      const items: Record<string, unknown>[] = Array.from(
        { length: 205 },
        (_, index) => ({
          type: "commandExecution",
          id: `command-${index}`,
          command: `echo ${index}`,
          cwd: "/tmp",
          status: "completed",
          approvalStatus: null,
          aggregatedOutput: `${index}\n`,
          exitCode: 0,
          durationMs: 1,
        }),
      );
      items.push({
        type: "fileChange",
        id: "edit",
        status: "completed",
        approvalStatus: null,
        changes: [{ path: `${WORKSPACE}/src/a.ts`, kind: "update", diff: "" }],
      });
      const events: [Parameters<typeof seedEvent>[1]["type"], object][] = [
        ["turn/started", {}],
        ...items.map(
          (item) => ["item/completed", { item }] as ["item/completed", object],
        ),
        ["turn/completed", { status: "completed" }],
      ];
      events.forEach(([type, data], index) =>
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: "p1",
          scope: turnScope("turn-1"),
          sequence: index + 1,
          type,
          data,
        }),
      );
      const readDetails = async (beforeCursor: string | null) => {
        const query = new URLSearchParams({
          turnId: "turn-1",
          sourceSeqStart: "1",
          sourceSeqEnd: String(events.length),
        });
        if (beforeCursor !== null) query.set("beforeCursor", beforeCursor);
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}/timeline/turn-summary-details?${query}`,
        );
        return {
          status: response.status,
          details:
            response.status === 200
              ? timelineTurnSummaryDetailsResponseSchema.parse(
                  await readJson(response),
                )
              : null,
        };
      };

      const latest = await readDetails(null);
      expect(editedPath(latest.details)).toBe("src/a.ts");
      const cursor = latest.details?.olderCursor ?? null;
      expect(cursor).not.toBeNull();
      const older = await readDetails(cursor);
      expect(older.status).toBe(200);

      updateThread(harness.db, harness.hub, thread.id, { title: "Renamed" });
      harness.db
        .update(environments)
        .set({ path: "/tmp/moved-environment" })
        .where(eq(environments.id, environment.id))
        .run();

      const olderAfter = await readDetails(cursor);
      expect(olderAfter.status).toBe(200);
      expect(olderAfter.details?.rows).toEqual(older.details?.rows);
      const latestAfter = await readDetails(null);
      expect(editedPath(latestAfter.details)).toBe(`${WORKSPACE}/src/a.ts`);
    });
  });

  it("still refuses a cursor from another thread", async () => {
    await withTestHarness(SMALL_WINDOW, async (harness) => {
      const first = seedThread(harness);
      const second = seedThread(harness);
      const cursor = await olderCursorOf(harness, first.threadId);
      expect((await readPage(harness, second.threadId, cursor)).status).toBe(
        400,
      );
    });
  });
});
