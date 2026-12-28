import { and, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import {
  exceedsPluginMetadataLimit,
  parsePersistedPluginMetadata,
  REQUIRED_PROVIDER_ROUTE_METADATA_KEY,
  type JsonObject,
} from "@bb/domain";
import type {
  DbConnection,
  DbQueryConnection,
  DbTransaction,
} from "../connection.js";
import {
  threadEnvironmentLinks,
  threadPluginMetadata,
  threads,
} from "../schema.js";

export interface ThreadPluginMetadataPatch {
  threadId: string;
  pluginId: string;
  set: JsonObject;
  remove: readonly string[];
}

export interface ThreadPluginMetadataRead {
  metadata: JsonObject;
  corrupt: boolean;
}

export type ThreadPluginMetadataPatchResult =
  | { ok: true; metadata: JsonObject; replacedCorrupt: boolean }
  | { ok: false; reason: "too_large" };

function namespaceWhere(threadId: string, pluginId: string) {
  return and(
    eq(threadPluginMetadata.threadId, threadId),
    eq(threadPluginMetadata.pluginId, pluginId),
  );
}

export function getThreadPluginMetadata(
  db: DbQueryConnection,
  threadId: string,
  pluginId: string,
): ThreadPluginMetadataRead {
  const row = db
    .select({ metadataJson: threadPluginMetadata.metadataJson })
    .from(threadPluginMetadata)
    .where(namespaceWhere(threadId, pluginId))
    .get();
  if (row === undefined) return { metadata: {}, corrupt: false };
  const metadata = parsePersistedPluginMetadata(row.metadataJson);
  return metadata === undefined
    ? { metadata: {}, corrupt: true }
    : { metadata, corrupt: false };
}

export interface RequiredProviderRouteMetadata extends ThreadPluginMetadataRead {
  pluginId: string;
}

function selectRequiredProviderRouteMetadata(
  db: DbQueryConnection,
  where: SQL | undefined,
): RequiredProviderRouteMetadata[] {
  return db
    .select({
      pluginId: threadPluginMetadata.pluginId,
      metadataJson: threadPluginMetadata.metadataJson,
      originPluginId: threads.originPluginId,
    })
    .from(threadPluginMetadata)
    .innerJoin(threads, eq(threads.id, threadPluginMetadata.threadId))
    .where(where)
    .all()
    .flatMap(({ pluginId, metadataJson, originPluginId }): RequiredProviderRouteMetadata[] => {
      const metadata = parsePersistedPluginMetadata(metadataJson);
      if (metadata === undefined) {
        return pluginId === originPluginId ||
          metadataJson.includes(REQUIRED_PROVIDER_ROUTE_METADATA_KEY)
          ? [{ pluginId, metadata: {}, corrupt: true }]
          : [];
      }
      return REQUIRED_PROVIDER_ROUTE_METADATA_KEY in metadata
        ? [{ pluginId, metadata, corrupt: false }]
        : [];
    });
}

export function listRequiredProviderRouteMetadata(
  db: DbQueryConnection,
  threadId: string,
): RequiredProviderRouteMetadata[] {
  return selectRequiredProviderRouteMetadata(
    db,
    eq(threadPluginMetadata.threadId, threadId),
  );
}

export function environmentRequiresProviderRoute(
  db: DbQueryConnection,
  environmentId: string,
): boolean {
  return (
    selectRequiredProviderRouteMetadata(
      db,
      and(
        isNull(threads.deletedAt),
        or(
          eq(threads.environmentId, environmentId),
          inArray(
            threads.id,
            db
              .select({ threadId: threadEnvironmentLinks.threadId })
              .from(threadEnvironmentLinks)
              .where(eq(threadEnvironmentLinks.environmentId, environmentId)),
          ),
        ),
      ),
    ).length > 0
  );
}

export class ProviderRouteInheritanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderRouteInheritanceError";
  }
}

export function inheritRequiredProviderRoutes(
  db: DbQueryConnection,
  args: {
    sourceThreadIds: readonly string[];
    requested: { pluginId: string; metadata: JsonObject } | null;
  },
): Map<string, JsonObject> {
  const { requested } = args;
  const result = new Map<string, JsonObject>();
  for (const threadId of new Set(args.sourceThreadIds)) {
    for (const route of listRequiredProviderRouteMetadata(db, threadId)) {
      if (
        requested?.pluginId === route.pluginId &&
        REQUIRED_PROVIDER_ROUTE_METADATA_KEY in requested.metadata
      )
        continue;
      if (route.corrupt)
        throw new ProviderRouteInheritanceError(
          "The selected provider account of the thread this one comes from could not be read.",
        );
      const existing = result.get(route.pluginId);
      if (
        existing !== undefined &&
        JSON.stringify(existing[REQUIRED_PROVIDER_ROUTE_METADATA_KEY]) !==
          JSON.stringify(route.metadata[REQUIRED_PROVIDER_ROUTE_METADATA_KEY])
      )
        throw new ProviderRouteInheritanceError(
          "The parent thread and the thread starting this one require different provider accounts. Choose an account explicitly.",
        );
      result.set(route.pluginId, route.metadata);
    }
  }
  if (requested !== null)
    result.set(requested.pluginId, {
      ...result.get(requested.pluginId),
      ...requested.metadata,
    });
  return result;
}

export function listThreadPluginMetadataRows(
  db: DbQueryConnection,
  threadId: string,
  pluginIds: readonly string[],
): Array<{ pluginId: string; metadataJson: string }> {
  if (pluginIds.length === 0) return [];
  return db
    .select({
      pluginId: threadPluginMetadata.pluginId,
      metadataJson: threadPluginMetadata.metadataJson,
    })
    .from(threadPluginMetadata)
    .where(
      and(
        eq(threadPluginMetadata.threadId, threadId),
        inArray(threadPluginMetadata.pluginId, [...pluginIds]),
      ),
    )
    .all();
}

export function listPluginThreadMetadata(
  db: DbQueryConnection,
  pluginId: string,
  threadIds: readonly string[],
): {
  threads: Array<{ threadId: string; metadata: JsonObject }>;
  corruptThreadIds: string[];
} {
  if (threadIds.length === 0) return { threads: [], corruptThreadIds: [] };
  const rows = db
    .select({
      threadId: threadPluginMetadata.threadId,
      metadataJson: threadPluginMetadata.metadataJson,
    })
    .from(threadPluginMetadata)
    .where(
      and(
        eq(threadPluginMetadata.pluginId, pluginId),
        inArray(threadPluginMetadata.threadId, [...threadIds]),
      ),
    )
    .all();
  const result: Array<{ threadId: string; metadata: JsonObject }> = [];
  const corruptThreadIds: string[] = [];
  for (const row of rows) {
    const metadata = parsePersistedPluginMetadata(row.metadataJson);
    if (metadata === undefined) {
      corruptThreadIds.push(row.threadId);
    } else {
      result.push({ threadId: row.threadId, metadata });
    }
  }
  return { threads: result, corruptThreadIds };
}

export function insertThreadPluginMetadata(
  db: DbConnection | DbTransaction,
  input: { threadId: string; pluginId: string; metadata: JsonObject },
): void {
  db.insert(threadPluginMetadata)
    .values({
      threadId: input.threadId,
      pluginId: input.pluginId,
      metadataJson: JSON.stringify(input.metadata),
    })
    .run();
}

export function patchThreadPluginMetadata(
  db: DbConnection,
  input: ThreadPluginMetadataPatch,
): ThreadPluginMetadataPatchResult {
  return db.transaction(
    (tx) => {
      const existing = getThreadPluginMetadata(
        tx,
        input.threadId,
        input.pluginId,
      );
      const metadata: JsonObject = { ...existing.metadata, ...input.set };
      for (const key of input.remove) delete metadata[key];
      if (Object.keys(metadata).length === 0) {
        tx.delete(threadPluginMetadata)
          .where(namespaceWhere(input.threadId, input.pluginId))
          .run();
        return { ok: true, metadata, replacedCorrupt: existing.corrupt };
      }
      const metadataJson = JSON.stringify(metadata);
      if (exceedsPluginMetadataLimit(metadataJson)) {
        return { ok: false, reason: "too_large" };
      }
      tx.insert(threadPluginMetadata)
        .values({
          threadId: input.threadId,
          pluginId: input.pluginId,
          metadataJson,
        })
        .onConflictDoUpdate({
          target: [
            threadPluginMetadata.threadId,
            threadPluginMetadata.pluginId,
          ],
          set: { metadataJson },
        })
        .run();
      return { ok: true, metadata, replacedCorrupt: existing.corrupt };
    },
    { behavior: "immediate" },
  );
}
