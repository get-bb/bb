import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { MAX_NAME_LENGTH, clip } from "./engine/activity.js";
import type {
  CallOutcome,
  ServerLogRecord,
  ToolCallRecord,
} from "./engine/activity.js";
import { logLevelSchema } from "./engine/logging.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export { ACTIVITY_CHANNEL } from "./activity-text.js";
export const CALLS_KEPT = 500;
export const CALLS_SHOWN = 100;
export const CALLS_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
export const LOGS_KEPT = 200;
const PUBLISH_AFTER_MS = 250;

export const ACTIVITY_MIGRATIONS = [
  `CREATE TABLE tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    thread_id TEXT,
    outcome TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    at INTEGER NOT NULL
  ) STRICT`,
  "CREATE INDEX tool_calls_connection ON tool_calls (connection_id, id)",
];

export const callOutcomeSchema = z.enum([
  "ok",
  "error",
  "failed",
  "timed_out",
  "stopped",
  "task",
]);

export const toolCallSchema = z.strictObject({
  id: z.number(),
  tool: z.string(),
  threadId: z.string().nullable(),
  outcome: callOutcomeSchema,
  durationMs: z.number(),
  at: z.number(),
});

export const serverLogSchema = z.strictObject({
  id: z.number(),
  level: logLevelSchema,
  logger: z.string().nullable(),
  text: z.string(),
  at: z.number(),
});

export type ToolCall = z.infer<typeof toolCallSchema>;
export type ServerLog = z.infer<typeof serverLogSchema>;

const rowSchema = z.object({
  id: z.number(),
  tool: z.string(),
  thread_id: z.string().nullable(),
  outcome: z.string(),
  duration_ms: z.number(),
  at: z.number(),
});

function outcomeOf(value: string): CallOutcome {
  const parsed = callOutcomeSchema.safeParse(value);
  return parsed.success ? parsed.data : "failed";
}

export interface Activity {
  recordCall(call: ToolCallRecord): void;
  recordLog(message: ServerLogRecord): void;
  calls(connectionId: string, limit?: number): ToolCall[];
  logs(connectionId: string): ServerLog[];
  forget(connectionId: string): void;
  close(): void;
}

export function createActivity(
  db: Database,
  options: {
    publish(connectionId: string): void;
    now?: () => number;
    publishAfterMs?: number;
  },
): Activity {
  const now = options.now ?? Date.now;
  const publishAfterMs = options.publishAfterMs ?? PUBLISH_AFTER_MS;
  const insert = db.prepare(
    "INSERT INTO tool_calls (connection_id, tool, thread_id, outcome, duration_ms, at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const trim = db.prepare(
    "DELETE FROM tool_calls WHERE connection_id = ? AND id <= (SELECT id FROM tool_calls WHERE connection_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)",
  );
  const expire = db.prepare("DELETE FROM tool_calls WHERE at < ?");
  const select = db.prepare(
    "SELECT id, tool, thread_id, outcome, duration_ms, at FROM tool_calls WHERE connection_id = ? ORDER BY id DESC LIMIT ?",
  );
  const remove = db.prepare("DELETE FROM tool_calls WHERE connection_id = ?");
  const logs = new Map<string, { next: number; entries: ServerLog[] }>();
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const changed = (connectionId: string): void => {
    if (closed) return;
    pending.add(connectionId);
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      const ids = [...pending];
      pending.clear();
      for (const id of ids) {
        try {
          options.publish(id);
        } catch {
          closed = true;
          return;
        }
      }
    }, publishAfterMs);
    timer.unref?.();
  };

  return {
    recordCall(call) {
      insert.run(
        call.connectionId,
        clip(call.tool, MAX_NAME_LENGTH),
        call.threadId,
        call.outcome,
        Math.round(call.durationMs),
        call.at,
      );
      trim.run(call.connectionId, call.connectionId, CALLS_KEPT);
      expire.run(now() - CALLS_MAX_AGE_MS);
      changed(call.connectionId);
    },
    recordLog(message) {
      const ring = logs.get(message.connectionId) ?? { next: 1, entries: [] };
      ring.entries.push({
        id: ring.next,
        level: message.level,
        logger:
          message.logger === null
            ? null
            : clip(message.logger, MAX_NAME_LENGTH),
        text: message.text,
        at: message.at,
      });
      ring.next += 1;
      if (ring.entries.length > LOGS_KEPT) {
        ring.entries.splice(0, ring.entries.length - LOGS_KEPT);
      }
      logs.set(message.connectionId, ring);
      changed(message.connectionId);
    },
    calls(connectionId, limit = CALLS_SHOWN) {
      return select.all(connectionId, limit).map((row) => {
        const parsed = rowSchema.parse(row);
        return {
          id: parsed.id,
          tool: parsed.tool,
          threadId: parsed.thread_id,
          outcome: outcomeOf(parsed.outcome),
          durationMs: parsed.duration_ms,
          at: parsed.at,
        };
      });
    },
    logs(connectionId) {
      return [...(logs.get(connectionId)?.entries ?? [])].reverse();
    },
    forget(connectionId) {
      remove.run(connectionId);
      logs.delete(connectionId);
      changed(connectionId);
    },
    close() {
      closed = true;
      pending.clear();
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
