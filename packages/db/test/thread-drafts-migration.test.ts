import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PERSONAL_PROJECT_ID, type PromptInput } from "@bb/domain";
import {
  createConnection,
  createQueuedThreadMessage,
  createThread,
  migrate,
  noopNotifier,
} from "../src/index.js";
import {
  dropPluginEnabledFollowsDefaultColumn,
  rewindPluginSourceInstalls,
  dropIdleLifecycleIndexes,
  rewindThreadPruningWork,
  dropMarketplaceSourceGitSubdirectoryColumn,
  dropThreadParentNotificationsColumn,
  dropQueuedMessageDeliveryColumns,
  dropPluginFailureLabelColumns,
  dropAccessCredentialsTable,
  dropUsersSchema,
  dropPluginMarketplaceEnabledColumn,
  rewindMachineTeardownRecoveryColumns,
  dropEnvironmentHoldColumns,
  dropForkHistoryCopyIndex,
  dropQueuedMessageRecheckAtColumn,
  dropProjectFolderSchema,
  dropThreadSearchOrderIndex,
  rewindThreadFailureKindColumn,
  rewindHostOwnerThreadColumn,
  rewindHostMachineKindColumns,
  rewindIncomingMessageDisplayColumns,
  rewindThreadPurgeStartedColumn,
  dropQueuedMessageSourcesAndCompactFirstColumns,
  dropThreadRunStateTables,
  dropServerAccessRouteTables,
  dropThreadStatusChangedAtColumn,
  dropQueuedMessageEditHeldUntilColumn,
} from "./helpers/rewind.js";

import { getOwnerUserId } from "../src/data/users.js";
const THREAD_DRAFTS_MIGRATION_TIMESTAMP = 1790322211064;
const originalMigration = readFileSync(
  new URL("./fixtures/0132_thread_drafts_original.sql", import.meta.url),
  "utf8",
);

function text(value: string): PromptInput {
  return { type: "text", text: value, mentions: [] };
}

it.each([false, true])(
  "removes the native draft schema without moving queue data (original migration applied: %s)",
  (alreadyMigrated) => {
    const db = createConnection(":memory:");
    try {
      migrate(db);
      const draftThread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: PERSONAL_PROJECT_ID,
        providerId: "test-provider",
        status: "pending",
      });
      const followUpThread = createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: PERSONAL_PROJECT_ID,
        providerId: "test-provider",
        status: "idle",
      });
      const queue = (
        threadId: string,
        content: PromptInput[],
        pluginId: string | null,
      ) =>
        createQueuedThreadMessage(db, noopNotifier, {
          senderUserId: null,
          presentation: "message",
          threadId,
          content,
          model: "test-model",
          reasoningLevel: "medium",
          permissionMode: "auto",
          serviceTier: "default",
          waitingOn:
            pluginId === null
              ? null
              : { kind: "plugin", pluginId, reason: "Draft" },
          sendAt: null,
          payload: { kind: "inline" },
          systemNotice: null,
        });
      queue(draftThread.id, [text("First draft")], "drafts");
      queue(followUpThread.id, [text("Draft one")], "drafts");
      queue(
        followUpThread.id,
        [
          text("Draft two"),
          { type: "localFile", path: "/tmp/notes.md", name: "notes.md" },
        ],
        "drafts",
      );
      queue(followUpThread.id, [text("Queued for real")], null);
      queue(followUpThread.id, [text("Held elsewhere")], "concurrency-limit");
      db.$client.exec(
        `INSERT INTO plugins (id, source, provenance, source_kind, source_builtin_name, root_dir, version, installed_at, updated_at)
         VALUES ('drafts', 'builtin:drafts', 'builtin', 'builtin', 'drafts', '/tmp/drafts', '0.1.0', 1, 1)`,
      );
      dropUsersSchema(db);
      db.$client
        .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
        .run(THREAD_DRAFTS_MIGRATION_TIMESTAMP);

      if (alreadyMigrated) {
        db.$client.exec(originalMigration);
        db.$client
          .prepare(
            "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
          )
          .run(
            createHash("sha256").update(originalMigration).digest("hex"),
            THREAD_DRAFTS_MIGRATION_TIMESTAMP,
          );
        expect(
          db.$client
            .prepare("SELECT draft FROM threads WHERE draft IS NOT NULL")
            .all(),
        ).toHaveLength(2);
      }

      const queueBefore = db.$client
        .prepare<[], Record<string, unknown>>(
          "SELECT * FROM queued_thread_messages ORDER BY id",
        )
        .all();
      const pluginsBefore = db.$client
        .prepare("SELECT * FROM plugins ORDER BY id")
        .all();
      const threadsBefore = db.$client
        .prepare("SELECT id, status FROM threads ORDER BY id")
        .all();
      expect(queueBefore).toHaveLength(alreadyMigrated ? 2 : 5);

      dropIdleLifecycleIndexes(db);
      rewindThreadPruningWork(db);
      rewindPluginSourceInstalls(db);
      dropPluginEnabledFollowsDefaultColumn(db);
      dropQueuedMessageEditHeldUntilColumn(db);
      dropMarketplaceSourceGitSubdirectoryColumn(db);
      dropThreadParentNotificationsColumn(db);
      dropQueuedMessageDeliveryColumns(db);
      dropThreadStatusChangedAtColumn(db);
      dropThreadRunStateTables(db);
      dropServerAccessRouteTables(db);
      dropPluginFailureLabelColumns(db);
      rewindMachineTeardownRecoveryColumns(db);
      dropAccessCredentialsTable(db);
      dropPluginMarketplaceEnabledColumn(db);
      dropQueuedMessageRecheckAtColumn(db);
      dropProjectFolderSchema(db);
      dropForkHistoryCopyIndex(db);
      dropEnvironmentHoldColumns(db);
      dropThreadSearchOrderIndex(db);
      rewindThreadFailureKindColumn(db);
      rewindHostOwnerThreadColumn(db);
      rewindHostMachineKindColumns(db);
      rewindIncomingMessageDisplayColumns(db);
      rewindThreadPurgeStartedColumn(db);
      dropQueuedMessageSourcesAndCompactFirstColumns(db);
      migrate(db);
      migrate(db);

      const ownerId = getOwnerUserId(db);
      expect(
        db.$client
          .prepare("SELECT * FROM queued_thread_messages ORDER BY id")
          .all(),
      ).toEqual(
        queueBefore.map((row) => ({
          ...row,
          sender_user_id: ownerId,
          presentation: "message",
        })),
      );
      expect(
        db.$client.prepare("SELECT * FROM plugins ORDER BY id").all(),
      ).toEqual(pluginsBefore);
      expect(
        db.$client.prepare("SELECT id, status FROM threads ORDER BY id").all(),
      ).toEqual(threadsBefore);
      expect(
        db.$client
          .prepare(
            "SELECT name FROM pragma_table_info('threads') WHERE name = 'draft'",
          )
          .all(),
      ).toEqual([]);
      expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.$client.close();
    }
  },
);
