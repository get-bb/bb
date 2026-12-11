import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const APP_MIGRATIONS = [
  `CREATE TABLE app_snapshots (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    connection_slug TEXT NOT NULL,
    connection_name TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    tool_title TEXT,
    resource_uri TEXT NOT NULL,
    html TEXT NOT NULL,
    digest TEXT NOT NULL,
    ui TEXT NOT NULL,
    input TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (thread_id, call_id)
  ) STRICT`,
];

const domainsSchema = z
  .array(z.string().max(512))
  .max(64)
  .optional()
  .catch(undefined);

export const appUiSchema = z.object({
  csp: z
    .object({
      connectDomains: domainsSchema,
      resourceDomains: domainsSchema,
      frameDomains: domainsSchema,
      baseUriDomains: domainsSchema,
    })
    .optional()
    .catch(undefined),
  permissions: z.record(z.string(), z.unknown()).optional().catch(undefined),
  domain: z.string().max(512).optional().catch(undefined),
  prefersBorder: z.boolean().optional().catch(undefined),
});

export type AppUi = z.infer<typeof appUiSchema>;

export interface AppSnapshot {
  id: string;
  threadId: string;
  projectId: string;
  callId: string;
  connection: { id: string; slug: string; name: string };
  tool: { name: string; title: string | null };
  resourceUri: string;
  html: string;
  digest: string;
  ui: AppUi;
  input: Record<string, unknown>;
  result: unknown;
  createdAt: number;
}

const rowSchema = z.object({
  id: z.string(),
  thread_id: z.string(),
  project_id: z.string(),
  call_id: z.string(),
  connection_id: z.string(),
  connection_slug: z.string(),
  connection_name: z.string(),
  tool_name: z.string(),
  tool_title: z.string().nullable(),
  resource_uri: z.string(),
  html: z.string(),
  digest: z.string(),
  ui: z.string(),
  input: z.string(),
  result: z.string(),
  created_at: z.number(),
});

const inputSchema = z.record(z.string(), z.unknown());

function toSnapshot(row: z.infer<typeof rowSchema>): AppSnapshot {
  return {
    id: row.id,
    threadId: row.thread_id,
    projectId: row.project_id,
    callId: row.call_id,
    connection: {
      id: row.connection_id,
      slug: row.connection_slug,
      name: row.connection_name,
    },
    tool: { name: row.tool_name, title: row.tool_title },
    resourceUri: row.resource_uri,
    html: row.html,
    digest: row.digest,
    ui: appUiSchema.parse(JSON.parse(row.ui)),
    input: inputSchema.parse(JSON.parse(row.input)),
    result: JSON.parse(row.result),
    createdAt: row.created_at,
  };
}

export interface AppSnapshotStore {
  put(snapshot: AppSnapshot): void;
  find(threadId: string, callId: string): AppSnapshot | null;
  get(id: string): AppSnapshot | null;
  forgetThread(threadId: string): number;
}

export function createAppSnapshotStore(db: Database): AppSnapshotStore {
  const one = (sql: string, ...params: string[]): AppSnapshot | null => {
    const row = db.prepare(sql).get(...params);
    return row === undefined ? null : toSnapshot(rowSchema.parse(row));
  };
  return {
    put(snapshot) {
      db.prepare(
        `INSERT OR REPLACE INTO app_snapshots (id, thread_id, project_id, call_id, connection_id, connection_slug, connection_name, tool_name, tool_title, resource_uri, html, digest, ui, input, result, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        snapshot.id,
        snapshot.threadId,
        snapshot.projectId,
        snapshot.callId,
        snapshot.connection.id,
        snapshot.connection.slug,
        snapshot.connection.name,
        snapshot.tool.name,
        snapshot.tool.title,
        snapshot.resourceUri,
        snapshot.html,
        snapshot.digest,
        JSON.stringify(snapshot.ui),
        JSON.stringify(snapshot.input),
        JSON.stringify(snapshot.result),
        snapshot.createdAt,
      );
    },
    find: (threadId, callId) =>
      one(
        "SELECT * FROM app_snapshots WHERE thread_id = ? AND call_id = ?",
        threadId,
        callId,
      ),
    get: (id) => one("SELECT * FROM app_snapshots WHERE id = ?", id),
    forgetThread: (threadId) =>
      Number(
        db
          .prepare("DELETE FROM app_snapshots WHERE thread_id = ?")
          .run(threadId).changes,
      ),
  };
}
