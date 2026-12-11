import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const POLICY_MIGRATIONS = [
  `CREATE TABLE thread_management (
    thread_id TEXT PRIMARY KEY,
    setting TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT`,
];

export const managementSchema = z.enum(["off", "ask", "allow"]);
export type Management = z.infer<typeof managementSchema>;

export const DEFAULT_MANAGEMENT: Management = "ask";

export interface ThreadPolicy {
  management(threadId: string): Management;
  setManagement(threadId: string, setting: Management): boolean;
  forgetThread(threadId: string): void;
}

export function createThreadPolicy(
  db: Database,
  now: () => number = Date.now,
): ThreadPolicy {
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
    forgetThread(threadId) {
      db.prepare("DELETE FROM thread_management WHERE thread_id = ?").run(
        threadId,
      );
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
}

export function createPolicyControls(deps: {
  policy: ThreadPolicy;
  changed(): void;
}): PolicyControls {
  const { policy } = deps;
  return {
    management: (threadId) => policy.management(threadId),
    setManagement(threadId, setting) {
      if (policy.setManagement(threadId, setting)) deps.changed();
      return policy.management(threadId);
    },
  };
}
