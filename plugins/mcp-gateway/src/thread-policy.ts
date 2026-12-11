import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const POLICY_MIGRATIONS = [
  `CREATE TABLE thread_management (
    thread_id TEXT PRIMARY KEY,
    setting TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE ask_first (
    connection_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, tool)
  ) STRICT`,
  `CREATE TABLE thread_tool_allowances (
    thread_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    allowed_at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, connection_id, tool)
  ) STRICT`,
  "CREATE INDEX thread_tool_allowances_connection ON thread_tool_allowances (connection_id)",
];

export const managementSchema = z.enum(["off", "ask", "allow"]);
export type Management = z.infer<typeof managementSchema>;

export const DEFAULT_MANAGEMENT: Management = "ask";

export const EVERY_TOOL = "*";

export interface AskFirst {
  connection: boolean;
  tools: ReadonlySet<string>;
}

export interface ThreadPolicy {
  management(threadId: string): Management;
  setManagement(threadId: string, setting: Management): boolean;
  askFirst(connectionId: string): AskFirst;
  asksFirst(connectionId: string, tool: string): boolean;
  setAskFirst(connectionId: string, tool: string | null, on: boolean): boolean;
  allowed(threadId: string, connectionId: string, tool: string): boolean;
  allow(threadId: string, connectionId: string, tool: string): void;
  forgetThread(threadId: string): void;
  forgetConnection(connectionId: string): void;
}

export function createThreadPolicy(
  db: Database,
  now: () => number = Date.now,
): ThreadPolicy {
  const askFirst = (connectionId: string): AskFirst => {
    const rows = z
      .array(z.object({ tool: z.string() }))
      .parse(
        db
          .prepare("SELECT tool FROM ask_first WHERE connection_id = ?")
          .all(connectionId),
      );
    return {
      connection: rows.some((row) => row.tool === EVERY_TOOL),
      tools: new Set(
        rows.filter((row) => row.tool !== EVERY_TOOL).map((row) => row.tool),
      ),
    };
  };
  return {
    management(threadId) {
      const row = z
        .object({ setting: managementSchema })
        .optional()
        .parse(
          db
            .prepare(
              "SELECT setting FROM thread_management WHERE thread_id = ?",
            )
            .get(threadId),
        );
      return row?.setting ?? DEFAULT_MANAGEMENT;
    },
    setManagement(threadId, setting) {
      const result =
        setting === DEFAULT_MANAGEMENT
          ? db
              .prepare("DELETE FROM thread_management WHERE thread_id = ?")
              .run(threadId)
          : db
              .prepare(
                `INSERT INTO thread_management (thread_id, setting, updated_at) VALUES (?, ?, ?)
                 ON CONFLICT (thread_id) DO UPDATE SET setting = excluded.setting, updated_at = excluded.updated_at
                 WHERE setting != excluded.setting`,
              )
              .run(threadId, setting, now());
      return result.changes > 0;
    },
    askFirst,
    asksFirst(connectionId, tool) {
      const found = askFirst(connectionId);
      return found.connection || found.tools.has(tool);
    },
    setAskFirst(connectionId, tool, on) {
      const key = tool ?? EVERY_TOOL;
      const result = on
        ? db
            .prepare(
              `INSERT INTO ask_first (connection_id, tool, updated_at) VALUES (?, ?, ?)
               ON CONFLICT (connection_id, tool) DO NOTHING`,
            )
            .run(connectionId, key, now())
        : db
            .prepare(
              "DELETE FROM ask_first WHERE connection_id = ? AND tool = ?",
            )
            .run(connectionId, key);
      return result.changes > 0;
    },
    allowed(threadId, connectionId, tool) {
      return (
        db
          .prepare(
            "SELECT 1 AS found FROM thread_tool_allowances WHERE thread_id = ? AND connection_id = ? AND tool = ?",
          )
          .get(threadId, connectionId, tool) !== undefined
      );
    },
    allow(threadId, connectionId, tool) {
      db.prepare(
        `INSERT INTO thread_tool_allowances (thread_id, connection_id, tool, allowed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (thread_id, connection_id, tool) DO NOTHING`,
      ).run(threadId, connectionId, tool, now());
    },
    forgetThread(threadId) {
      db.prepare("DELETE FROM thread_management WHERE thread_id = ?").run(
        threadId,
      );
      db.prepare("DELETE FROM thread_tool_allowances WHERE thread_id = ?").run(
        threadId,
      );
    },
    forgetConnection(connectionId) {
      db.prepare("DELETE FROM ask_first WHERE connection_id = ?").run(
        connectionId,
      );
      db.prepare(
        "DELETE FROM thread_tool_allowances WHERE connection_id = ?",
      ).run(connectionId);
    },
  };
}

export const MANAGEMENT_RANK: Record<Management, number> = {
  off: 0,
  ask: 1,
  allow: 2,
};

export interface PolicyControls {
  management(threadId: string): Management;
  setManagement(threadId: string, setting: Management): Management;
  askFirst(connection: string): { connection: boolean; tools: string[] };
  setAskFirst(
    connection: string,
    tool: string | null,
    on: boolean,
  ): { connection: boolean; tools: string[] };
}

export function createPolicyControls(deps: {
  policy: ThreadPolicy;
  connectionId(reference: string): string;
  changed(): void;
}): PolicyControls {
  const { policy } = deps;
  const askFirst = (connectionId: string) => {
    const found = policy.askFirst(connectionId);
    return { connection: found.connection, tools: [...found.tools].sort() };
  };
  return {
    management: (threadId) => policy.management(threadId),
    setManagement(threadId, setting) {
      if (policy.setManagement(threadId, setting)) deps.changed();
      return policy.management(threadId);
    },
    askFirst: (connection) => askFirst(deps.connectionId(connection)),
    setAskFirst(connection, tool, on) {
      const id = deps.connectionId(connection);
      if (policy.setAskFirst(id, tool, on)) deps.changed();
      return askFirst(id);
    },
  };
}
