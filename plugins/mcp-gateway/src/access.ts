import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const ACCESS_MIGRATIONS = [
  "ALTER TABLE connections ADD COLUMN home_project_id TEXT",
  "ALTER TABLE connections ADD COLUMN created_by TEXT NOT NULL DEFAULT 'user'",
  "ALTER TABLE connections ADD COLUMN imported_from TEXT",
  "CREATE INDEX connections_home ON connections (home_project_id)",
  `CREATE TABLE connection_overrides (
    connection_id TEXT NOT NULL,
    target_kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, target_kind, target_id)
  ) STRICT`,
  "CREATE INDEX connection_overrides_target ON connection_overrides (target_kind, target_id)",
  `CREATE TABLE tool_overrides (
    connection_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, tool)
  ) STRICT`,
];

export interface Scope {
  threadId: string | null;
  projectId: string | null;
}

export const EVERYWHERE: Scope = { threadId: null, projectId: null };

export const overrideSchema = z.enum(["on", "off"]).nullable();
export type Override = z.infer<typeof overrideSchema>;

export type TargetKind = "project" | "thread";

export interface ConnectionOverrides {
  projects: { projectId: string; enabled: boolean }[];
  threads: { threadId: string; enabled: boolean }[];
}

export interface AccessRow {
  connectionId: string;
  homeProjectId: string | null;
  enabled: boolean;
  project: Override;
  thread: Override;
}

const overrideRowSchema = z.object({
  target_kind: z.enum(["project", "thread"]),
  target_id: z.string(),
  enabled: z.number(),
});

const scopedRowSchema = z.object({
  id: z.string(),
  home_project_id: z.string().nullable(),
  enabled: z.number(),
  project_enabled: z.number().nullable(),
  thread_enabled: z.number().nullable(),
});

function toOverride(value: number | null): Override {
  return value === null ? null : value === 1 ? "on" : "off";
}

export function isOn(row: AccessRow, scope: Scope): boolean {
  if (row.homeProjectId !== null && row.homeProjectId !== scope.projectId) {
    return false;
  }
  if (row.thread !== null) return row.thread === "on";
  if (row.project !== null) return row.project === "on";
  return row.enabled;
}

export interface AccessStore {
  rows(scope: Scope): AccessRow[];

  visible(scope: Scope): Set<string>;
  overrides(connectionId: string): ConnectionOverrides;
  set(
    connectionId: string,
    target: { kind: TargetKind; id: string },
    value: Override,
  ): boolean;
  disabledTools(connectionIds: readonly string[]): Map<string, Set<string>>;
  setTool(connectionId: string, tool: string, enabled: boolean): boolean;
  forget(connectionId: string): void;
}

export function createAccessStore(
  db: Database,
  now: () => number = Date.now,
): AccessStore {
  const rows = (scope: Scope): AccessRow[] =>
    z
      .array(scopedRowSchema)
      .parse(
        db
          .prepare(
            `SELECT c.id, c.home_project_id, c.enabled,
                    p.enabled AS project_enabled, t.enabled AS thread_enabled
             FROM connections c
             LEFT JOIN connection_overrides p
               ON p.connection_id = c.id AND p.target_kind = 'project' AND p.target_id = ?
             LEFT JOIN connection_overrides t
               ON t.connection_id = c.id AND t.target_kind = 'thread' AND t.target_id = ?
             WHERE c.home_project_id IS NULL OR c.home_project_id = ?
             ORDER BY c.slug`,
          )
          .all(
            scope.projectId ?? "",
            scope.threadId ?? "",
            scope.projectId ?? "",
          ),
      )
      .map((row) => ({
        connectionId: row.id,
        homeProjectId: row.home_project_id,
        enabled: row.enabled === 1,
        project:
          scope.projectId === null ? null : toOverride(row.project_enabled),
        thread: scope.threadId === null ? null : toOverride(row.thread_enabled),
      }));
  return {
    rows,
    visible(scope) {
      return new Set(
        rows(scope)
          .filter((row) => isOn(row, scope))
          .map((row) => row.connectionId),
      );
    },
    overrides(connectionId) {
      const found = z
        .array(overrideRowSchema)
        .parse(
          db
            .prepare(
              "SELECT target_kind, target_id, enabled FROM connection_overrides WHERE connection_id = ? ORDER BY target_kind, target_id",
            )
            .all(connectionId),
        );
      return {
        projects: found
          .filter((row) => row.target_kind === "project")
          .map((row) => ({
            projectId: row.target_id,
            enabled: row.enabled === 1,
          })),
        threads: found
          .filter((row) => row.target_kind === "thread")
          .map((row) => ({
            threadId: row.target_id,
            enabled: row.enabled === 1,
          })),
      };
    },
    set(connectionId, target, value) {
      const result =
        value === null
          ? db
              .prepare(
                "DELETE FROM connection_overrides WHERE connection_id = ? AND target_kind = ? AND target_id = ?",
              )
              .run(connectionId, target.kind, target.id)
          : db
              .prepare(
                `INSERT INTO connection_overrides (connection_id, target_kind, target_id, enabled, updated_at)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (connection_id, target_kind, target_id)
                 DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at
                 WHERE enabled != excluded.enabled`,
              )
              .run(
                connectionId,
                target.kind,
                target.id,
                value === "on" ? 1 : 0,
                now(),
              );
      return result.changes > 0;
    },
    disabledTools(connectionIds) {
      const disabled = new Map<string, Set<string>>();
      if (connectionIds.length === 0) return disabled;
      const found = z
        .array(z.object({ connection_id: z.string(), tool: z.string() }))
        .parse(
          db
            .prepare(
              `SELECT connection_id, tool FROM tool_overrides
               WHERE enabled = 0 AND connection_id IN (${connectionIds.map(() => "?").join(", ")})`,
            )
            .all(...connectionIds),
        );
      for (const row of found) {
        const tools = disabled.get(row.connection_id) ?? new Set<string>();
        tools.add(row.tool);
        disabled.set(row.connection_id, tools);
      }
      return disabled;
    },
    setTool(connectionId, tool, enabled) {
      const result = enabled
        ? db
            .prepare(
              "DELETE FROM tool_overrides WHERE connection_id = ? AND tool = ?",
            )
            .run(connectionId, tool)
        : db
            .prepare(
              `INSERT INTO tool_overrides (connection_id, tool, enabled, updated_at)
               VALUES (?, ?, 0, ?)
               ON CONFLICT (connection_id, tool) DO NOTHING`,
            )
            .run(connectionId, tool, now());
      return result.changes > 0;
    },
    forget(connectionId) {
      db.prepare(
        "DELETE FROM connection_overrides WHERE connection_id = ?",
      ).run(connectionId);
      db.prepare("DELETE FROM tool_overrides WHERE connection_id = ?").run(
        connectionId,
      );
    },
  };
}
