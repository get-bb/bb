import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const LEGACY_SESSION_LIMIT = 256;
const CLIENT_MAX_BYTES = 16_384;

export const LEGACY_SESSION_MIGRATIONS = [
  `CREATE TABLE legacy_sessions (
    id_hash TEXT PRIMARY KEY,
    token_id TEXT NOT NULL,
    view_key TEXT NOT NULL,
    protocol_version TEXT NOT NULL,
    client TEXT NOT NULL,
    last_used INTEGER NOT NULL
  ) STRICT`,
  "CREATE INDEX legacy_sessions_last_used ON legacy_sessions (last_used)",
];

const initializeClientSchema = z.object({
  capabilities: z.record(z.string(), z.unknown()),
  clientInfo: z.record(z.string(), z.unknown()),
});

export interface LegacySessionRecord {
  tokenId: string;
  viewKey: string;
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  clientInfo: Record<string, unknown>;
  lastUsed: number;
}

export interface LegacySessionStore {
  find(sessionId: string): LegacySessionRecord | null;
  save(sessionId: string, record: LegacySessionRecord): void;
  touch(sessionId: string, at: number): void;
  drop(sessionId: string): void;
  sweep(before: number): void;
}

export function sessionHash(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}

export function initializeClient(
  params: unknown,
): Pick<LegacySessionRecord, "capabilities" | "clientInfo"> | null {
  const parsed = initializeClientSchema.safeParse(params);
  if (!parsed.success) return null;
  const client = {
    capabilities: parsed.data.capabilities,
    clientInfo: parsed.data.clientInfo,
  };
  return JSON.stringify(client).length <= CLIENT_MAX_BYTES ? client : null;
}

const rowSchema = z.object({
  token_id: z.string(),
  view_key: z.string(),
  protocol_version: z.string(),
  client: z.string(),
  last_used: z.number(),
});

export function createLegacySessionStore(
  db: Database,
  limit: number = LEGACY_SESSION_LIMIT,
): LegacySessionStore {
  return {
    find(sessionId) {
      const raw: unknown = db
        .prepare(
          "SELECT token_id, view_key, protocol_version, client, last_used FROM legacy_sessions WHERE id_hash = ?",
        )
        .get(sessionHash(sessionId));
      const row = rowSchema.safeParse(raw);
      if (!row.success) return null;
      let client: unknown;
      try {
        client = JSON.parse(row.data.client);
      } catch {
        return null;
      }
      const parsed = initializeClientSchema.safeParse(client);
      if (!parsed.success) return null;
      return {
        tokenId: row.data.token_id,
        viewKey: row.data.view_key,
        protocolVersion: row.data.protocol_version,
        capabilities: parsed.data.capabilities,
        clientInfo: parsed.data.clientInfo,
        lastUsed: row.data.last_used,
      };
    },
    save(sessionId, record) {
      db.prepare(
        `INSERT INTO legacy_sessions (id_hash, token_id, view_key, protocol_version, client, last_used)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id_hash) DO UPDATE SET token_id = excluded.token_id, view_key = excluded.view_key,
           protocol_version = excluded.protocol_version, client = excluded.client, last_used = excluded.last_used`,
      ).run(
        sessionHash(sessionId),
        record.tokenId,
        record.viewKey,
        record.protocolVersion,
        JSON.stringify({
          capabilities: record.capabilities,
          clientInfo: record.clientInfo,
        }),
        record.lastUsed,
      );
      db.prepare(
        "DELETE FROM legacy_sessions WHERE id_hash NOT IN (SELECT id_hash FROM legacy_sessions ORDER BY last_used DESC LIMIT ?)",
      ).run(limit);
    },
    touch(sessionId, at) {
      db.prepare(
        "UPDATE legacy_sessions SET last_used = ? WHERE id_hash = ?",
      ).run(at, sessionHash(sessionId));
    },
    drop(sessionId) {
      db.prepare("DELETE FROM legacy_sessions WHERE id_hash = ?").run(
        sessionHash(sessionId),
      );
    },
    sweep(before) {
      db.prepare("DELETE FROM legacy_sessions WHERE last_used < ?").run(before);
    },
  };
}

export function createMemoryLegacySessionStore(
  limit: number = LEGACY_SESSION_LIMIT,
): LegacySessionStore & { size(): number; hashes(): string[] } {
  const rows = new Map<string, LegacySessionRecord>();
  return {
    find: (sessionId) => {
      const found = rows.get(sessionHash(sessionId));
      return found === undefined ? null : { ...found };
    },
    save(sessionId, record) {
      rows.set(sessionHash(sessionId), { ...record });
      const kept = [...rows.entries()]
        .sort(([, a], [, b]) => b.lastUsed - a.lastUsed)
        .slice(0, limit);
      rows.clear();
      for (const [hash, kept_] of kept) rows.set(hash, kept_);
    },
    touch(sessionId, at) {
      const found = rows.get(sessionHash(sessionId));
      if (found !== undefined) found.lastUsed = at;
    },
    drop(sessionId) {
      rows.delete(sessionHash(sessionId));
    },
    sweep(before) {
      for (const [hash, row] of rows)
        if (row.lastUsed < before) rows.delete(hash);
    },
    size: () => rows.size,
    hashes: () => [...rows.keys()],
  };
}
