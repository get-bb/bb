import { isWindowsHostPath } from "@bb/domain";
import { and, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { DbConnection, DbTransaction } from "../connection.js";
import {
  hosts,
  installedPlugins,
  pluginArtifacts,
  pluginMarketplaces,
  pluginStateSnapshots,
} from "../schema.js";

export interface RerootServerOwnedPathsArgs {
  fromRoot: string;
  reroot: (path: string) => string | null;
}

export interface RerootServerOwnedPathsResult {
  pluginArtifacts: number;
  pluginMarketplaces: number;
  pluginStateSnapshots: number;
  plugins: number;
}

export interface SwapServerHostRolesArgs {
  sourceServerHostId: string | null;
  targetHostId: string;
  now: number;
}

export interface SwapServerHostRolesResult {
  sourceServerHostBecameManual: boolean;
  targetHostBecameServer: boolean;
}

export interface PathInstalledPluginSource {
  id: string;
  sourcePath: string;
}

const MANUAL_MACHINE_PROVIDER_ID = "manual";

interface PathColumn {
  table: SQLiteTable;
  key: SQLiteColumn;
  column: SQLiteColumn;
  label: string;
  where?: SQL;
}

function pathColumnCandidates(
  column: SQLiteColumn,
  label: string,
  fromRoot: string,
): SQL {
  if (isWindowsHostPath(fromRoot)) {
    return isNotNull(column);
  }
  const root = `${label}${fromRoot}`;
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return sql`(${column} = ${root} or instr(${column}, ${prefix}) = 1)`;
}

function rerootPathColumns(
  transaction: DbTransaction,
  columns: readonly PathColumn[],
  fromRoot: string,
  reroot: (path: string) => string | null,
): number {
  let changes = 0;
  for (const { table, key, column, label, where } of columns) {
    const rows = transaction
      .select({ key, value: column })
      .from(table)
      .where(and(pathColumnCandidates(column, label, fromRoot), where))
      .all();
    for (const row of rows) {
      if (typeof row.value !== "string" || !row.value.startsWith(label)) {
        continue;
      }
      const path = reroot(row.value.slice(label.length));
      const rerooted = path === null ? null : `${label}${path}`;
      if (rerooted === null || rerooted === row.value) {
        continue;
      }
      changes += transaction.run(
        sql`update ${table} set ${sql.identifier(column.name)} = ${rerooted} where ${key} = ${row.key}`,
      ).changes;
    }
  }
  return changes;
}

export function rerootServerOwnedPluginPaths(
  db: DbConnection,
  args: RerootServerOwnedPathsArgs,
): RerootServerOwnedPathsResult {
  const plugin = { table: installedPlugins, key: installedPlugins.id, label: "" };
  const artifact = { table: pluginArtifacts, key: pluginArtifacts.id, label: "" };
  const snapshot = {
    table: pluginStateSnapshots,
    key: pluginStateSnapshots.id,
    label: "",
  };
  return db.transaction((transaction) => {
    const rerootColumns = (columns: readonly PathColumn[]) =>
      rerootPathColumns(transaction, columns, args.fromRoot, args.reroot);
    return {
      plugins: rerootColumns([
        { ...plugin, column: installedPlugins.rootDir },
        { ...plugin, column: installedPlugins.sourcePath },
        { ...plugin, column: installedPlugins.source, label: "path:" },
      ]),
      pluginArtifacts: rerootColumns([
        { ...artifact, column: pluginArtifacts.path },
        { ...artifact, column: pluginArtifacts.gitCheckoutRoot },
      ]),
      pluginStateSnapshots: rerootColumns([
        { ...snapshot, column: pluginStateSnapshots.snapshotPath },
        { ...snapshot, column: pluginStateSnapshots.statePath },
        { ...snapshot, column: pluginStateSnapshots.databasePath },
        { ...snapshot, column: pluginStateSnapshots.secretsPath },
        { ...snapshot, column: pluginStateSnapshots.registrationPath },
      ]),
      pluginMarketplaces: rerootColumns([
        {
          table: pluginMarketplaces,
          key: pluginMarketplaces.name,
          column: pluginMarketplaces.manifestUrl,
          label: "",
          where: eq(pluginMarketplaces.sourceKind, "path"),
        },
      ]),
    };
  });
}

export function swapServerHostRoles(
  db: DbConnection,
  args: SwapServerHostRolesArgs,
): SwapServerHostRolesResult {
  return db.transaction((transaction) => {
    const targetHostBecameServer =
      transaction
        .update(hosts)
        .set({ machineProviderId: null, resource: null, updatedAt: args.now })
        .where(
          and(
            eq(hosts.id, args.targetHostId),
            eq(hosts.machineProviderId, MANUAL_MACHINE_PROVIDER_ID),
          ),
        )
        .run().changes > 0;
    const sourceServerHostId = args.sourceServerHostId;
    const sourceServerHostBecameManual =
      sourceServerHostId !== null &&
      sourceServerHostId !== args.targetHostId &&
      transaction
        .update(hosts)
        .set({
          machineProviderId: MANUAL_MACHINE_PROVIDER_ID,
          resource: { version: 1, hostId: sourceServerHostId },
          updatedAt: args.now,
        })
        .where(
          and(
            eq(hosts.id, sourceServerHostId),
            isNull(hosts.machineProviderId),
          ),
        )
        .run().changes > 0;
    return { sourceServerHostBecameManual, targetHostBecameServer };
  });
}

export function listPathInstalledPluginSources(
  db: DbConnection,
): PathInstalledPluginSource[] {
  return db
    .select({
      id: installedPlugins.id,
      sourcePath: installedPlugins.sourcePath,
    })
    .from(installedPlugins)
    .where(
      and(
        eq(installedPlugins.sourceKind, "path"),
        isNull(installedPlugins.removedAt),
        isNotNull(installedPlugins.sourcePath),
      ),
    )
    .all()
    .flatMap((row) =>
      row.sourcePath === null ? [] : [{ id: row.id, sourcePath: row.sourcePath }],
    );
}
