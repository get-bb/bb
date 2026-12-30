import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { DbTransaction } from "../../src/connection.js";
import { noopNotifier } from "../../src/notifier.js";
import { threadRunStates, threads } from "../../src/schema.js";
import { createThread, getThread } from "../../src/data/threads.js";
import {
  hasPendingCoalescedTurnRequest,
  listThreadIdsAwaitingTurnRequestAnswers,
  readThreadRunState,
  writeThreadLifecycleStateInTransaction,
  type StoredThreadRunState,
} from "../../src/data/thread-run-state.js";
import { createProject } from "../../src/data/projects.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createMigratedConnection } from "../../src/testing.js";

import { getOwnerUserId } from "../../src/data/users.js";
function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "test-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });
  return { db, host, project };
}

const EMPTY: StoredThreadRunState = {
  heldCompletion: null,
  requests: [],
  stop: null,
};

describe("writeThreadLifecycleStateInTransaction", () => {
  it("persists status, requests, a held completion and an owed stop, and clears them", () => {
    const { db, host, project } = setup();
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });
    const sent: StoredThreadRunState = {
      heldCompletion: { status: "completed", turnId: "turn-1" },
      requests: [
        {
          hostId: host.id,
          kind: "steer",
          messages: [
            {
              content: [{ type: "text", text: "hello", mentions: [] }],
              senderUserId: null,
              model: "model-1",
              reasoningLevel: "medium",
              permissionMode: "full",
              serviceTier: "default",
              payload: { kind: "inline" },
              systemNotice: null,
            },
          ],
          phase: "sent",
          requestId: "req-1",
          sentAt: 10,
          syncTitle: false,
        },
      ],
      stop: { ackedAt: null, reason: "manual-stop", requestedAt: 5, sentAt: null },
    };
    const activated = db.transaction((tx: DbTransaction) =>
      writeThreadLifecycleStateInTransaction(tx, {
        failureKind: null,
        next: { ...sent, status: "active" },
        previous: EMPTY,
        thread,
      }),
    );
    if (activated.kind !== "written") throw new Error("expected a write");
    expect(getThread(db, thread.id)?.status).toBe("active");
    expect(readThreadRunState(db, thread.id)).toEqual(sent);
    expect(listThreadIdsAwaitingTurnRequestAnswers(db)).toEqual([thread.id]);

    db.transaction((tx: DbTransaction) =>
      writeThreadLifecycleStateInTransaction(tx, {
        failureKind: null,
        next: { ...EMPTY, status: "idle" },
        previous: sent,
        thread: activated.thread,
      }),
    );
    expect(readThreadRunState(db, thread.id)).toEqual(EMPTY);
    expect(
      db
        .select()
        .from(threadRunStates)
        .where(eq(threadRunStates.threadId, thread.id))
        .all(),
    ).toEqual([]);
    expect(listThreadIdsAwaitingTurnRequestAnswers(db)).toEqual([]);
  });

  it("reports a conflict and writes nothing when the status moved under it", () => {
    const { db, project } = setup();
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
      status: "starting",
    });

    const result = db.transaction((tx: DbTransaction) => {
      tx.update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, thread.id))
        .run();
      return writeThreadLifecycleStateInTransaction(tx, {
        failureKind: null,
        next: { ...EMPTY, status: "active" },
        previous: EMPTY,
        thread,
      });
    });

    expect(result).toEqual({ kind: "conflict" });
    expect(getThread(db, thread.id)?.status).toBe("idle");
  });

  it("sets latestAttentionAt only on attention-worthy status changes", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const { db, project } = setup();
      const cases = [
        { attention: true, parent: false, from: "active", to: "idle" },
        { attention: false, parent: true, from: "active", to: "idle" },
        { attention: false, parent: false, from: "starting", to: "active" },
        { attention: true, parent: false, from: "starting", to: "error" },
      ] as const;
      let now = 1_000;
      for (const testCase of cases) {
        const parentThreadId = testCase.parent
          ? createThread(db, noopNotifier, {
              createdByUserId: getOwnerUserId(db),
              projectId: project.id,
              providerId: "codex",
            }).id
          : null;
        const thread = createThread(db, noopNotifier, {
          createdByUserId: getOwnerUserId(db),
          parentThreadId,
          projectId: project.id,
          providerId: "codex",
          status: testCase.from,
        });
        now += 1_000;
        vi.setSystemTime(now);
        const result = db.transaction((tx: DbTransaction) =>
          writeThreadLifecycleStateInTransaction(tx, {
            failureKind: null,
            next: { ...EMPTY, status: testCase.to },
            previous: EMPTY,
            thread,
          }),
        );
        expect(result.kind).toBe("written");
        if (result.kind !== "written") continue;
        expect(result.statusChanged).toBe(true);
        expect(result.thread.status).toBe(testCase.to);
        expect(result.thread.statusChangedAt).toBe(now);
        expect(result.thread.latestAttentionAt).toBe(
          testCase.attention ? now : thread.latestAttentionAt,
        );
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("finds pending coalesced steer requests only in sent or unread phase", () => {
    const { db, host, project } = setup();
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
      status: "active",
    });
    const baseMessage = {
      content: [{ type: "text" as const, text: "notice", mentions: [] }],
      model: "gpt-5",
      permissionMode: "full" as const,
      payload: { kind: "inline" as const },
      reasoningLevel: "medium",
      senderUserId: null,
      serviceTier: "default",
      systemNotice: { kind: "child-completed" as const, subject: null },
      coalesce: { key: "child-outcomes", state: "[]" },
    };
    const writePhase = (phase: "sent" | "unread" | "accepted" | "unconfirmed") =>
      db.transaction((tx: DbTransaction) =>
        writeThreadLifecycleStateInTransaction(tx, {
          failureKind: null,
          next: {
            ...EMPTY,
            status: "active",
            requests: [
              {
                hostId: host.id,
                kind: "steer",
                messages: [baseMessage],
                phase,
                requestId: `req-${phase}`,
                sentAt: 1,
                syncTitle: false,
              },
            ],
          },
          previous: readThreadRunState(tx, thread.id),
          thread,
        }),
      );

    writePhase("sent");
    expect(
      hasPendingCoalescedTurnRequest(db, {
        coalesceKey: "child-outcomes",
        threadId: thread.id,
      }),
    ).toBe(true);
    expect(
      hasPendingCoalescedTurnRequest(db, {
        coalesceKey: "other-key",
        threadId: thread.id,
      }),
    ).toBe(false);

    writePhase("unread");
    expect(
      hasPendingCoalescedTurnRequest(db, {
        coalesceKey: "child-outcomes",
        threadId: thread.id,
      }),
    ).toBe(true);

    writePhase("accepted");
    expect(
      hasPendingCoalescedTurnRequest(db, {
        coalesceKey: "child-outcomes",
        threadId: thread.id,
      }),
    ).toBe(false);

    writePhase("unconfirmed");
    expect(
      hasPendingCoalescedTurnRequest(db, {
        coalesceKey: "child-outcomes",
        threadId: thread.id,
      }),
    ).toBe(false);
  });
});
