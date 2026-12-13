import { afterEach, describe, expect, it, vi } from "vitest";
import { createMigratedConnection } from "@bb/db/testing";
import {
  createConnection,
  claimSystemNoticeDeduplicationInTransaction,
  createProject,
  createThread,
  getOwnerUserId,
  noopNotifier,
  upsertHost,
  deleteQueuedThreadMessage,
  listQueuedThreadMessages,
} from "@bb/db";
import { postCoalescedSystemNotice } from "../../../src/services/threads/coalesced-system-notices.js";
import { childFailureNotificationKey } from "../../../src/services/threads/child-thread-notifications.js";
const opened: ReturnType<typeof createMigratedConnection>[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
});
function setup() {
  const db = createMigratedConnection();
  opened.push(db);
  const host = upsertHost(db, noopNotifier, { name: "test" });
  const { project } = createProject(db, noopNotifier, {
    name: "test",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });
  const parent = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    projectId: project.id,
    providerId: "codex",
  });
  const send = (key: string, text = "failed") =>
    postCoalescedSystemNotice(
      { db, hub: noopNotifier },
      {
        threadId: parent.id,
        coalesceKey: "child-outcomes",
        deduplicationKey: key,
        windowMs: 2000,
        execution: {
          model: "gpt-5",
          source: "client/turn/requested",
          reasoningLevel: "medium",
          permissionMode: "full",
          serviceTier: "default",
        },
        merge: () => ({
          input: [{ type: "text", text, mentions: [] }],
          notice: { kind: "unlabeled", subject: null },
          state: { text },
        }),
        parseState: (stored) => JSON.parse(stored) as { text: string },
      },
    );
  return { db, parent, send };
}
describe("durable child failure delivery", () => {
  it("keeps one notice after dispatch-row deletion and a fresh DB connection", () => {
    const { db, parent, send } = setup();
    const row = send("one-chain/one-signature");
    expect(row).not.toBeNull();
    if (!row) throw new Error("missing row");
    deleteQueuedThreadMessage(db, noopNotifier, row.id);
    expect(send("one-chain/one-signature")).toBeNull();
    expect(listQueuedThreadMessages(db, parent.id)).toHaveLength(0);
    const reopened = createConnection(db.$client.serialize());
    opened.push(reopened);
    expect(
      reopened.transaction((tx) =>
        claimSystemNoticeDeduplicationInTransaction(tx, {
          threadId: parent.id,
          key: "one-chain/one-signature",
        }),
      ),
    ).toBe(false);
  });
  it("new failure and new request stay visible while an identical notification cannot overwrite them", () => {
    const { send } = setup();
    expect(send("old")).not.toBeNull();
    expect(send("new", "new failure")).not.toBeNull();
    expect(send("old", "stale failure")).toBeNull();
  });
  it("rolls back the latch when writing the notice fails", () => {
    const { db, send } = setup();
    db.$client.exec(
      "CREATE TRIGGER reject_notice BEFORE INSERT ON queued_thread_messages BEGIN SELECT RAISE(ABORT,'fixture_failure'); END",
    );
    expect(() => send("retry-after-write-error")).toThrow();
    db.$client.exec("DROP TRIGGER reject_notice");
    expect(send("retry-after-write-error")).not.toBeNull();
  });
  it("failure identity separates different requests, owners and signatures", () => {
    const args: Parameters<typeof childFailureNotificationKey>[0] = {
      childId: "child",
      originalRequestId: "request",
      signature: [null, null, "connection-failed"],
    };
    const key = childFailureNotificationKey(args);
    expect(childFailureNotificationKey({ ...args })).toBe(key);
    expect(childFailureNotificationKey({ ...args, childId: "other" })).not.toBe(
      key,
    );
    expect(
      childFailureNotificationKey({ ...args, originalRequestId: "new-input" }),
    ).not.toBe(key);
    expect(
      childFailureNotificationKey({
        ...args,
        signature: [null, null, "unauthorized"],
      }),
    ).not.toBe(key);
  });
});

import { withTestHarness } from "../../helpers/test-app.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedEnvironment,
  seedThread,
  seedThreadRuntimeState,
} from "../../helpers/seed.js";
import { queueChildThreadTurnNotificationBestEffort } from "../../../src/services/threads/child-thread-notifications.js";

describe("child failure live owner guard", () => {
  it("retains one failure across duplicate callbacks and leaves new completion visible", async () => {
    await withTestHarness(async (h) => {
      const { host } = seedHostSession(h.deps);
      const { project } = seedProjectWithSource(h.deps, { hostId: host.id });
      const env = seedEnvironment(h.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const parent = seedThread(h.deps, {
        projectId: project.id,
        environmentId: env.id,
      });
      seedThreadRuntimeState(h.deps, {
        threadId: parent.id,
        environmentId: env.id,
        providerThreadId: "parent-provider",
      });
      const child = seedThread(h.deps, {
        projectId: project.id,
        environmentId: env.id,
        parentThreadId: parent.id,
        status: "error",
      });
      seedThreadRuntimeState(h.deps, {
        threadId: child.id,
        environmentId: env.id,
        providerThreadId: "fixture-provider",
      });
      const args = {
        parentThreadId: parent.id,
        childThread: child,
        turnId: null,
        turnStatus: "failed" as const,
      };
      const errors = vi.spyOn(h.deps.logger, "error");
      await queueChildThreadTurnNotificationBestEffort(h.deps, args);
      expect(errors.mock.calls).toEqual([]);
      const rows = listQueuedThreadMessages(h.db, parent.id);
      expect(rows).toHaveLength(1);
      const row = rows[0];
      if (!row) throw new Error("missing failure");
      deleteQueuedThreadMessage(h.db, h.hub, row.id);
      await queueChildThreadTurnNotificationBestEffort(h.deps, args);
      expect(listQueuedThreadMessages(h.db, parent.id)).toHaveLength(0);
      await queueChildThreadTurnNotificationBestEffort(h.deps, {
        ...args,
        turnStatus: "completed",
      });
      expect(listQueuedThreadMessages(h.db, parent.id)).toHaveLength(1);
    });
  });
  it.each(["active", "idle"] as const)(
    "does not resurrect a stale failure over a %s child",
    async (status) => {
      await withTestHarness(async (h) => {
        const { host } = seedHostSession(h.deps);
        const { project } = seedProjectWithSource(h.deps, { hostId: host.id });
        const env = seedEnvironment(h.deps, {
          hostId: host.id,
          projectId: project.id,
        });
        const parent = seedThread(h.deps, {
          projectId: project.id,
          environmentId: env.id,
        });
        seedThreadRuntimeState(h.deps, {
          threadId: parent.id,
          environmentId: env.id,
          providerThreadId: "parent-provider",
        });
        const child = seedThread(h.deps, {
          projectId: project.id,
          parentThreadId: parent.id,
          status,
        });
        const errors = vi.spyOn(h.deps.logger, "error");
        await queueChildThreadTurnNotificationBestEffort(h.deps, {
          parentThreadId: parent.id,
          childThread: child,
          turnId: null,
          turnStatus: "failed",
        });
        expect(errors.mock.calls).toEqual([]);
        expect(listQueuedThreadMessages(h.db, parent.id)).toHaveLength(0);
      });
    },
  );
});
