import { sql } from "drizzle-orm";
import { COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS } from "../retained-event-output.js";
import { events } from "../schema.js";

export function isBeforeLatestThreadEvent(threadId: string) {
  return sql`events.sequence < (SELECT sequence FROM events WHERE thread_id = ${threadId} ORDER BY sequence DESC LIMIT 1)`;
}

export const isProviderModelFallbackMessage = sql`COALESCE((
  json_extract(${events.data}, '$.rawEvent.method') = 'sdk/message'
  AND json_extract(${events.data}, '$.rawEvent.params.message.subtype')
    IN ('model_fallback', 'model_refusal_fallback')
  AND json_type(${events.data}, '$.rawEvent.params.message.original_model') = 'text'
  AND length(json_extract(${events.data}, '$.rawEvent.params.message.original_model')) > 0
  AND json_type(${events.data}, '$.rawEvent.params.message.fallback_model') = 'text'
  AND length(json_extract(${events.data}, '$.rawEvent.params.message.fallback_model')) > 0
), 0)`;

export const isNonDiagnosticProviderUnhandled = sql`(
  ${isProviderModelFallbackMessage}
  OR CASE
    WHEN instr(${events.data}, '"imageGeneration"') = 0 THEN 0
    WHEN json_valid(${events.data}) THEN
      json_extract(${events.data}, '$.rawType') = 'item/completed'
      AND json_extract(${events.data}, '$.rawEvent.method') = 'item/completed'
      AND json_extract(${events.data}, '$.rawEvent.params.item.type') = 'imageGeneration'
      AND (
        json_type(${events.data}, '$.rawEvent.params.item.truncation.result') = 'object'
        OR json_type(${events.data}, '$.rawEvent.params.item.result') IS NULL
        OR json_type(${events.data}, '$.rawEvent.params.item.result') = 'null'
        OR (
          json_type(${events.data}, '$.rawEvent.params.item.result') = 'text'
          AND length(json_extract(${events.data}, '$.rawEvent.params.item.result'))
            <= ${COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS}
        )
      )
    ELSE 0
  END
)`;
