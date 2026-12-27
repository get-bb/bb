import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  lt,
  placeholder,
  sql,
} from "drizzle-orm";
import {
  prepareCachedQuery,
  type DbConnection,
  type DbQueryConnection,
} from "../connection.js";
import { threadTimelineRows, threadTimelines } from "../schema.js";

export type StoredThreadTimeline = Omit<
  typeof threadTimelines.$inferSelect,
  "threadId"
>;

export type StoredTimelineRow = Omit<
  typeof threadTimelineRows.$inferSelect,
  "threadId"
>;

export type StoredTimelineRowKey = Pick<
  StoredTimelineRow,
  "parentPath" | "position"
>;

export interface StoredTimelineMessageKey extends StoredTimelineRowKey {
  messageSeq: number;
}

export const TIMELINE_ROOT_PATH = "";

const generationsByThreadId = new Map<string, number>();

export function getThreadTimelineGeneration(threadId: string): number {
  return generationsByThreadId.get(threadId) ?? 0;
}

export function resetThreadTimeline(
  db: DbQueryConnection,
  threadId: string,
): void {
  db.update(threadTimelines)
    .set({ maxSequence: null, liveStatusJson: null })
    .where(eq(threadTimelines.threadId, threadId))
    .run();
  generationsByThreadId.set(
    threadId,
    getThreadTimelineGeneration(threadId) + 1,
  );
}

export function resetAllThreadTimelines(db: DbQueryConnection): number {
  return db
    .update(threadTimelines)
    .set({ maxSequence: null, liveStatusJson: null })
    .where(isNotNull(threadTimelines.maxSequence))
    .run().changes;
}

const prepareUnfinishedTimelines = (db: DbQueryConnection) =>
  db
    .select({ threadId: threadTimelines.threadId })
    .from(threadTimelines)
    .where(isNull(threadTimelines.maxSequence))
    .orderBy(asc(threadTimelines.threadId))
    .prepare();

export function listUnfinishedThreadTimelineIds(db: DbConnection): string[] {
  return prepareCachedQuery(db, prepareUnfinishedTimelines)
    .all()
    .map(({ threadId }) => threadId);
}

export function deleteUnfinishedThreadTimelineBatch(
  db: DbQueryConnection,
  args: { maxRows: number; threadId: string },
): boolean {
  const removed = db.run(sql`
    DELETE FROM ${threadTimelineRows} WHERE rowid IN (
      SELECT row.rowid FROM ${threadTimelineRows} AS row
      WHERE row.thread_id = ${args.threadId} AND EXISTS (
        SELECT 1 FROM ${threadTimelines} AS timeline
        WHERE timeline.thread_id = ${args.threadId}
          AND timeline.max_sequence IS NULL
      )
      LIMIT ${args.maxRows}
    )
  `).changes;
  if (removed === args.maxRows) return false;
  db.delete(threadTimelines)
    .where(
      and(
        eq(threadTimelines.threadId, args.threadId),
        isNull(threadTimelines.maxSequence),
      ),
    )
    .run();
  return true;
}

const rowFields = {
  parentPath: threadTimelineRows.parentPath,
  position: threadTimelineRows.position,
  sourceSeqStart: threadTimelineRows.sourceSeqStart,
  sourceSeqEnd: threadTimelineRows.sourceSeqEnd,
  startsSegment: threadTimelineRows.startsSegment,
  childCount: threadTimelineRows.childCount,
  showsChildren: threadTimelineRows.showsChildren,
  messageSeq: threadTimelineRows.messageSeq,
  delegationItemId: threadTimelineRows.delegationItemId,
  outputSequence: threadTimelineRows.outputSequence,
  outputRetentionJson: threadTimelineRows.outputRetentionJson,
  data: threadTimelineRows.data,
};

const ofThread = eq(threadTimelineRows.threadId, placeholder("threadId"));
const atRoot = sql`${threadTimelineRows.parentPath} = ''`;

const prepareTimeline = (db: DbQueryConnection) =>
  db
    .select({
      projectionKey: threadTimelines.projectionKey,
      maxSequence: threadTimelines.maxSequence,
      liveStatusJson: threadTimelines.liveStatusJson,
    })
    .from(threadTimelines)
    .where(eq(threadTimelines.threadId, placeholder("threadId")))
    .prepare();

export function getStoredThreadTimeline(
  db: DbConnection,
  threadId: string,
): StoredThreadTimeline | null {
  return prepareCachedQuery(db, prepareTimeline).get({ threadId }) ?? null;
}

const prepareSegmentStart = (db: DbQueryConnection) =>
  db
    .select({ sourceSeqStart: threadTimelineRows.sourceSeqStart })
    .from(threadTimelineRows)
    .where(
      and(
        ofThread,
        atRoot,
        lt(threadTimelineRows.sourceSeqStart, placeholder("beforeSequence")),
        eq(threadTimelineRows.startsSegment, true),
      ),
    )
    .orderBy(desc(threadTimelineRows.sourceSeqStart))
    .limit(1)
    .offset(placeholder("segmentsToSkip"))
    .prepare();

export function findStoredTimelineSegmentStart(
  db: DbConnection,
  args: { beforeSequence: number; segmentLimit: number; threadId: string },
): number | null {
  return (
    prepareCachedQuery(db, prepareSegmentStart).get({
      beforeSequence: args.beforeSequence,
      segmentsToSkip: args.segmentLimit - 1,
      threadId: args.threadId,
    })?.sourceSeqStart ?? null
  );
}

const prepareLastRootRows = (db: DbQueryConnection) =>
  db
    .select(rowFields)
    .from(threadTimelineRows)
    .where(
      and(
        ofThread,
        atRoot,
        gte(threadTimelineRows.sourceSeqStart, placeholder("sequenceStart")),
        lt(threadTimelineRows.sourceSeqStart, placeholder("beforeSequence")),
      ),
    )
    .orderBy(
      desc(threadTimelineRows.sourceSeqStart),
      desc(threadTimelineRows.position),
    )
    .limit(placeholder("limit"))
    .prepare();

export function listLastStoredTimelineRootRows(
  db: DbConnection,
  args: {
    beforeSequence: number;
    limit: number;
    sequenceStart: number;
    threadId: string;
  },
): StoredTimelineRow[] {
  return prepareCachedQuery(db, prepareLastRootRows)
    .all({ ...args })
    .reverse();
}

const prepareEarlierRootRowsReaching = (db: DbQueryConnection) =>
  db
    .select(rowFields)
    .from(threadTimelineRows)
    .where(
      and(
        ofThread,
        atRoot,
        lt(threadTimelineRows.sourceSeqStart, placeholder("sequence")),
        gte(threadTimelineRows.sourceSeqEnd, placeholder("sequence")),
      ),
    )
    .orderBy(
      asc(threadTimelineRows.sourceSeqStart),
      asc(threadTimelineRows.position),
    )
    .prepare();

export function listStoredTimelineRootRowsReaching(
  db: DbConnection,
  args: { sequence: number; threadId: string },
): StoredTimelineRow[] {
  return prepareCachedQuery(db, prepareEarlierRootRowsReaching).all({
    ...args,
  });
}

const prepareChildRows = (db: DbQueryConnection) =>
  db
    .select(rowFields)
    .from(threadTimelineRows)
    .where(
      and(
        ofThread,
        eq(threadTimelineRows.parentPath, placeholder("parentPath")),
        gte(threadTimelineRows.position, placeholder("start")),
        lt(threadTimelineRows.position, placeholder("end")),
      ),
    )
    .orderBy(asc(threadTimelineRows.position))
    .prepare();

export function listStoredTimelineChildRows(
  db: DbConnection,
  args: { end: number; parentPath: string; start: number; threadId: string },
): StoredTimelineRow[] {
  return prepareCachedQuery(db, prepareChildRows).all({ ...args });
}

const prepareDelegationRows = (db: DbQueryConnection) =>
  db
    .select(rowFields)
    .from(threadTimelineRows)
    .where(
      and(
        ofThread,
        isNotNull(threadTimelineRows.delegationItemId),
        eq(threadTimelineRows.delegationItemId, placeholder("itemId")),
      ),
    )
    .prepare();

export function listStoredTimelineDelegationRows(
  db: DbConnection,
  args: { itemId: string; threadId: string },
): StoredTimelineRow[] {
  return prepareCachedQuery(db, prepareDelegationRows).all({ ...args });
}

const prepareRootMessageRows = (db: DbQueryConnection) =>
  db
    .select(rowFields)
    .from(threadTimelineRows)
    .where(and(ofThread, isNotNull(threadTimelineRows.messageSeq), atRoot))
    .orderBy(asc(threadTimelineRows.position))
    .prepare();

export function listStoredTimelineRootMessageRows(
  db: DbConnection,
  threadId: string,
): StoredTimelineRow[] {
  return prepareCachedQuery(db, prepareRootMessageRows).all({ threadId });
}

const prepareMessageKeys = (db: DbQueryConnection) =>
  db
    .select({
      messageSeq: sql<number>`${threadTimelineRows.messageSeq}`,
      parentPath: threadTimelineRows.parentPath,
      position: threadTimelineRows.position,
    })
    .from(threadTimelineRows)
    .where(and(ofThread, isNotNull(threadTimelineRows.messageSeq)))
    .prepare();

export function listStoredTimelineMessageKeys(
  db: DbConnection,
  threadId: string,
): StoredTimelineMessageKey[] {
  return prepareCachedQuery(db, prepareMessageKeys).all({ threadId });
}

const prepareRowKeys = (db: DbQueryConnection) =>
  db
    .select({
      parentPath: threadTimelineRows.parentPath,
      position: threadTimelineRows.position,
    })
    .from(threadTimelineRows)
    .where(ofThread)
    .prepare();

export function listStoredTimelineRowKeys(
  db: DbConnection,
  threadId: string,
): StoredTimelineRowKey[] {
  return prepareCachedQuery(db, prepareRowKeys).all({ threadId });
}

export function startThreadTimelineWrite(
  db: DbQueryConnection,
  args: { projectionKey: string; threadId: string },
): void {
  const unfinished = {
    projectionKey: args.projectionKey,
    maxSequence: null,
    liveStatusJson: null,
  };
  db.insert(threadTimelines)
    .values({ threadId: args.threadId, ...unfinished })
    .onConflictDoUpdate({ target: threadTimelines.threadId, set: unfinished })
    .run();
}

export function finishThreadTimelineWrite(
  db: DbQueryConnection,
  args: { liveStatusJson: string; maxSequence: number; threadId: string },
): void {
  db.update(threadTimelines)
    .set({
      liveStatusJson: args.liveStatusJson,
      maxSequence: args.maxSequence,
    })
    .where(eq(threadTimelines.threadId, args.threadId))
    .run();
}

const prepareRowUpsert = (db: DbQueryConnection) =>
  db
    .insert(threadTimelineRows)
    .values({
      threadId: placeholder("threadId"),
      parentPath: placeholder("parentPath"),
      position: placeholder("position"),
      sourceSeqStart: placeholder("sourceSeqStart"),
      sourceSeqEnd: placeholder("sourceSeqEnd"),
      startsSegment: placeholder("startsSegment"),
      childCount: placeholder("childCount"),
      showsChildren: placeholder("showsChildren"),
      messageSeq: placeholder("messageSeq"),
      delegationItemId: placeholder("delegationItemId"),
      outputSequence: placeholder("outputSequence"),
      outputRetentionJson: placeholder("outputRetentionJson"),
      data: placeholder("data"),
    })
    .onConflictDoUpdate({
      target: [
        threadTimelineRows.threadId,
        threadTimelineRows.parentPath,
        threadTimelineRows.position,
      ],
      set: {
        sourceSeqStart: sql`excluded.source_seq_start`,
        sourceSeqEnd: sql`excluded.source_seq_end`,
        startsSegment: sql`excluded.starts_segment`,
        childCount: sql`excluded.child_count`,
        showsChildren: sql`excluded.shows_children`,
        messageSeq: sql`excluded.message_seq`,
        delegationItemId: sql`excluded.delegation_item_id`,
        outputSequence: sql`excluded.output_sequence`,
        outputRetentionJson: sql`excluded.output_retention_json`,
        data: sql`excluded.data`,
      },
      setWhere: sql`${threadTimelineRows.data} IS NOT excluded.data
        OR ${threadTimelineRows.childCount} IS NOT excluded.child_count
        OR ${threadTimelineRows.messageSeq} IS NOT excluded.message_seq
        OR ${threadTimelineRows.outputSequence} IS NOT excluded.output_sequence
        OR ${threadTimelineRows.outputRetentionJson} IS NOT excluded.output_retention_json`,
    })
    .prepare();

export function writeStoredTimelineRows(
  db: DbQueryConnection,
  args: { rows: readonly StoredTimelineRow[]; threadId: string },
): number {
  let written = 0;
  const upsert = prepareCachedQuery(db, prepareRowUpsert);
  for (const row of args.rows) {
    written += upsert.run({ threadId: args.threadId, ...row }).changes;
  }
  return written;
}

const prepareRowDelete = (db: DbQueryConnection) =>
  db
    .delete(threadTimelineRows)
    .where(
      and(
        ofThread,
        eq(threadTimelineRows.parentPath, placeholder("parentPath")),
        eq(threadTimelineRows.position, placeholder("position")),
      ),
    )
    .prepare();

export function deleteStoredTimelineRows(
  db: DbQueryConnection,
  args: { keys: readonly StoredTimelineRowKey[]; threadId: string },
): void {
  const remove = prepareCachedQuery(db, prepareRowDelete);
  for (const { parentPath, position } of args.keys) {
    remove.run({ parentPath, position, threadId: args.threadId });
  }
}
