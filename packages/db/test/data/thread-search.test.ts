import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
  type PromptInput,
} from "@bb/domain";
import { createConnection } from "../../src/connection.js";
import { noopNotifier } from "../../src/notifier.js";
import {
  appendStoredThreadEvent,
  insertEvents,
} from "../../src/data/events.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import {
  archiveThread,
  createThread,
  deleteThread,
  searchThreadsWithPendingInteractionState,
  THREAD_SEARCH_COUNTED_MATCHES_MAX,
  THREAD_SEARCH_RARE_SEGMENT_MAX,
  updateThread,
  upsertThreadSearchSegments,
} from "../../src/data/threads.js";
import { createMigratedConnection } from "../../src/testing.js";

import { getOwnerUserId } from "../../src/data/users.js";
interface SetupResult {
  db: ReturnType<typeof createConnection>;
  project: ReturnType<typeof createProject>["project"];
}

function setup(): SetupResult {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, {
    name: "test-host",
  });
  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });
  return { db, project };
}

function closeConnection(db: ReturnType<typeof createConnection>): void {
  db.$client.close();
}

function runThreadSearchMigrationFiles(
  db: ReturnType<typeof createConnection>,
): void {
  for (const migrationFile of [
    "0039_thread_search.sql",
    "0040_thread_search_rowid_fts.sql",
    "0101_thread_search_prefix_fts.sql",
  ]) {
    const migrationSql = readFileSync(
      resolve(__dirname, "../../drizzle", migrationFile),
      "utf-8",
    );
    for (const statement of migrationSql
      .split("--> statement-breakpoint")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)) {
      db.$client.exec(statement);
    }
  }
}

function dropThreadSearchSchema(db: ReturnType<typeof createConnection>): void {
  db.$client.exec(`
    DROP TRIGGER IF EXISTS thread_search_segments_after_text_update;
    DROP TRIGGER IF EXISTS thread_search_segments_after_delete;
    DROP TRIGGER IF EXISTS thread_search_segments_after_insert;
    DROP TABLE IF EXISTS thread_search_segments_fts;
    DROP TABLE IF EXISTS thread_search_segments;
  `);
}

function textInput(text: string, visibility?: "agent-only"): PromptInput {
  return {
    type: "text",
    text,
    mentions: [],
    ...(visibility ? { visibility } : {}),
  };
}

function turnRequestData(input: PromptInput[]) {
  return {
    direction: "outbound" as const,
    requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
    source: "tell" as const,
    initiator: "user" as const,
    senderThreadId: null,
    input,
    target: { kind: "new-turn" as const },
    request: {
      method: "turn/start" as const,
      params: {},
    },
    execution: {
      model: "gpt-5",
      serviceTier: "default" as const,
      reasoningLevel: "medium" as const,
      permissionMode: "full" as const,
      source: "client/turn/requested" as const,
    },
  };
}

describe("thread search data", () => {
  it("backfills existing title and conversation segments from the migration", () => {
    const { db, project } = setup();
    try {
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "titlebackfill",
        titleFallback: "fallbackbackfill",
      });
      dropThreadSearchSchema(db);
      insertEvents(db, noopNotifier, [
        {
          threadId: thread.id,
          sequence: 1,
          type: "client/turn/requested",
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify(
            turnRequestData([
              textInput("visiblebackfill"),
              textInput("secretbackfill", "agent-only"),
            ]),
          ),
        },
        {
          threadId: thread.id,
          sequence: 2,
          type: "item/completed",
          scope: turnScope("turn-1"),
          itemId: "msg-1",
          itemKind: "agentMessage",
          parentToolCallId: null,
          data: JSON.stringify({
            item: {
              id: "msg-1",
              type: "agentMessage",
              text: "assistantbackfill",
            },
          }),
        },
        {
          threadId: thread.id,
          sequence: 3,
          type: "system/manager/user_message",
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({ text: "legacybackfill" }),
        },
      ]);

      runThreadSearchMigrationFiles(db);

      for (const query of [
        "titlebackfill",
        "fallbackbackfill",
        "visiblebackfill",
        "assistantbackfill",
        "legacybackfill",
      ]) {
        const results = searchThreadsWithPendingInteractionState(db, {
          query,
          limitPerGroup: 20,
        });
        expect(results.active.results.map((result) => result.thread.id)).toEqual(
          [thread.id],
        );
      }

      const secretResults = searchThreadsWithPendingInteractionState(db, {
        query: "secretbackfill",
        limitPerGroup: 20,
      });
      expect(secretResults.active.total).toBe(0);
      expect(secretResults.archived.total).toBe(0);

      updateThread(db, noopNotifier, thread.id, {
        title: "titleupdatebackfill",
      });
      const titleUpdateResults = searchThreadsWithPendingInteractionState(db, {
        query: "titleupdatebackfill",
        limitPerGroup: 20,
      });
      expect(
        titleUpdateResults.active.results.map((result) => result.thread.id),
      ).toEqual([thread.id]);
    } finally {
      closeConnection(db);
    }
  });

  it("indexes live writes, groups archived matches, and excludes deleted threads", () => {
    const { db, project } = setup();
    try {
      const activeThread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Active thread",
      });
      appendStoredThreadEvent(db, noopNotifier, {
        threadId: activeThread.id,
        type: "client/turn/requested",
        scope: threadScope(),
        data: turnRequestData([textInput("livewriterneedle")]),
      });
      appendStoredThreadEvent(db, noopNotifier, {
        threadId: activeThread.id,
        type: "item/completed",
        scope: turnScope("turn-1"),
        providerThreadId: "provider-thread-1",
        data: {
          providerThreadId: "provider-thread-1",
          item: {
            id: "msg-1",
            type: "agentMessage",
            text: "assistantwriterneedle",
          },
        },
      });
      appendStoredThreadEvent(db, noopNotifier, {
        threadId: activeThread.id,
        type: "client/turn/requested",
        scope: threadScope(),
        data: turnRequestData([textInput("secretwriterneedle", "agent-only")]),
      });

      const archivedThread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "archivewriterneedle",
      });
      archiveThread(db, noopNotifier, archivedThread.id);

      const deletedThread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "deletedwriterneedle",
      });
      deleteThread(db, noopNotifier, deletedThread.id);

      createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "hiddenwriterneedle",
        visibility: "hidden",
      });
      const hiddenArchivedThread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "hiddenarchivedwriterneedle",
        visibility: "hidden",
      });
      archiveThread(db, noopNotifier, hiddenArchivedThread.id);

      const activeResults = searchThreadsWithPendingInteractionState(db, {
        query: "livewriterneedle",
        limitPerGroup: 20,
      });
      expect(activeResults.active.results.map((result) => result.thread.id)).toEqual(
        [activeThread.id],
      );
      expect(activeResults.archived.total).toBe(0);

      const assistantResults = searchThreadsWithPendingInteractionState(db, {
        query: "assistantwriterneedle",
        limitPerGroup: 20,
      });
      expect(assistantResults.active.results[0]?.matches[0]).toMatchObject({
        sourceKind: "assistant_message",
        text: "assistantwriterneedle",
        sourceSeq: expect.any(Number),
      });

      const archivedResults = searchThreadsWithPendingInteractionState(db, {
        query: "archivewriterneedle",
        limitPerGroup: 20,
      });
      expect(archivedResults.active.total).toBe(0);
      expect(
        archivedResults.archived.results.map((result) => result.thread.id),
      ).toEqual([archivedThread.id]);

      const hiddenResults = searchThreadsWithPendingInteractionState(db, {
        query: "hiddenwriterneedle",
        limitPerGroup: 20,
      });
      expect(hiddenResults.active.total).toBe(0);
      expect(hiddenResults.archived.total).toBe(0);

      const hiddenArchivedResults = searchThreadsWithPendingInteractionState(
        db,
        {
          query: "hiddenarchivedwriterneedle",
          limitPerGroup: 20,
        },
      );
      expect(hiddenArchivedResults.active.total).toBe(0);
      expect(hiddenArchivedResults.archived.total).toBe(0);

      for (const query of ["secretwriterneedle", "deletedwriterneedle"]) {
        const results = searchThreadsWithPendingInteractionState(db, {
          query,
          limitPerGroup: 20,
        });
        expect(results.active.total).toBe(0);
        expect(results.archived.total).toBe(0);
      }
    } finally {
      closeConnection(db);
    }
  });

  it("keeps one message match per thread for broad matches across limited threads", () => {
    const { db, project } = setup();
    try {
      const threadIndexesById = new Map<string, number>();
      for (let threadIndex = 0; threadIndex < 5; threadIndex += 1) {
        const thread = createThread(db, noopNotifier, {
          createdByUserId: getOwnerUserId(db),
          projectId: project.id,
          providerId: "codex",
          title: `Broad match thread ${threadIndex}`,
        });
        threadIndexesById.set(thread.id, threadIndex);
        upsertThreadSearchSegments(db, {
          segments: Array.from({ length: 100 }, (_, segmentIndex) => ({
            threadId: thread.id,
            sourceKind: "user_message",
            sourceKey: `event:${segmentIndex}`,
            sourceSeq: segmentIndex,
            text: `broadmatchneedle thread ${threadIndex} segment ${segmentIndex}`,
          })),
        });
      }

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "broadmatchneedle",
        limitPerGroup: 3,
      });

      expect(results.active.total).toBe(5);
      expect(results.active.results).toHaveLength(3);
      for (const result of results.active.results) {
        const threadIndex = threadIndexesById.get(result.thread.id);
        expect(threadIndex).toBeDefined();
        expect(result.matches.map((match) => match.text)).toEqual([
          `broadmatchneedle thread ${threadIndex} segment 0`,
        ]);
      }
    } finally {
      closeConnection(db);
    }
  });

  it("ranks title matches first, then the rest by most recent activity", () => {
    const { db, project } = setup();
    try {
      const titled = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Moss plugins",
      });
      const older = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Weekly planning",
      });
      const newer = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Release notes",
      });
      upsertThreadSearchSegments(db, {
        segments: [older, newer].map((thread) => ({
          threadId: thread.id,
          sourceKind: "assistant_message",
          sourceKey: "event:1",
          sourceSeq: 1,
          text: "moss plugins moss plugins moss plugins",
        })),
      });
      const setUpdatedAt = db.$client.prepare(
        "UPDATE threads SET updated_at = ? WHERE id = ?",
      );
      setUpdatedAt.run(1, titled.id);
      setUpdatedAt.run(2, older.id);
      setUpdatedAt.run(3, newer.id);

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "moss plugins",
        limitPerGroup: 20,
      });

      expect(results.active.results.map((result) => result.thread.id)).toEqual([
        titled.id,
        newer.id,
        older.id,
      ]);
    } finally {
      closeConnection(db);
    }
  });

  it("does not rank a titled thread's fallback text as a title match", () => {
    const { db, project } = setup();
    try {
      const titledWithFallback = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Weekly planning",
        titleFallback: "fallbackneedle in the first prompt",
      });
      const newerMessage = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Release notes",
      });
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: newerMessage.id,
            sourceKind: "user_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: "a fallbackneedle message",
          },
        ],
      });
      const setUpdatedAt = db.$client.prepare(
        "UPDATE threads SET updated_at = ? WHERE id = ?",
      );
      setUpdatedAt.run(1, titledWithFallback.id);
      setUpdatedAt.run(2, newerMessage.id);

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "fallbackneedle",
        limitPerGroup: 20,
      });

      expect(results.active.results.map((result) => result.thread.id)).toEqual([
        newerMessage.id,
        titledWithFallback.id,
      ]);
    } finally {
      closeConnection(db);
    }
  });

  it("ranks a title as a title match only when it has every word", () => {
    const { db, project } = setup();
    try {
      const fullTitle = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Moss plugins",
      });
      const partialTitle = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Moss editor",
      });
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: partialTitle.id,
            sourceKind: "user_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: "add plugins support",
          },
        ],
      });
      const setUpdatedAt = db.$client.prepare(
        "UPDATE threads SET updated_at = ? WHERE id = ?",
      );
      setUpdatedAt.run(1, fullTitle.id);
      setUpdatedAt.run(2, partialTitle.id);

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "moss plugins",
        limitPerGroup: 20,
      });

      expect(results.active.results.map((result) => result.thread.id)).toEqual([
        fullTitle.id,
        partialTitle.id,
      ]);
    } finally {
      closeConnection(db);
    }
  });

  it("splits an underscored query into words like other punctuation", () => {
    const { db, project } = setup();
    try {
      const titled = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Search the thread list",
      });
      const newerMessage = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Weekly planning",
      });
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: newerMessage.id,
            sourceKind: "user_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: "rename thread_search before shipping",
          },
        ],
      });
      const setUpdatedAt = db.$client.prepare(
        "UPDATE threads SET updated_at = ? WHERE id = ?",
      );
      setUpdatedAt.run(1, titled.id);
      setUpdatedAt.run(2, newerMessage.id);

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "thread_search",
        limitPerGroup: 20,
      });

      expect(results.active.results.map((result) => result.thread.id)).toEqual([
        titled.id,
        newerMessage.id,
      ]);
      expect(
        results.active.results[1]?.matches[0]?.highlightRanges,
      ).toEqual([
        { start: 7, end: 13 },
        { start: 14, end: 20 },
      ]);
    } finally {
      closeConnection(db);
    }
  });

  it("shows the message that has every word over an earlier partial match", () => {
    const { db, project } = setup();
    try {
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Weekly planning",
      });
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: thread.id,
            sourceKind: "user_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: "moss notes",
          },
          {
            threadId: thread.id,
            sourceKind: "assistant_message",
            sourceKey: "event:2",
            sourceSeq: 2,
            text: "moss plugins",
          },
        ],
      });

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "moss plugins",
        limitPerGroup: 20,
      });

      expect(
        results.active.results[0]?.matches.map((match) => ({
          text: match.text,
          sourceSeq: match.sourceSeq,
        })),
      ).toEqual([{ text: "moss plugins", sourceSeq: 2 }]);
    } finally {
      closeConnection(db);
    }
  });

  it("returns title matches alongside the single best message match", () => {
    const { db, project } = setup();
    try {
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "pairedneedle title",
        titleFallback: "pairedneedle fallback",
      });
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: thread.id,
            sourceKind: "user_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: "first pairedneedle message",
          },
          {
            threadId: thread.id,
            sourceKind: "assistant_message",
            sourceKey: "event:2",
            sourceSeq: 2,
            text: "second pairedneedle reply",
          },
        ],
      });

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "pairedneedle",
        limitPerGroup: 20,
      });

      expect(results.active.total).toBe(1);
      const matches = results.active.results[0]?.matches ?? [];
      expect(
        matches
          .filter((match) => match.sourceSeq === null)
          .map((match) => match.sourceKind)
          .sort(),
      ).toEqual(["title", "title_fallback"]);
      expect(matches.filter((match) => match.sourceSeq !== null)).toHaveLength(1);
    } finally {
      closeConnection(db);
    }
  });

  it("limits and counts each group separately", () => {
    const { db, project } = setup();
    try {
      const activeIds: string[] = [];
      const archivedIds: string[] = [];
      for (let index = 0; index < 4; index += 1) {
        const activeThread = createThread(db, noopNotifier, {
          createdByUserId: getOwnerUserId(db),
          projectId: project.id,
          providerId: "codex",
          title: `partitionneedle active ${index}`,
        });
        activeIds.push(activeThread.id);
        const archivedThread = createThread(db, noopNotifier, {
          createdByUserId: getOwnerUserId(db),
          projectId: project.id,
          providerId: "codex",
          title: `partitionneedle archived ${index}`,
        });
        archiveThread(db, noopNotifier, archivedThread.id);
        archivedIds.push(archivedThread.id);
      }

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "partitionneedle",
        limitPerGroup: 2,
      });

      expect(results.active).toMatchObject({ total: 4, totalCapped: false });
      expect(results.archived).toMatchObject({ total: 4, totalCapped: false });
      expect(results.active.results).toHaveLength(2);
      expect(results.archived.results).toHaveLength(2);
      for (const result of results.active.results) {
        expect(activeIds).toContain(result.thread.id);
        expect(result.thread.archivedAt).toBeNull();
      }
      for (const result of results.archived.results) {
        expect(archivedIds).toContain(result.thread.id);
        expect(result.thread.archivedAt).not.toBeNull();
      }
    } finally {
      closeConnection(db);
    }
  });

  it("stops counting a group's matches past the counted maximum", () => {
    const { db, project } = setup();
    try {
      const threadIds = Array.from(
        { length: THREAD_SEARCH_COUNTED_MATCHES_MAX + 1 },
        (_, index) =>
          createThread(db, noopNotifier, {
            createdByUserId: getOwnerUserId(db),
            projectId: project.id,
            providerId: "codex",
            title: `capneedle ${index}`,
          }).id,
      );

      const capped = searchThreadsWithPendingInteractionState(db, {
        query: "capneedle",
        limitPerGroup: 3,
      });
      expect(capped.active).toMatchObject({
        total: THREAD_SEARCH_COUNTED_MATCHES_MAX,
        totalCapped: true,
      });
      expect(capped.active.results).toHaveLength(3);
      expect(capped.archived).toEqual({
        total: 0,
        totalCapped: false,
        results: [],
      });

      deleteThread(db, noopNotifier, threadIds[0]!);
      const exact = searchThreadsWithPendingInteractionState(db, {
        query: "capneedle",
        limitPerGroup: 3,
      });
      expect(exact.active).toMatchObject({
        total: THREAD_SEARCH_COUNTED_MATCHES_MAX,
        totalCapped: false,
      });
    } finally {
      closeConnection(db);
    }
  });

  it("matches the same threads whichever word is rare or common", () => {
    const { db, project } = setup();
    try {
      const createTitledThread = (title: string) =>
        createThread(db, noopNotifier, {
          createdByUserId: getOwnerUserId(db),
          projectId: project.id,
          providerId: "codex",
          title,
        });
      const commonThreads = Array.from({ length: 8 }, (_, index) =>
        createTitledThread(`busy ${index}`),
      );
      const bothThread = createTitledThread("both words");
      const rareOnlyThread = createTitledThread("rare only");
      const commonSegmentCount = THREAD_SEARCH_RARE_SEGMENT_MAX + 1;
      upsertThreadSearchSegments(db, {
        segments: Array.from({ length: commonSegmentCount }, (_, index) => {
          const thread = commonThreads[index % commonThreads.length]!;
          return {
            threadId: thread.id,
            sourceKind: "assistant_message" as const,
            sourceKey: `event:${index + 1}`,
            sourceSeq: index + 1,
            text: `commonword reply ${index}`,
          };
        }),
      });
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: bothThread.id,
            sourceKind: "user_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: "commonword in the request",
          },
          {
            threadId: bothThread.id,
            sourceKind: "assistant_message",
            sourceKey: "event:2",
            sourceSeq: 2,
            text: "rareword in the reply",
          },
          {
            threadId: rareOnlyThread.id,
            sourceKind: "user_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: "rareword alone",
          },
        ],
      });

      for (const query of ["commonword rareword", "rareword commonword"]) {
        const results = searchThreadsWithPendingInteractionState(db, {
          query,
          limitPerGroup: 20,
        });
        expect(results.active).toMatchObject({ total: 1, totalCapped: false });
        expect(
          results.active.results.map((result) => [
            result.thread.id,
            result.matches.map((match) => match.text),
          ]),
        ).toEqual([[bothThread.id, ["commonword in the request"]]]);
      }

      upsertThreadSearchSegments(db, {
        segments: Array.from({ length: commonSegmentCount }, (_, index) => {
          const thread = commonThreads[index % commonThreads.length]!;
          return {
            threadId: thread.id,
            sourceKind: "user_message" as const,
            sourceKey: `event:${commonSegmentCount + index + 1}`,
            sourceSeq: commonSegmentCount + index + 1,
            text: `rareword request ${index}`,
          };
        }),
      });
      const common = searchThreadsWithPendingInteractionState(db, {
        query: "commonword rareword",
        limitPerGroup: 20,
      });
      expect(common.active.total).toBe(commonThreads.length + 1);
      expect(
        new Set(common.active.results.map((result) => result.thread.id)),
      ).toEqual(new Set([...commonThreads, bothThread].map((thread) => thread.id)));
    } finally {
      closeConnection(db);
    }
  });

  it("bounds message snippets around the first highlight with rebased ranges", () => {
    const { db, project } = setup();
    try {
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Long message thread",
      });
      const filler = Array.from(
        { length: 80 },
        (_, index) => `word${index}`,
      ).join(" ");
      const text = `${filler} snippetneedle here ${filler} snippetneedle again ${filler}`;
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: thread.id,
            sourceKind: "assistant_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text,
          },
        ],
      });

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "SnippetNeedle",
        limitPerGroup: 20,
      });

      const match = results.active.results[0]?.matches.find(
        (candidate) => candidate.sourceKind === "assistant_message",
      );
      expect(match).toBeDefined();
      if (match === undefined) {
        return;
      }
      expect(match.text.length).toBeLessThanOrEqual(162);
      expect(match.text.startsWith("…")).toBe(true);
      expect(match.text.endsWith("…")).toBe(true);
      expect(match.text).toContain("snippetneedle here");
      expect(match.highlightRanges.length).toBeGreaterThan(0);
      for (const range of match.highlightRanges) {
        expect(match.text.slice(range.start, range.end)).toBe("snippetneedle");
      }
      expect(match.text.slice(1)).toMatch(/^word\d+ /u);
    } finally {
      closeConnection(db);
    }
  });

  it("returns short messages whole and cuts unmatched long text from the start", () => {
    const { db, project } = setup();
    try {
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Snippet edge thread",
      });
      const longTail = "x".repeat(400);
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: thread.id,
            sourceKind: "user_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: "wholeneedle stays intact",
          },
          {
            threadId: thread.id,
            sourceKind: "user_message",
            sourceKey: "event:2",
            sourceSeq: 2,
            text: `leadneedle then ${longTail}`,
          },
        ],
      });

      const wholeResults = searchThreadsWithPendingInteractionState(db, {
        query: "wholeneedle",
        limitPerGroup: 20,
      });
      expect(wholeResults.active.results[0]?.matches[0]).toMatchObject({
        text: "wholeneedle stays intact",
        highlightRanges: [{ start: 0, end: 11 }],
      });

      const leadResults = searchThreadsWithPendingInteractionState(db, {
        query: "leadneedle",
        limitPerGroup: 20,
      });
      const leadMatch = leadResults.active.results[0]?.matches[0];
      expect(leadMatch?.text.startsWith("leadneedle then ")).toBe(true);
      expect(leadMatch?.text.endsWith("…")).toBe(true);
      expect(leadMatch?.text.length).toBeLessThanOrEqual(161);
      expect(leadMatch?.highlightRanges).toEqual([{ start: 0, end: 10 }]);
    } finally {
      closeConnection(db);
    }
  });

  it("does not normalize an invisible suffix when early highlights fill the snippet", () => {
    const { db, project } = setup();
    const normalize = vi.spyOn(String.prototype, "normalize");
    try {
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Notes",
      });
      const text = "🧪 Cafe\u0301 café " + "word ".repeat(70) + "雪 final";
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: thread.id,
            sourceKind: "assistant_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text,
          },
        ],
      });

      normalize.mockClear();
      const results = searchThreadsWithPendingInteractionState(db, {
        query: "final cafe caf",
        limitPerGroup: 20,
      });
      const match = results.active.results[0]?.matches[0];
      expect(match?.text).toBe(
        "🧪 Cafe\u0301 café " + "word ".repeat(29).trimEnd() + "…",
      );
      expect(match?.highlightRanges).toEqual([
        { start: 3, end: 7 },
        { start: 9, end: 13 },
      ]);
      expect(normalize.mock.contexts).not.toContain("雪");
    } finally {
      normalize.mockRestore();
      closeConnection(db);
    }
  });

  it("keeps highlights beyond the probe when the snippet starts late", () => {
    const { db, project } = setup();
    try {
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Notes",
      });
      const text =
        "word ".repeat(54) +
        "first " +
        "more ".repeat(10) +
        "second " +
        "end ".repeat(60);
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: thread.id,
            sourceKind: "assistant_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text,
          },
        ],
      });

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "second first",
        limitPerGroup: 20,
      });
      const match = results.active.results[0]?.matches[0];
      expect(
        match?.highlightRanges.map(({ start, end }) =>
          match.text.slice(start, end),
        ),
      ).toEqual(["first", "second"]);
    } finally {
      closeConnection(db);
    }
  });

  it("never splits a surrogate pair when cutting a snippet", () => {
    const { db, project } = setup();
    try {
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "Emoji thread",
      });
      const emoji = "\u{1F600}".repeat(100);
      upsertThreadSearchSegments(db, {
        segments: [
          {
            threadId: thread.id,
            sourceKind: "assistant_message",
            sourceKey: "event:1",
            sourceSeq: 1,
            text: `${emoji}surrogateneedle${emoji}`,
          },
        ],
      });

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "surrogateneedle",
        limitPerGroup: 20,
      });

      const match = results.active.results[0]?.matches[0];
      expect(match).toBeDefined();
      if (match === undefined) {
        return;
      }
      expect(match.text).not.toMatch(/[\uD800-\uDFFF]/u);
      expect(match.text.startsWith("…")).toBe(true);
      expect(match.text.endsWith("…")).toBe(true);
      expect(match.highlightRanges).toHaveLength(1);
      const range = match.highlightRanges[0];
      expect(
        range === undefined ? null : match.text.slice(range.start, range.end),
      ).toBe("surrogateneedle");
    } finally {
      closeConnection(db);
    }
  });

  it("creates the FTS index with a prefix index for typeahead queries", () => {
    const { db } = setup();
    try {
      const row = db.$client
        .prepare<[], { sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'thread_search_segments_fts'",
        )
        .get();
      expect(row?.sql).toContain("prefix = '2 3'");
    } finally {
      closeConnection(db);
    }
  });

  it("finds multi-token queries split across thread segments", () => {
    const { db, project } = setup();
    try {
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "alpha split title",
      });
      appendStoredThreadEvent(db, noopNotifier, {
        threadId: thread.id,
        type: "client/turn/requested",
        scope: threadScope(),
        data: turnRequestData([textInput("beta split message")]),
      });

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "alpha beta",
        limitPerGroup: 20,
      });

      expect(results.active.results.map((result) => result.thread.id)).toEqual([
        thread.id,
      ]);
      expect(results.active.results[0]?.matches.map((match) => match.text)).toEqual([
        "alpha split title",
        "beta split message",
      ]);
    } finally {
      closeConnection(db);
    }
  });

  it("maps highlights across ASCII runs, combining marks and surrogate pairs", () => {
    const { db, project } = setup();
    try {
      const title = "Build 🧪 Cafe\u0301 and RESTART";
      createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title,
      });
      const results = searchThreadsWithPendingInteractionState(db, {
        query: "build cafe restart",
        limitPerGroup: 20,
      });
      const match = results.active.results[0]?.matches[0];
      expect(
        match?.highlightRanges.map(({ start, end }) => title.slice(start, end)),
      ).toEqual(["Build", "Cafe", "RESTART"]);
    } finally {
      closeConnection(db);
    }
  });

  it("highlights unicode61 accent-folded matches", () => {
    const { db, project } = setup();
    try {
      const thread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "café planning",
      });

      const results = searchThreadsWithPendingInteractionState(db, {
        query: "cafe",
        limitPerGroup: 20,
      });

      expect(results.active.results.map((result) => result.thread.id)).toEqual([
        thread.id,
      ]);
      expect(results.active.results[0]?.matches[0]).toMatchObject({
        text: "café planning",
        highlightRanges: [{ start: 0, end: 4 }],
        sourceSeq: null,
      });
    } finally {
      closeConnection(db);
    }
  });
});
