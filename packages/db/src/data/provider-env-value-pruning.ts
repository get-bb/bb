import { sql } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";

export function pruneProviderEnvValueWindow(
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
    WHERE thread_id = ${args.threadId} AND type = 'provider.env-resolved'
      AND sequence > ${args.afterSequence} AND sequence <= ${args.throughSequence}
    ORDER BY sequence LIMIT ${args.limit}
  `);
  const removed =
    rows.length === 0
      ? 0
      : db.run(sql`
    UPDATE events SET data = json_set(data, '$.entries', (
      SELECT json_group_array(json_remove(entry.value, '$.value') ORDER BY entry.key)
      FROM json_each(events.data, '$.entries') AS entry
    ))
    WHERE id IN (${sql.join(
      rows.map((row) => sql`${row.id}`),
      sql`, `,
    )})
      AND CASE WHEN json_valid(data) THEN EXISTS (
        SELECT 1 FROM json_each(events.data, '$.entries') AS entry
        WHERE json_extract(entry.value, '$.source') = 'shell'
          AND json_type(entry.value, '$.value') IS NOT NULL
      ) ELSE 0 END
  `).changes;
  return {
    removed,
    scanned: rows.length,
    complete: rows.length < args.limit,
    nextSequence: rows.at(-1)?.sequence ?? args.afterSequence,
  };
}
