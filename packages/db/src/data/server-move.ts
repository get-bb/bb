import { isWindowsHostPath } from "@bb/domain";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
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
  toRoot: string;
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

function rerootedValue(column: SQLiteColumn, args: RerootServerOwnedPathsArgs) {
  const value = sql`bb_host_path_reroot(${column}, ${args.fromRoot}, ${args.toRoot})`;
  if (isWindowsHostPath(args.fromRoot)) {
    return value;
  }
  const prefix = args.fromRoot.endsWith("/")
    ? args.fromRoot
    : `${args.fromRoot}/`;
  return sql`case when ${column} = ${args.fromRoot} or instr(${column}, ${prefix}) = 1 then ${value} end`;
}

function rerootPluginColumns(
  transaction: DbTransaction,
  args: RerootServerOwnedPathsArgs,
): number {
  let changes = transaction
    .update(installedPlugins)
    .set({ rootDir: rerootedValue(installedPlugins.rootDir, args) })
    .where(isNotNull(rerootedValue(installedPlugins.rootDir, args)))
    .run().changes;
  changes += transaction
    .update(installedPlugins)
    .set({ sourcePath: rerootedValue(installedPlugins.sourcePath, args) })
    .where(isNotNull(rerootedValue(installedPlugins.sourcePath, args)))
    .run().changes;
  return changes;
}

function rerootArtifactColumns(
  transaction: DbTransaction,
  args: RerootServerOwnedPathsArgs,
): number {
  let changes = transaction
    .update(pluginArtifacts)
    .set({ path: rerootedValue(pluginArtifacts.path, args) })
    .where(isNotNull(rerootedValue(pluginArtifacts.path, args)))
    .run().changes;
  changes += transaction
    .update(pluginArtifacts)
    .set({
      gitCheckoutRoot: rerootedValue(pluginArtifacts.gitCheckoutRoot, args),
    })
    .where(isNotNull(rerootedValue(pluginArtifacts.gitCheckoutRoot, args)))
    .run().changes;
  return changes;
}

function rerootSnapshotColumns(
  transaction: DbTransaction,
  args: RerootServerOwnedPathsArgs,
): number {
  let changes = transaction
    .update(pluginStateSnapshots)
    .set({
      snapshotPath: rerootedValue(pluginStateSnapshots.snapshotPath, args),
    })
    .where(isNotNull(rerootedValue(pluginStateSnapshots.snapshotPath, args)))
    .run().changes;
  changes += transaction
    .update(pluginStateSnapshots)
    .set({ statePath: rerootedValue(pluginStateSnapshots.statePath, args) })
    .where(isNotNull(rerootedValue(pluginStateSnapshots.statePath, args)))
    .run().changes;
  changes += transaction
    .update(pluginStateSnapshots)
    .set({
      databasePath: rerootedValue(pluginStateSnapshots.databasePath, args),
    })
    .where(isNotNull(rerootedValue(pluginStateSnapshots.databasePath, args)))
    .run().changes;
  changes += transaction
    .update(pluginStateSnapshots)
    .set({ secretsPath: rerootedValue(pluginStateSnapshots.secretsPath, args) })
    .where(isNotNull(rerootedValue(pluginStateSnapshots.secretsPath, args)))
    .run().changes;
  changes += transaction
    .update(pluginStateSnapshots)
    .set({
      registrationPath: rerootedValue(
        pluginStateSnapshots.registrationPath,
        args,
      ),
    })
    .where(
      isNotNull(rerootedValue(pluginStateSnapshots.registrationPath, args)),
    )
    .run().changes;
  return changes;
}

function rerootMarketplaceColumns(
  transaction: DbTransaction,
  args: RerootServerOwnedPathsArgs,
): number {
  return transaction
    .update(pluginMarketplaces)
    .set({ manifestUrl: rerootedValue(pluginMarketplaces.manifestUrl, args) })
    .where(
      and(
        eq(pluginMarketplaces.sourceKind, "path"),
        isNotNull(rerootedValue(pluginMarketplaces.manifestUrl, args)),
      ),
    )
    .run().changes;
}

export function rerootServerOwnedPluginPaths(
  db: DbConnection,
  args: RerootServerOwnedPathsArgs,
): RerootServerOwnedPathsResult {
  if (args.fromRoot === args.toRoot) {
    return {
      pluginArtifacts: 0,
      pluginMarketplaces: 0,
      pluginStateSnapshots: 0,
      plugins: 0,
    };
  }
  return db.transaction((transaction) => ({
    plugins: rerootPluginColumns(transaction, args),
    pluginArtifacts: rerootArtifactColumns(transaction, args),
    pluginStateSnapshots: rerootSnapshotColumns(transaction, args),
    pluginMarketplaces: rerootMarketplaceColumns(transaction, args),
  }));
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
