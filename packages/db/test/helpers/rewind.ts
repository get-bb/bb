import type { DbConnection } from "../../src/index.js";

export function dropPluginEnabledFollowsDefaultColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(plugins)")
    .all();
  if (columns.some((column) => column.name === "enabled_follows_default")) {
    db.$client.exec("ALTER TABLE plugins DROP COLUMN enabled_follows_default");
  }
}

export function rewindPluginSourceInstalls(db: DbConnection): void {
  const names = new Set(
    db.$client
      .prepare<[], { name: string }>("PRAGMA table_info(plugins)")
      .all()
      .map((column) => column.name),
  );
  if (names.size === 0 || names.has("removed_at")) return;
  db.$client.exec(`
    DROP TABLE IF EXISTS plugin_source_installs;
    DROP TABLE IF EXISTS user_plugin_choices;
    ALTER TABLE plugins ADD COLUMN removed_at integer;
  `);
  if (!names.has("enabled_follows_default")) {
    db.$client.exec(
      "ALTER TABLE plugins ADD COLUMN enabled_follows_default integer DEFAULT false NOT NULL",
    );
  }
}

export function rewindThreadPruningWork(db: DbConnection): void {
  db.$client.exec(`
    DROP TABLE IF EXISTS thread_pruning_work;
    DELETE FROM __drizzle_migrations WHERE created_at >= 1791399370294;
  `);
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(thread_pruning_cursors)")
    .all();
  if (columns.some((column) => column.name === "work_revision"))
    db.$client.exec(
      "ALTER TABLE thread_pruning_cursors DROP COLUMN work_revision",
    );
}

export function dropIdleLifecycleIndexes(db: DbConnection): void {
  for (const name of [
    "hosts_pending_provider_idx",
    "threads_deleted_cleanup_idx",
  ]) {
    db.$client.exec(`DROP INDEX IF EXISTS ${name}`);
  }
}

export function dropQueuedMessageEditHeldUntilColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(queued_thread_messages)")
    .all();
  if (columns.some((column) => column.name === "edit_held_until")) {
    db.$client.exec(
      "ALTER TABLE queued_thread_messages DROP COLUMN edit_held_until",
    );
  }
}

export function dropMarketplaceSourceGitSubdirectoryColumn(
  db: DbConnection,
): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(plugin_marketplaces)")
    .all();
  if (columns.some((column) => column.name === "source_git_subdirectory")) {
    db.$client.exec(
      "ALTER TABLE plugin_marketplaces DROP COLUMN source_git_subdirectory",
    );
  }
}

export function dropThreadParentNotificationsColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(threads)")
    .all();
  if (columns.some((column) => column.name === "parent_notifications")) {
    db.$client.exec("ALTER TABLE threads DROP COLUMN parent_notifications");
  }
}

export const QUEUED_MESSAGE_STATE_MIGRATION_WHEN = 1792010323040;

interface QueuedTableColumn {
  dflt_value: string | null;
  name: string;
  notnull: number;
  pk: number;
  type: string;
}

export function rewindQueuedMessageStateMigration(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], QueuedTableColumn>("PRAGMA table_info(queued_thread_messages)")
    .all();
  if (!columns.some((column) => column.name === "state")) return;
  const keptColumns = columns.filter((column) => column.name !== "state");
  const definitions = keptColumns
    .map((column) =>
      [
        `"${column.name}" ${column.type}`,
        column.pk ? "PRIMARY KEY" : "",
        column.notnull ? "NOT NULL" : "",
        column.dflt_value === null ? "" : `DEFAULT ${column.dflt_value}`,
        column.name === "thread_id"
          ? "REFERENCES threads(id) ON DELETE cascade"
          : "",
      ]
        .filter((part) => part !== "")
        .join(" "),
    )
    .join(",\n      ");
  const names = keptColumns.map((column) => `"${column.name}"`).join(", ");
  db.$client.exec(`
    CREATE TABLE __rewound_queued_thread_messages (
      ${definitions}
    );
    INSERT INTO __rewound_queued_thread_messages (${names})
      SELECT ${names} FROM queued_thread_messages;
    DROP TABLE queued_thread_messages;
    ALTER TABLE __rewound_queued_thread_messages RENAME TO queued_thread_messages;
    CREATE INDEX queued_thread_messages_thread_created_idx ON queued_thread_messages (thread_id, created_at, id);
    CREATE INDEX queued_thread_messages_thread_sort_idx ON queued_thread_messages (thread_id, sort_key, id);
    CREATE INDEX queued_thread_messages_due_idx ON queued_thread_messages (send_at, id) WHERE send_at IS NOT NULL AND claimed_at IS NULL AND claim_token IS NULL;
    CREATE INDEX queued_thread_messages_wait_holder_idx ON queued_thread_messages (wait_holder, id) WHERE wait_holder IS NOT NULL;
    DELETE FROM __drizzle_migrations WHERE created_at >= ${QUEUED_MESSAGE_STATE_MIGRATION_WHEN};
  `);
}

export function dropQueuedMessageDeliveryColumns(db: DbConnection): void {
  db.$client.exec("DROP INDEX IF EXISTS queued_thread_messages_coalesce_idx");
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(queued_thread_messages)")
    .all();
  for (const name of ["coalesce_state", "coalesce_key", "delivery_mode"]) {
    if (columns.some((column) => column.name === name)) {
      db.$client.exec(`ALTER TABLE queued_thread_messages DROP COLUMN ${name}`);
    }
  }
}

export function dropThreadStatusChangedAtColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(threads)")
    .all();
  if (columns.some((column) => column.name === "status_changed_at")) {
    db.$client.exec("ALTER TABLE threads DROP COLUMN status_changed_at");
  }
}

export function dropThreadRunStateTables(db: DbConnection): void {
  db.$client.exec(
    "DROP TABLE IF EXISTS thread_turn_requests; DROP TABLE IF EXISTS thread_run_states;",
  );
}

export function dropServerAccessRouteTables(db: DbConnection): void {
  db.$client.exec("DROP TABLE IF EXISTS host_server_access_grants");
  const sessionColumns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(host_daemon_sessions)")
    .all();
  for (const column of ["route_provider_id", "route_kind"]) {
    if (sessionColumns.some((existing) => existing.name === column)) {
      db.$client.exec(`ALTER TABLE host_daemon_sessions DROP COLUMN ${column}`);
    }
  }
}

export function dropPluginFailureLabelColumns(db: DbConnection): void {
  for (const [table, column] of [
    ["plugins", "last_failure_label"],
    ["plugin_state_snapshots", "rollback_candidate_label"],
  ] as const) {
    const columns = db.$client
      .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
      .all();
    if (columns.some((existing) => existing.name === column)) {
      db.$client.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    }
  }
}

export function dropAccessCredentialsTable(db: DbConnection): void {
  db.$client.exec("DROP TABLE IF EXISTS access_credentials");
}

export function rewindMachineTeardownRecoveryColumns(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(hosts)")
    .all();
  const names = new Set(columns.map((existing) => existing.name));
  if (names.has("teardown_blocked_by_environment_id")) {
    db.$client.exec(
      "ALTER TABLE hosts DROP COLUMN teardown_blocked_by_environment_id",
    );
  }
  if (names.has("remove_retry_at") && !names.has("suspend_retry_at")) {
    db.$client.exec("ALTER TABLE hosts ADD COLUMN suspend_retry_at integer");
  }
}

export function dropPluginMarketplaceEnabledColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(plugin_marketplaces)")
    .all();
  if (columns.some((column) => column.name === "enabled")) {
    db.$client.exec("ALTER TABLE plugin_marketplaces DROP COLUMN enabled");
  }
}

const QUEUED_MESSAGE_RECHECK_AT_MIGRATION_TIMESTAMP = 1795210022396;

export function rewindQueuedMessageRecheckAtMigration(db: DbConnection): void {
  db.$client
    .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
    .run(QUEUED_MESSAGE_RECHECK_AT_MIGRATION_TIMESTAMP);
  rewindThreadFailureKindColumn(db);
  rewindHostOwnerThreadColumn(db);
  rewindHostMachineKindColumns(db);
  dropThreadEnvironmentLinksTable(db);
  rewindThreadPurgeStartedColumn(db);
  dropProviderModelCatalogEmptyReasoningColumn(db);
  dropQueuedMessageSourcesAndCompactFirstColumns(db);
  dropThreadSearchOrderIndex(db);
  dropForkHistoryCopyIndex(db);
  dropQueuedMessageRecheckAtColumn(db);
  dropProjectFolderSchema(db);
  dropServerAccessRouteTables(db);
  rewindPluginSourceInstalls(db);
  dropAccessCredentialsTable(db);
}

export function dropQueuedMessageRecheckAtColumn(db: DbConnection): void {
  db.$client.exec("DROP INDEX IF EXISTS queued_thread_messages_recheck_idx");
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(queued_thread_messages)")
    .all();
  if (columns.some((column) => column.name === "recheck_at")) {
    db.$client.exec(
      "ALTER TABLE queued_thread_messages DROP COLUMN recheck_at",
    );
  }
}

export function dropProjectFolderSchema(db: DbConnection): void {
  db.$client.exec("DROP TABLE IF EXISTS project_source_folders");
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(environments)")
    .all();
  for (const column of ["additional_paths", "setup_folder_paths"]) {
    if (columns.some((entry) => entry.name === column)) {
      db.$client.exec(`ALTER TABLE environments DROP COLUMN ${column}`);
    }
  }
}

export function dropForkHistoryCopyIndex(db: DbConnection): void {
  db.$client.exec("DROP INDEX IF EXISTS threads_fork_history_copy_idx");
}

export function dropThreadEnvironmentLinksTable(db: DbConnection): void {
  db.$client.exec("DROP TABLE IF EXISTS thread_environment_links");
}

export function dropEnvironmentHoldColumns(db: DbConnection): void {
  dropThreadEnvironmentLinksTable(db);
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(environments)")
    .all();
  for (const name of ["held_by", "create_pending"])
    if (columns.some((existing) => existing.name === name))
      db.$client.exec(`ALTER TABLE environments DROP COLUMN ${name}`);
}

export function dropThreadSearchOrderIndex(db: DbConnection): void {
  db.$client.exec("DROP INDEX IF EXISTS `threads_search_order_idx`");
}

export function dropQueuedMessageSourcesAndCompactFirstColumns(
  db: DbConnection,
): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(queued_thread_messages)")
    .all();
  for (const name of ["execution_input_sources", "compact_first"])
    if (columns.some((existing) => existing.name === name))
      db.$client.exec(`ALTER TABLE queued_thread_messages DROP COLUMN ${name}`);
}

export function rewindHostMachineKindColumns(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(hosts)")
    .all();
  for (const name of [
    "machine_kind",
    "os",
    "machine_model",
    "machine_kind_override",
    "notify_when_offline",
  ])
    if (columns.some((existing) => existing.name === name))
      db.$client.exec(`ALTER TABLE hosts DROP COLUMN ${name}`);
}

export function rewindHostOwnerThreadColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(hosts)")
    .all();
  if (columns.some((existing) => existing.name === "owner_thread_id")) {
    db.$client.exec("DROP INDEX IF EXISTS hosts_owner_thread_idx");
    db.$client.exec("ALTER TABLE hosts DROP COLUMN owner_thread_id");
  }
}

export function rewindThreadFailureKindColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(threads)")
    .all();
  if (columns.some((existing) => existing.name === "failure_kind")) {
    db.$client.exec("ALTER TABLE threads DROP COLUMN failure_kind");
  }
}

export function rewindThreadPurgeStartedColumn(db: DbConnection): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(thread_purges)")
    .all();
  if (columns.some((existing) => existing.name === "started_at")) {
    db.$client.exec("ALTER TABLE thread_purges DROP COLUMN started_at");
  }
}

export function dropProviderModelCatalogEmptyReasoningColumn(
  db: DbConnection,
): void {
  const columns = db.$client
    .prepare<[], { name: string }>("PRAGMA table_info(provider_model_catalogs)")
    .all();
  if (
    columns.some((column) => column.name === "empty_reasoning_checked_at_json")
  ) {
    db.$client.exec(
      "ALTER TABLE provider_model_catalogs DROP COLUMN empty_reasoning_checked_at_json",
    );
  }
}

export function restoreDiffViewedFilesTable(db: DbConnection): void {
  db.$client.exec(`
    CREATE TABLE IF NOT EXISTS diff_viewed_files (
      environment_id text NOT NULL,
      target_key text NOT NULL,
      path text NOT NULL,
      revision text NOT NULL,
      updated_at integer NOT NULL,
      PRIMARY KEY(environment_id, target_key, path),
      FOREIGN KEY (environment_id) REFERENCES environments(id) ON UPDATE no action ON DELETE cascade
    )
  `);
}
