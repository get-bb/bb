import {
  isBeforeLatestThreadEvent,
  isNonDiagnosticProviderUnhandled,
} from "./event-pruning-guards.js";
import { sql } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";

export function pruneDiagnosticEventWindow(
  db: DbQueryConnection,
  args: {
    threadId: string;
    afterSequence: number;
    throughSequence: number;
    limit: number;
  },
) {
  const rows = db.all<{ id: string; sequence: number }>(sql`
    SELECT id, sequence FROM events INDEXED BY events_thread_type_sequence_idx
    WHERE thread_id = ${args.threadId} AND type = 'provider/unhandled'
      AND sequence > ${args.afterSequence} AND sequence <= ${args.throughSequence}
    ORDER BY sequence LIMIT ${args.limit}
  `);
  const removed =
    rows.length === 0
      ? 0
      : db.run(sql`
    DELETE FROM events WHERE id IN (${sql.join(
      rows.map((row) => sql`${row.id}`),
      sql`, `,
    )})
      AND ${isBeforeLatestThreadEvent(args.threadId)}
      AND NOT (CASE WHEN json_valid(data) THEN (${isNonDiagnosticProviderUnhandled}) ELSE 0 END)
  `).changes;
  return {
    removed,
    scanned: rows.length,
    complete: rows.length < args.limit,
    nextSequence: rows.at(-1)?.sequence ?? args.afterSequence,
  };
}
