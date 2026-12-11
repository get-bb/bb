import { describe, expect, it } from "vitest";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  createConnection,
  migrate,
  createProject,
  createThread,
  upsertHost,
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
const SIDEBAR_INSTALLATION_DEFAULTS_MIGRATION_TIMESTAMP = 1790009314673;

it("leaves a fresh migrated database without an installation override", () => {
  const db = createConnection(":memory:");
  try {
    migrate(db);
    expect(
      db.$client.prepare("SELECT * FROM ui_preference_defaults").all(),
    ).toEqual([]);
    expect(db.$client.prepare("SELECT * FROM ui_preferences").all()).toEqual(
      [],
    );
    db.$client.exec(
      `INSERT INTO ui_preferences VALUES ('sidebar.chronologicalSort', '"alpha"', 1, 1)`,
    );
    migrate(db);
    expect(
      db.$client.prepare("SELECT * FROM ui_preference_defaults").all(),
    ).toEqual([]);
  } finally {
    db.$client.close();
  }
});

describe.each(["project", "thread", "preference"] as const)(
  "existing installation with %s",
  (kind) => {
    it.each([null, "chronological", "machine", "project"])(
      "keeps saved choice %s separate from the fallback",
      (choice) => {
        const db = createConnection(":memory:");
        try {
          migrate(db);
          if (kind === "preference") {
            db.$client.exec(
              `INSERT INTO ui_preferences VALUES ('sidebar.chronologicalSort', '"alpha"', 1, 1)`,
            );
          } else if (kind === "thread") {
            createThread(db, noopNotifier, {
              createdByUserId: getOwnerUserId(db),
              projectId: PERSONAL_PROJECT_ID,
              providerId: "test-provider",
            });
          } else {
            const host = upsertHost(db, noopNotifier, {
              id: "host-sidebar",
              name: "Sidebar test",
            });
            createProject(db, noopNotifier, {
              name: "Existing project",
              source: {
                type: "local_path",
                hostId: host.id,
                path: "/tmp/sidebar-installation-defaults",
              },
            });
          }
          if (choice !== null) {
            db.$client
              .prepare(
                "INSERT INTO ui_preferences VALUES ('sidebar.organizationMode', ?, 4, 123)",
              )
              .run(JSON.stringify(choice));
          }
          const before = db.$client
            .prepare("SELECT * FROM ui_preferences")
            .all();
          const projects = db.$client.prepare("SELECT * FROM projects").all();
          const threads = db.$client.prepare("SELECT * FROM threads").all();
          db.$client.exec("DROP TABLE ui_preference_defaults");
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
          db.$client
            .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
            .run(SIDEBAR_INSTALLATION_DEFAULTS_MIGRATION_TIMESTAMP);
          migrate(db);
          expect(
            db.$client.prepare("SELECT * FROM ui_preference_defaults").all(),
          ).toEqual([
            { key: "sidebar.organizationMode", value_json: '"project"' },
          ]);
          expect(
            db.$client.prepare("SELECT * FROM ui_preferences").all(),
          ).toEqual(before);
          expect(db.$client.prepare("SELECT * FROM projects").all()).toEqual(
            projects,
          );
          expect(db.$client.prepare("SELECT * FROM threads").all()).toEqual(
            threads,
          );
          migrate(db);
          expect(
            db.$client.prepare("SELECT * FROM ui_preferences").all(),
          ).toEqual(before);
        } finally {
          db.$client.close();
        }
      },
    );
  },
);
