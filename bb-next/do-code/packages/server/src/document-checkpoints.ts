import type { SqliteDatabase } from "@do-code/runtime"
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import type { DocumentId, Storage } from "@earendil-works/pi-durable"

/** Bound how much history a plugin document must replay when an actor wakes. */
export const DOCUMENT_CHECKPOINT_INTERVAL = 64
/** A change this small never writes a base by its size alone. */
const SMALL_CHANGE_CHARS = 1024
/**
 * A change at least this share of the document's size writes a base instead. Replay then reads at
 * most `DOCUMENT_CHECKPOINT_INTERVAL` small changes plus about `REPLAY_SHARE` times the
 * document's size: a document whose changes rewrite most of it (an outbox that drops its oldest
 * by reassigning its list) would otherwise replay 63 copies of itself on every read.
 */
const REPLAY_SHARE = 4
const CHANGE_SHARE = DOCUMENT_CHECKPOINT_INTERVAL / REPLAY_SHARE
/**
 * Stored changes since a document's base past which it is checkpointed when its actor opens,
 * in characters of stored JSON, whatever their count.
 */
export const RECOVER_REPLAY_CHARS = 1024 * 1024

export const checkpointDocument = (
  value: unknown,
  ops: unknown,
  { deltasSinceBase }: { deltasSinceBase: number },
): boolean => {
  if (deltasSinceBase >= DOCUMENT_CHECKPOINT_INTERVAL - 1) return true
  // The value is only measured for a change that is not small, so most commits measure only
  // their own few operations.
  const change = JSON.stringify(ops).length
  if (change < SMALL_CHANGE_CHARS) return false
  return change * CHANGE_SHARE >= JSON.stringify(value).length
}

/**
 * Recover documents written before checkpoints were enabled, or before they were bounded by size.
 * Run before opening the harness, while no session can mutate them. The patched SQLite reader
 * pages old deltas, so a workspace can recover even when its history no longer fits in the
 * isolate's memory. Append bases through Storage's commit API, preserving values and
 * versions. Storage prunes superseded revisions of documents that keep only their current value
 * (a session's, a task's, and a conversation's `latest` ones). Conversation history that can be
 * read as of an earlier point is excluded: a base there would keep every revision anyway.
 */
export async function checkpointStoredDocuments(
  sql: SqliteDatabase,
  storage: Storage,
): Promise<void> {
  const candidates = await sql.all<{ id: DocumentId }>(
    `SELECT d.id FROM documents d
     JOIN (SELECT document_id, MAX(seq) AS seq FROM document_revisions
           WHERE kind = 'base' GROUP BY document_id) b ON b.document_id = d.id
     JOIN document_revisions r ON r.document_id = d.id AND r.seq > b.seq
     WHERE d.retired_at IS NULL
       AND (d.scope_kind IN ('session', 'task')
         OR (d.scope_kind = 'conversation' AND json_extract(d.record, '$.history') = 'latest'))
     GROUP BY d.id
     HAVING COUNT(*) >= ? OR SUM(length(r.content)) >= ?`,
    DOCUMENT_CHECKPOINT_INTERVAL,
    RECOVER_REPLAY_CHARS,
  )
  for (const { id } of candidates) {
    const stored = await storage.document(id, "current", BACKGROUND_CONTEXT)
    if (stored === undefined || stored.deltasSinceBase === 0) continue
    const result = await storage.commit(
      [
        [
          {
            type: "document.change",
            id,
            content: {
              kind: "base",
              version: stored.version,
              value: stored.value,
            },
          },
        ],
      ],
      () => {},
      BACKGROUND_CONTEXT,
    )
    if (result.kind === "refused") throw result.refused
    if (result.stored !== 1) throw new Error("Document checkpoint was not stored")
    console.log(
      `[documents] checkpointed ${JSON.stringify({ kind: stored.record.kind, revisions: stored.deltasSinceBase })}`,
    )
  }
}
