import { LEGACY_CODEX_GOAL_EXTENSION_KIND } from "@bb/domain";
import { sql } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";

interface ExtensionStateSnapshot {
  data: string;
  providerThreadId: string | null;
}

export function pruneExtensionStateWindow(
  db: DbQueryConnection,
  args: {
    threadId: string;
    afterSequence: number;
    throughSequence: number;
    limit: number;
  },
) {
  const rows = db.all<
    ExtensionStateSnapshot & {
      id: string;
      sequence: number;
      kind: string | null;
    }
  >(sql`
    SELECT
      id,
      sequence,
      data,
      provider_thread_id AS providerThreadId,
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
  const previousByKind = new Map<string, ExtensionStateSnapshot | undefined>();
  const repeats: { id: string; kind: string; sequence: number }[] = [];
  for (const row of rows) {
    const { id, kind, sequence } = row;
    if (kind === null || kind === LEGACY_CODEX_GOAL_EXTENSION_KIND) continue;
    const previous = previousByKind.has(kind)
      ? previousByKind.get(kind)
      : db.get<ExtensionStateSnapshot>(sql`
          SELECT data, provider_thread_id AS providerThreadId
          FROM events INDEXED BY events_thread_type_sequence_idx
          WHERE thread_id = ${args.threadId}
            AND type = 'thread/extensionState/updated'
            AND sequence < ${sequence}
            AND json_valid(data)
            AND json_extract(data, '$.kind') = ${kind}
          ORDER BY sequence DESC LIMIT 1
        `);
    if (
      previous?.data === row.data &&
      previous.providerThreadId === row.providerThreadId
    ) {
      repeats.push({ id, kind, sequence });
    }
    previousByKind.set(kind, row);
  }
  const lastInWindowByKind = new Map(
    rows.map((row) => [row.kind, row.sequence]),
  );
  const discarded = repeats.filter(
    ({ kind, sequence }) =>
      sequence !== lastInWindowByKind.get(kind) ||
      db.get(sql`
        SELECT 1 FROM events INDEXED BY events_thread_type_sequence_idx
        WHERE thread_id = ${args.threadId}
          AND type = 'thread/extensionState/updated'
          AND sequence > ${sequence}
          AND json_valid(data)
          AND json_extract(data, '$.kind') = ${kind}
        ORDER BY sequence LIMIT 1
      `) !== undefined,
  );
  const removed =
    discarded.length === 0
      ? 0
      : db.run(sql`
    DELETE FROM events WHERE id IN (${sql.join(
      discarded.map((row) => sql`${row.id}`),
      sql`, `,
    )})
  `).changes;
  return {
    removed,
    scanned: rows.length,
    complete: rows.length < args.limit,
    nextSequence: rows.at(-1)?.sequence ?? args.afterSequence,
  };
}
