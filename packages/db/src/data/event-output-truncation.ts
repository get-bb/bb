import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { RETAINED_EVENT_OUTPUT_TARGETS } from "../retained-event-output.js";
import { events } from "../schema.js";

const INLINE_OUTPUT_JSON_PATHS = Array.from(
  new Set(
    RETAINED_EVENT_OUTPUT_TARGETS.map(
      (target) => `$.item.${target.outputPath}`,
    ),
  ),
);

const NOOP_JSON_PATH = "$.__bb_timeline_truncation_noop__";

function truncationMarkerSql(originalLength: SQL, max: number): SQL {
  return sql`char(10) || '…[' || printf('%,d', ${originalLength} - ${max}) || ' more characters truncated]'`;
}

function truncateFileChangeDiffsSql(max: number): SQL<string> {
  const diffLength = sql`length(change.diff)`;
  const marker = truncationMarkerSql(diffLength, max);
  return sql<string>`coalesce((
    SELECT json_replace(
      ${events.data},
      '$.item.changes',
      jsonb_group_array(
        CASE
          WHEN ${diffLength} > ${max} THEN jsonb_replace(
            change.value, '$.diff', substr(change.diff, 1, ${max}) || ${marker}
          )
          WHEN change.type = 'object' THEN change.value
          ELSE jsonb(${events.data} -> change.fullkey)
        END ORDER BY change.key
      )
    )
    FROM (
      SELECT entry.key, entry.fullkey, entry.type, entry.value,
        CASE WHEN entry.type = 'object' THEN
          CASE WHEN json_type(entry.value, '$.diff') = 'text'
            THEN json_extract(entry.value, '$.diff')
          END
        END AS diff
      FROM jsonb_each(${events.data}, '$.item.changes') AS entry
    ) AS change
    HAVING max(${diffLength}) > ${max}
  ), ${events.data})`;
}

export function truncatedEventDataColumn(
  maxInlineOutputChars: number,
): SQL<string> {
  const pairs: SQL[] = [];
  for (const path of INLINE_OUTPUT_JSON_PATHS) {
    const value = sql`json_extract(${events.data}, ${path})`;
    const overflows = sql`json_type(${events.data}, ${path}) = 'text' AND length(${value}) > ${maxInlineOutputChars}`;
    pairs.push(
      sql`CASE WHEN ${overflows} THEN ${path} ELSE ${NOOP_JSON_PATH} END`,
      sql`substr(${value}, 1, ${maxInlineOutputChars}) || ${truncationMarkerSql(sql`length(${value})`, maxInlineOutputChars)}`,
    );
  }

  return sql<string>`CASE
    WHEN octet_length(${events.data}) <= ${maxInlineOutputChars} THEN ${events.data}
    WHEN length(${events.data}) <= ${maxInlineOutputChars} THEN ${events.data}
    WHEN ${events.itemKind} = 'fileChange' AND json_type(${events.data}, '$.item.changes') = 'array'
      THEN ${truncateFileChangeDiffsSql(maxInlineOutputChars)}
    ELSE json_replace(${events.data}, ${sql.join(pairs, sql`, `)})
  END`;
}
