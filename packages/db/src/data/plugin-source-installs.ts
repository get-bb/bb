import { eq } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";
import { pluginSourceInstalls, userPluginChoices } from "../schema.js";

export type PluginSourceInstallRow = typeof pluginSourceInstalls.$inferSelect;
export type PluginInstalledBy = PluginSourceInstallRow["installedBy"];
export type UserPluginChoiceRow = typeof userPluginChoices.$inferSelect;

export function listPluginSourceInstalls(
  db: DbQueryConnection,
): PluginSourceInstallRow[] {
  return db.select().from(pluginSourceInstalls).all();
}

export function getPluginSourceInstall(
  db: DbQueryConnection,
  pluginId: string,
): PluginSourceInstallRow | undefined {
  return db
    .select()
    .from(pluginSourceInstalls)
    .where(eq(pluginSourceInstalls.pluginId, pluginId))
    .get();
}

export function upsertPluginSourceInstall(
  db: DbQueryConnection,
  row: PluginSourceInstallRow,
): void {
  db.insert(pluginSourceInstalls)
    .values(row)
    .onConflictDoUpdate({
      target: pluginSourceInstalls.pluginId,
      set: {
        sourceId: row.sourceId,
        sourceName: row.sourceName,
        installedBy: row.installedBy,
        releaseIntegrity: row.releaseIntegrity,
        releaseCommit: row.releaseCommit,
        updatedAt: row.updatedAt,
      },
    })
    .run();
}

export function deletePluginSourceInstall(
  db: DbQueryConnection,
  pluginId: string,
): void {
  db.delete(pluginSourceInstalls)
    .where(eq(pluginSourceInstalls.pluginId, pluginId))
    .run();
}

export function listUserPluginChoices(
  db: DbQueryConnection,
): UserPluginChoiceRow[] {
  return db.select().from(userPluginChoices).all();
}

export function getUserPluginChoice(
  db: DbQueryConnection,
  pluginId: string,
): UserPluginChoiceRow | undefined {
  return db
    .select()
    .from(userPluginChoices)
    .where(eq(userPluginChoices.pluginId, pluginId))
    .get();
}

export function recordUserPluginRemoval(
  db: DbQueryConnection,
  pluginId: string,
  at: number,
): void {
  db.insert(userPluginChoices)
    .values({ pluginId, removedAt: at, enabled: null, updatedAt: at })
    .onConflictDoUpdate({
      target: userPluginChoices.pluginId,
      set: { removedAt: at, enabled: null, updatedAt: at },
    })
    .run();
}

export function recordUserPluginEnabledChoice(
  db: DbQueryConnection,
  pluginId: string,
  enabled: boolean,
  at: number,
): void {
  db.insert(userPluginChoices)
    .values({ pluginId, removedAt: null, enabled, updatedAt: at })
    .onConflictDoUpdate({
      target: userPluginChoices.pluginId,
      set: { removedAt: null, enabled, updatedAt: at },
    })
    .run();
}

export function clearUserPluginChoices(
  db: DbQueryConnection,
  pluginId: string,
): void {
  db.delete(userPluginChoices)
    .where(eq(userPluginChoices.pluginId, pluginId))
    .run();
}
