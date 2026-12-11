import { recordProvisionedEnvironmentWorkspace } from "@bb/db/internal-environment-lifecycle";
import { defaultFeatureFlags, turnScope } from "@bb/domain";
import {
  threadTimelineResponseSchema,
  timelineTurnSummaryDetailsResponseSchema,
  type TimelinePaginationCursor,
  type TimelineRow,
} from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import { TIMELINE_TURN_DETAILS_PAGE_LEAF_LIMIT } from "../../src/services/threads/timeline.js";
import { readJson } from "../helpers/json.js";
import { seedEvent, seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const WORKSPACE = "/tmp/timeline-workspace";
const FILE_PATH = WORKSPACE + "/src/example.ts";

type Fixture = ReturnType<typeof seedThreadFixture>;

function seedFileEditTurn(
  harness: TestAppHarness,
  { environment, thread }: Fixture,
  turnId: string,
  start: number,
  edits: number,
) {
  const scope = {
    threadId: thread.id,
    environmentId: environment.id,
    providerThreadId: "provider-thread",
    scope: turnScope(turnId),
  };
  seedEvent(harness.deps, {
    ...scope,
    sequence: start,
    type: "turn/started",
    data: {},
  });
  for (let index = 0; index < edits; index += 1) {
    seedEvent(harness.deps, {
      ...scope,
      sequence: start + 1 + index,
      type: "item/completed",
      data: {
        item: {
          type: "fileChange",
          id: turnId + "-edit-" + index,
          status: "completed",
          approvalStatus: null,
          changes: [{ path: FILE_PATH, kind: "update", diff: "" }],
        },
      },
    });
  }
  const end = start + edits + 1;
  seedEvent(harness.deps, {
    ...scope,
    sequence: end,
    type: "turn/completed",
    data: { status: "completed" },
  });
  return end;
}

function filePaths(rows: readonly TimelineRow[]): string[] {
  return rows.flatMap((row) => {
    if (row.kind === "turn") return filePaths(row.children ?? []);
    return row.kind === "work" && row.workKind === "file-change"
      ? [row.change.path]
      : [];
  });
}

async function okJson(harness: TestAppHarness, path: string) {
  const response = await harness.app.request(path);
  const body = await readJson(response);
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body;
}

async function readTimelinePage(
  harness: TestAppHarness,
  threadId: string,
  cursor: TimelinePaginationCursor | null,
) {
  const query = new URLSearchParams({
    includeNestedRows: "true",
    segmentLimit: "1",
  });
  if (cursor !== null) {
    query.set("beforeAnchorSeq", String(cursor.anchorSeq));
    query.set("beforeAnchorId", cursor.anchorId);
  }
  return threadTimelineResponseSchema.parse(
    await okJson(harness, "/api/v1/threads/" + threadId + "/timeline?" + query),
  );
}

describe.each(["rename", "workspace move"] as const)(
  "timeline paging after a %s",
  (change) => {
    async function updateMetadata(harness: TestAppHarness, fixture: Fixture) {
      if (change === "rename") {
        const rename = await harness.app.request(
          "/api/v1/threads/" + fixture.thread.id,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: "New thread title" }),
          },
        );
        expect(rename.status).toBe(200);
        return;
      }
      recordProvisionedEnvironmentWorkspace(
        harness.db,
        harness.hub,
        fixture.environment.id,
        {
          branchName: fixture.environment.branchName,
          defaultBranch: fixture.environment.defaultBranch,
          isGitRepo: true,
          isWorktree: false,
          path: WORKSPACE + "-moved",
        },
      );
    }

    const expectedPath = change === "rename" ? "src/example.ts" : FILE_PATH;

    it("reuses an older-page cursor and refreshes cached render metadata", async () => {
      await withTestHarness(
        {
          featureFlags: {
            ...defaultFeatureFlags,
            timelineWindowEventBudget: 2,
          },
        },
        async (harness) => {
          const fixture = seedThreadFixture(harness, {
            environment: { path: WORKSPACE },
            thread: { providerId: "codex", title: "Original title" },
          });
          const { id } = fixture.thread;
          const end = seedFileEditTurn(harness, fixture, "older", 1, 1);
          const middleEnd = seedFileEditTurn(
            harness,
            fixture,
            "middle",
            end + 1,
            1,
          );
          seedFileEditTurn(harness, fixture, "latest", middleEnd + 1, 1);

          const latest = await readTimelinePage(harness, id, null);
          const cursor = latest.timelinePage.olderCursor;
          if (cursor === null)
            throw new Error("Expected an older timeline page");
          const older = await readTimelinePage(harness, id, cursor);
          expect(filePaths(older.rows)).toEqual(["src/example.ts"]);

          await updateMetadata(harness, fixture);

          const continued = await readTimelinePage(harness, id, cursor);
          expect(continued.rows.map((row) => row.id)).toEqual(
            older.rows.map((row) => row.id),
          );
          expect(filePaths(continued.rows)).toEqual([expectedPath]);
          expect(
            filePaths((await readTimelinePage(harness, id, null)).rows),
          ).toEqual([expectedPath]);
        },
      );
    });

    it("reuses a turn-details cursor and refreshes the cached projection", async () => {
      await withTestHarness(async (harness) => {
        const fixture = seedThreadFixture(harness, {
          environment: { path: WORKSPACE },
          thread: { providerId: "codex", title: "Original title" },
        });
        const end = seedFileEditTurn(
          harness,
          fixture,
          "details",
          1,
          TIMELINE_TURN_DETAILS_PAGE_LEAF_LIMIT + 1,
        );
        const readDetails = async (cursor: string | null) => {
          const query = new URLSearchParams({
            turnId: "details",
            sourceSeqStart: "1",
            sourceSeqEnd: String(end),
          });
          if (cursor !== null) query.set("beforeCursor", cursor);
          return timelineTurnSummaryDetailsResponseSchema.parse(
            await okJson(
              harness,
              "/api/v1/threads/" +
                fixture.thread.id +
                "/timeline/turn-summary-details?" +
                query,
            ),
          );
        };
        const { olderCursor = null } = await readDetails(null);
        if (olderCursor === null)
          throw new Error("Expected an older details page");
        const older = await readDetails(olderCursor);
        expect(filePaths(older.rows)).toEqual(["src/example.ts"]);

        await updateMetadata(harness, fixture);

        const continued = await readDetails(olderCursor);
        expect(continued.rows.map((row) => row.id)).toEqual(
          older.rows.map((row) => row.id),
        );
        expect(filePaths(continued.rows)).toEqual([expectedPath]);
      });
    });
  },
);
