import { isBeforeLatestThreadEvent } from "./event-pruning-guards.js";
import { sql } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";

export function pruneExtensionStateWindow(
  db: DbQueryConnection,
  args: {
    threadId: string;
    afterSequence: number;
    throughSequence: number;
    limit: number;
  },
) {
  const rows = db.all<{ id: string; sequence: number; kind: string | null }>(sql`
    SELECT
      id,
      sequence,
      CASE
        WHEN json_valid(data) AND json_type(data, '$.kind') = 'text'
          THEN json_extract(data, '$.kind')
        ELSE NULL
      END AS kind
    FROM events INDEXED BY events_thread_type_sequence_idx
    WHERE thread_id = ${args.threadId} AND type = 'thread/extensionState/updated'
      AND sequence > ${args.afterSequence} AND sequence <= ${args.throughSequence}
    ORDER BY sequence LIMIT ${args.limit}
  `);
  const maxInChunkByKind = new Map<string, number>();
  for (const row of rows) {
    if (row.kind !== null) {
      maxInChunkByKind.set(row.kind, row.sequence);
    }
  }
  const latestByKind = new Map<string, number>();
  for (const [kind, maxInChunk] of maxInChunkByKind) {
    const later = db.get<{ sequence: number }>(sql`
      SELECT sequence FROM events INDEXED BY events_thread_type_sequence_idx
      WHERE thread_id = ${args.threadId}
        AND type = 'thread/extensionState/updated'
        AND sequence > ${maxInChunk}
        AND json_valid(data)
        AND json_extract(data, '$.kind') = ${kind}
      ORDER BY sequence LIMIT 1
    `);
    latestByKind.set(kind, later ? later.sequence : maxInChunk);
  }
  const discardedIds = rows
    .filter((row) => {
      if (row.kind === null) return false;
      const latest = latestByKind.get(row.kind);
      return latest !== undefined && row.sequence < latest;
    })
    .map((row) => row.id);
  const removed =
    discardedIds.length === 0
      ? 0
      : db.run(sql`
    DELETE FROM events WHERE id IN (${sql.join(
      discardedIds.map((id) => sql`${id}`),
      sql`, `,
    )})
      AND ${isBeforeLatestThreadEvent(args.threadId)}
  `).changes;
  return {
    removed,
    scanned: rows.length,
    complete: rows.length < args.limit,
    nextSequence: rows.at(-1)?.sequence ?? args.afterSequence,
  };
}
