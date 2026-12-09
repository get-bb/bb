import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbConnection, DbQueryConnection } from "../connection.js";
import {
  pluginMarketplaceIcons,
  pluginMarketplaceScreenshots,
  pluginMarketplaces,
} from "../schema.js";

export type PluginMarketplaceSourceKind = "https" | "git" | "path";

export interface PluginMarketplaceRow {
  name: string;
  sourceKind: PluginMarketplaceSourceKind;
  manifestUrl: string;
  sourceGitRef: string | null;
  sourceGitSubdirectory: string | null;
  sourceGitCommit: string | null;
  manifestJson: string;
  statsJson: string | null;
  etag: string | null;
  lastModified: string | null;
  lastSuccessfulRefreshAt: number | null;
  lastAttemptedRefreshAt: number | null;
  lastError: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export type UpsertPluginMarketplaceInput = Omit<
  PluginMarketplaceRow,
  "enabled" | "createdAt" | "updatedAt"
>;

export interface PluginMarketplaceIconRow {
  marketplaceName: string;
  entryId: string;
  sourceUrl: string;
  contentType: string;
  etag: string | null;
  contentHash: string;
  bytes: Buffer;
  updatedAt: number;
}

export interface PluginMarketplaceScreenshotRow {
  marketplaceName: string;
  entryId: string;
  
  position: number;
  
  sourceUrl: string;
  contentType: string;
  contentHash: string;
  bytes: Buffer;
  updatedAt: number;
}

export type UpsertPluginMarketplaceScreenshotInput = Omit<
  PluginMarketplaceScreenshotRow,
  "updatedAt"
>;

export type UpsertPluginMarketplaceIconInput = Omit<
  PluginMarketplaceIconRow,
  "updatedAt"
>;

export function getPluginMarketplace(
  db: DbQueryConnection,
  name: string,
): PluginMarketplaceRow | undefined {
  return db
    .select()
    .from(pluginMarketplaces)
    .where(eq(pluginMarketplaces.name, name))
    .get();
}

export function listPluginMarketplaces(
  db: DbQueryConnection,
): PluginMarketplaceRow[] {
  return db
    .select()
    .from(pluginMarketplaces)
    .orderBy(asc(pluginMarketplaces.name))
    .all();
}

export function deletePluginMarketplace(
  db: DbQueryConnection,
  name: string,
): boolean {
  db.delete(pluginMarketplaceIcons)
    .where(eq(pluginMarketplaceIcons.marketplaceName, name))
    .run();
  db.delete(pluginMarketplaceScreenshots)
    .where(eq(pluginMarketplaceScreenshots.marketplaceName, name))
    .run();
  return (
    db.delete(pluginMarketplaces).where(eq(pluginMarketplaces.name, name)).run()
      .changes > 0
  );
}

export function upsertPluginMarketplace(
  db: DbQueryConnection,
  input: UpsertPluginMarketplaceInput,
): PluginMarketplaceRow {
  const now = Date.now();
  const { name, ...columns } = input;
  db.insert(pluginMarketplaces)
    .values({ name, ...columns, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: pluginMarketplaces.name,
      set: { ...columns, updatedAt: now },
    })
    .run();
  const row = getPluginMarketplace(db, name);
  if (row === undefined) {
    throw new Error(`plugin marketplace "${name}" missing after upsert`);
  }
  return row;
}

export function setPluginMarketplaceEnabled(
  db: DbQueryConnection,
  name: string,
  enabled: boolean,
): PluginMarketplaceRow | undefined {
  db.update(pluginMarketplaces)
    .set({ enabled, updatedAt: Date.now() })
    .where(eq(pluginMarketplaces.name, name))
    .run();
  return getPluginMarketplace(db, name);
}

export function recordPluginMarketplaceRefreshFailure(
  db: DbConnection,
  name: string,
  attemptedAt: number,
  error: string,
): PluginMarketplaceRow | undefined {
  db.update(pluginMarketplaces)
    .set({
      lastAttemptedRefreshAt: attemptedAt,
      lastError: error,
      updatedAt: attemptedAt,
    })
    .where(eq(pluginMarketplaces.name, name))
    .run();
  return getPluginMarketplace(db, name);
}

export function listPluginMarketplaceIcons(
  db: DbQueryConnection,
  marketplaceName: string,
): PluginMarketplaceIconRow[] {
  return db
    .select()
    .from(pluginMarketplaceIcons)
    .where(eq(pluginMarketplaceIcons.marketplaceName, marketplaceName))
    .all();
}

export function listPluginMarketplaceIconMetadata(
  db: DbQueryConnection,
  marketplaces: readonly string[],
) {
  return db
    .select({
      marketplaceName: pluginMarketplaceIcons.marketplaceName,
      entryId: pluginMarketplaceIcons.entryId,
      contentHash: pluginMarketplaceIcons.contentHash,
      contentType: pluginMarketplaceIcons.contentType,
    })
    .from(pluginMarketplaceIcons)
    .where(inArray(pluginMarketplaceIcons.marketplaceName, marketplaces))
    .all();
}

export function getPluginMarketplaceIcon(
  db: DbQueryConnection,
  marketplaceName: string,
  entryId: string,
): PluginMarketplaceIconRow | undefined {
  return db
    .select()
    .from(pluginMarketplaceIcons)
    .where(
      and(
        eq(pluginMarketplaceIcons.marketplaceName, marketplaceName),
        eq(pluginMarketplaceIcons.entryId, entryId),
      ),
    )
    .get();
}

function upsertPluginMarketplaceIcon(
  db: DbQueryConnection,
  input: UpsertPluginMarketplaceIconInput,
): void {
  const now = Date.now();
  db.insert(pluginMarketplaceIcons)
    .values({ ...input, updatedAt: now })
    .onConflictDoUpdate({
      target: [
        pluginMarketplaceIcons.marketplaceName,
        pluginMarketplaceIcons.entryId,
      ],
      set: {
        sourceUrl: input.sourceUrl,
        contentType: input.contentType,
        etag: input.etag,
        contentHash: input.contentHash,
        bytes: input.bytes,
        updatedAt: now,
      },
    })
    .run();
}

export function replacePluginMarketplaceIcons(
  db: DbQueryConnection,
  marketplaceName: string,
  icons: readonly UpsertPluginMarketplaceIconInput[],
): void {
  db.delete(pluginMarketplaceIcons)
    .where(eq(pluginMarketplaceIcons.marketplaceName, marketplaceName))
    .run();
  for (const icon of icons) upsertPluginMarketplaceIcon(db, icon);
}


export function listPluginMarketplaceScreenshots(
  db: DbQueryConnection,
  marketplaceName: string,
): Omit<PluginMarketplaceScreenshotRow, "bytes">[] {
  return db
    .select({
      marketplaceName: pluginMarketplaceScreenshots.marketplaceName,
      entryId: pluginMarketplaceScreenshots.entryId,
      position: pluginMarketplaceScreenshots.position,
      sourceUrl: pluginMarketplaceScreenshots.sourceUrl,
      contentType: pluginMarketplaceScreenshots.contentType,
      contentHash: pluginMarketplaceScreenshots.contentHash,
      updatedAt: pluginMarketplaceScreenshots.updatedAt,
    })
    .from(pluginMarketplaceScreenshots)
    .where(eq(pluginMarketplaceScreenshots.marketplaceName, marketplaceName))
    .orderBy(
      asc(pluginMarketplaceScreenshots.entryId),
      asc(pluginMarketplaceScreenshots.position),
    )
    .all();
}

export function getPluginMarketplaceScreenshot(
  db: DbQueryConnection,
  marketplaceName: string,
  entryId: string,
  position: number,
): PluginMarketplaceScreenshotRow | undefined {
  return db
    .select()
    .from(pluginMarketplaceScreenshots)
    .where(
      and(
        eq(pluginMarketplaceScreenshots.marketplaceName, marketplaceName),
        eq(pluginMarketplaceScreenshots.entryId, entryId),
        eq(pluginMarketplaceScreenshots.position, position),
      ),
    )
    .get();
}


function screenshotKey(entryId: string, position: number): string {
  return `${entryId}\u0000${position}`;
}

export function replacePluginMarketplaceScreenshots(
  db: DbQueryConnection,
  marketplaceName: string,
  screenshots: readonly UpsertPluginMarketplaceScreenshotInput[],
): void {
  const stored = new Map(
    db
      .select({
        entryId: pluginMarketplaceScreenshots.entryId,
        position: pluginMarketplaceScreenshots.position,
        sourceUrl: pluginMarketplaceScreenshots.sourceUrl,
        contentType: pluginMarketplaceScreenshots.contentType,
        contentHash: pluginMarketplaceScreenshots.contentHash,
      })
      .from(pluginMarketplaceScreenshots)
      .where(eq(pluginMarketplaceScreenshots.marketplaceName, marketplaceName))
      .all()
      .map((row) => [screenshotKey(row.entryId, row.position), row] as const),
  );
  const now = Date.now();
  const kept = new Set<string>();
  for (const screenshot of screenshots) {
    const key = screenshotKey(screenshot.entryId, screenshot.position);
    kept.add(key);
    const existing = stored.get(key);
    if (
      existing !== undefined &&
      existing.contentHash === screenshot.contentHash &&
      existing.sourceUrl === screenshot.sourceUrl &&
      existing.contentType === screenshot.contentType
    ) {
      continue;
    }
    db.insert(pluginMarketplaceScreenshots)
      .values({ ...screenshot, updatedAt: now })
      .onConflictDoUpdate({
        target: [
          pluginMarketplaceScreenshots.marketplaceName,
          pluginMarketplaceScreenshots.entryId,
          pluginMarketplaceScreenshots.position,
        ],
        set: {
          sourceUrl: screenshot.sourceUrl,
          contentType: screenshot.contentType,
          contentHash: screenshot.contentHash,
          bytes: screenshot.bytes,
          updatedAt: now,
        },
      })
      .run();
  }
  for (const [key, row] of stored) {
    if (kept.has(key)) continue;
    db.delete(pluginMarketplaceScreenshots)
      .where(
        and(
          eq(pluginMarketplaceScreenshots.marketplaceName, marketplaceName),
          eq(pluginMarketplaceScreenshots.entryId, row.entryId),
          eq(pluginMarketplaceScreenshots.position, row.position),
        ),
      )
      .run();
  }
}
