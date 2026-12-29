import {
  deleteStoredTimelineRows,
  findTimelineWindowBudgetFloorSequence,
  finishThreadTimelineWrite,
  getDatabaseDataVersion,
  getExperiments,
  getLatestThreadSequence,
  getStoredThreadTimeline,
  getThread,
  getThreadTimelineGeneration,
  listStoredTimelineRowKeys,
  listStoredTimelineWindowEventRows,
  MAX_INLINE_OUTPUT_CHARS,
  resetThreadTimeline,
  startThreadTimelineWrite,
  writeStoredTimelineRows,
  type StoredTimelineRow,
  type StoredTimelineRowKey,
} from "@bb/db";
import type { Thread, ThreadStatus } from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import { THREAD_TIMELINE_EXCLUDED_EVENT_TYPES } from "@bb/thread-view";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import {
  nextEventLoopTurn,
  waitForUnspentEventLoopTurn,
} from "../system/event-loop-turn.js";
import { isServerMoveFrozen } from "../server-move/freeze-state.js";
import { runEventLoopWorkSync } from "../system/event-loop-work.js";
import type { ItemSweep } from "../system/item-sweep.js";
import { FollowedOutputs } from "./followed-outputs.js";
import { FollowedTimeline } from "./followed-timeline.js";
import { findStoredTimelineDifference } from "./stored-timeline-check.js";
import {
  describeStoredTimelineProjection,
  type StoredTimelineProjection,
} from "./stored-timeline-projection.js";
import { storedTimelineCleanupSweep } from "./stored-timeline-cleanup.js";
import {
  followedTimelineRowSource,
  savedTimelineRowSource,
  type TimelineRowSource,
} from "./timeline-row-source.js";
import type { TimelineRowView } from "./timeline-row-view.js";
import {
  listMissingTimelineRowKeys,
  planTimelineRowWrites,
} from "./timeline-row-writes.js";

export type StoredTimelineDeps = Pick<
  AppDeps,
  "config" | "db" | "hub" | "logger" | "providerRegistry"
>;

export interface StoredTimelines {
  cleanupSweep(now: number): ItemSweep;
  catchUp(threadId: string): Promise<void> | null;
  answer<T>(
    thread: Thread,
    answerFrom: (source: TimelineRowSource) => T | null,
  ): T | null;
  read(thread: Thread): TimelineRowSource | null;
  whenIdle(): Promise<void>;
}

const FILL_SLICE_SEQUENCES = 400;
const FILL_AT_ONCE_SEQUENCES = 2_000;
const REFILL_AT_ONCE_SEQUENCES = 5_000;
const MAX_FILL_ATTEMPTS = 4;
const SAVE_SLICE_ROWS = 200;
const MAX_FOLLOWED_CHARS = 64 * 1024 * 1024;
const RELEASE_UNUSED_AFTER_MS = 10 * 60_000;

interface SavedRows {
  key: string;
  maxSequence: number;
  rows: readonly TimelineRow[];
}

interface FollowedThread {
  attempts: number;
  generation: number;
  nextSequence: number;
  outputs: FollowedOutputs;
  projection: StoredTimelineProjection;
  saved: SavedRows | null;
  timeline: FollowedTimeline;
  threadId: string;
  usable: boolean;
  usedAt: number;
  views: WeakMap<TimelineRow, TimelineRowView>;
}

function isSettledStatus(status: ThreadStatus): boolean {
  return status === "idle" || status === "error";
}

function savedKeyOf(
  projection: StoredTimelineProjection,
  status: ThreadStatus,
): string {
  return JSON.stringify([projection.key, status]);
}

export function createStoredTimelines(
  deps: StoredTimelineDeps,
): StoredTimelines {
  const { db } = deps;
  const followedByThreadId = new Map<string, FollowedThread>();
  const rejectedThreadIds = new Set<string>();
  const waitingThreadIds = new Set<string>();
  const longThreadIds = new Set<string>();
  const timelinesBeingWritten = new Set<string>();
  let running: Promise<void> | null = null;
  let dataVersion: number | null = null;

  const isEnabled = () => getExperiments(db).storedTimeline;
  const maySave = () => isEnabled() && !isServerMoveFrozen(db);

  function forgetAfterOutsideWrite(): void {
    const current = getDatabaseDataVersion(db);
    if (dataVersion !== null && dataVersion !== current) {
      followedByThreadId.clear();
    }
    dataVersion = current;
  }

  function endSequenceOf(threadId: string): number {
    return getLatestThreadSequence(db, { threadId }) + 1;
  }

  function startTimeline(followed: FollowedThread): void {
    followed.timeline = new FollowedTimeline(followed.projection.options);
    followed.nextSequence = followed.projection.sequenceStart;
    followed.attempts += 1;
    followed.usable = followed.attempts <= MAX_FILL_ATTEMPTS;
  }

  function follow(
    threadId: string,
    projection: StoredTimelineProjection,
  ): FollowedThread {
    const generation = getThreadTimelineGeneration(threadId);
    const existing = followedByThreadId.get(threadId);
    followedByThreadId.delete(threadId);
    if (
      existing !== undefined &&
      existing.generation === generation &&
      existing.projection.key === projection.key
    ) {
      existing.usedAt = Date.now();
      followedByThreadId.set(threadId, existing);
      return existing;
    }
    const followed: FollowedThread = {
      attempts: 1,
      generation,
      nextSequence: projection.sequenceStart,
      outputs: new FollowedOutputs(db, threadId),
      projection,
      saved: null,
      timeline: new FollowedTimeline(projection.options),
      threadId,
      usable: true,
      usedAt: Date.now(),
      views: new WeakMap(),
    };
    followedByThreadId.set(threadId, followed);
    return followed;
  }

  function isCurrent(followed: FollowedThread): boolean {
    return (
      followed.usable &&
      followedByThreadId.get(followed.threadId) === followed &&
      getThreadTimelineGeneration(followed.threadId) === followed.generation
    );
  }

  function readSlice(followed: FollowedThread, endSequence: number): void {
    const { nextSequence, projection, threadId } = followed;
    const refillsAtOnce =
      followed.attempts > 1 &&
      endSequence - projection.sequenceStart <= REFILL_AT_ONCE_SEQUENCES;
    const beforeSequence = refillsAtOnce
      ? endSequence
      : Math.min(endSequence, nextSequence + FILL_SLICE_SEQUENCES);
    const rows = listStoredTimelineWindowEventRows(db, {
      beforeSequence,
      excludeDiagnosticEvents: !projection.options.includeDiagnosticOperations,
      excludedTypes: THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
      maxInlineOutputChars: MAX_INLINE_OUTPUT_CHARS,
      sequenceStart: nextSequence,
      threadId,
    });
    if (rows.length > 0 && !followed.timeline.append(rows)) {
      startTimeline(followed);
      return;
    }
    followed.nextSequence = beforeSequence;
  }

  function giveUp(followed: FollowedThread, error: unknown): void {
    followed.usable = false;
    followed.timeline = new FollowedTimeline(followed.projection.options);
    followed.saved = null;
    deps.logger.warn(
      {
        threadId: followed.threadId,
        error: error instanceof Error ? error.message : String(error),
      },
      "Could not keep a thread timeline ready",
    );
  }

  function dropLeastRecentlyRead(keep: FollowedThread): void {
    let total = 0;
    for (const { timeline } of followedByThreadId.values()) {
      total += timeline.size;
    }
    for (const followed of followedByThreadId.values()) {
      if (total <= MAX_FOLLOWED_CHARS) return;
      if (followed === keep) continue;
      followedByThreadId.delete(followed.threadId);
      total -= followed.timeline.size;
    }
  }

  function releaseUnused(now: number): void {
    for (const { threadId, usedAt } of followedByThreadId.values()) {
      if (now - usedAt >= RELEASE_UNUSED_AFTER_MS) {
        followedByThreadId.delete(threadId);
      }
    }
  }

  async function fill(followed: FollowedThread): Promise<boolean> {
    const { threadId } = followed;
    while (followed.nextSequence < endSequenceOf(threadId)) {
      if (!isCurrent(followed)) return false;
      runEventLoopWorkSync(`timeline-fill ${threadId}`, () =>
        readSlice(followed, endSequenceOf(threadId)),
      );
      await nextEventLoopTurn();
      await waitForUnspentEventLoopTurn();
      if (!db.$client.open) return false;
    }
    dropLeastRecentlyRead(followed);
    return true;
  }

  function followedFarBehind(threadId: string): FollowedThread | null {
    if (!db.$client.open) return null;
    try {
      if (!isEnabled() || rejectedThreadIds.has(threadId)) return null;
      const thread = getThread(db, threadId);
      if (thread === null || thread.deletedAt !== null) return null;
      const kept = readKept(thread);
      return "followed" in kept &&
        kept.followed.usable &&
        kept.endSequence - kept.followed.nextSequence > FILL_AT_ONCE_SEQUENCES
        ? kept.followed
        : null;
    } catch (error) {
      deps.logger.warn(
        {
          threadId,
          error: error instanceof Error ? error.message : String(error),
        },
        "Could not catch up a kept thread timeline",
      );
      return null;
    }
  }

  async function fillFarBehind(first: FollowedThread): Promise<void> {
    let followed: FollowedThread | null = first;
    for (
      let attempt = 0;
      followed !== null && attempt < MAX_FILL_ATTEMPTS;
      attempt += 1
    ) {
      try {
        await fill(followed);
      } catch (error) {
        giveUp(followed, error);
      }
      followed = followedFarBehind(first.threadId);
    }
  }

  function readFollowed(
    followed: FollowedThread,
    thread: Thread,
    endSequence: number,
  ): TimelineRowSource | null {
    try {
      while (followed.usable && followed.nextSequence < endSequence) {
        if (endSequence - followed.nextSequence > FILL_AT_ONCE_SEQUENCES) {
          longThreadIds.add(thread.id);
          prepareLater(thread.id);
          return null;
        }
        readSlice(followed, endSequence);
      }
      if (!followed.usable) return null;
      followed.timeline.setThreadStatus(thread.status);
      const source = followedTimelineRowSource({
        maxSequence: endSequence - 1,
        outputs: (sequences) => followed.outputs.read(sequences),
        sequenceStart: followed.projection.sequenceStart,
        timeline: followed.timeline,
        views: followed.views,
      });
      dropLeastRecentlyRead(followed);
      if (isSettledStatus(thread.status) && !isSaved(followed, thread)) {
        prepareLater(thread.id);
      }
      return source;
    } catch (error) {
      giveUp(followed, error);
      return null;
    }
  }

  function isSaved(followed: FollowedThread, thread: Thread): boolean {
    return (
      followed.saved?.key === savedKeyOf(followed.projection, thread.status) &&
      followed.saved.maxSequence === followed.nextSequence - 1
    );
  }

  function readSaved(
    thread: Thread,
    projection: StoredTimelineProjection,
    endSequence: number,
  ): TimelineRowSource | null {
    const stored = getStoredThreadTimeline(db, thread.id);
    if (
      stored === null ||
      stored.maxSequence === null ||
      stored.liveStatusJson === null ||
      stored.projectionKey !== savedKeyOf(projection, thread.status)
    ) {
      return null;
    }
    const hasNewerEvents =
      stored.maxSequence + 1 < endSequence &&
      findTimelineWindowBudgetFloorSequence(db, {
        beforeSequence: endSequence,
        eventBudget: 0,
        excludeDiagnosticEvents:
          !projection.options.includeDiagnosticOperations,
        excludedTypes: THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
        sequenceStart: stored.maxSequence + 1,
        threadId: thread.id,
      }) !== undefined;
    return hasNewerEvents
      ? null
      : savedTimelineRowSource(db, {
          liveStatusJson: stored.liveStatusJson,
          maxSequence: endSequence - 1,
          sequenceStart: projection.sequenceStart,
          threadId: thread.id,
        });
  }

  async function save(
    followed: FollowedThread,
    thread: Thread,
  ): Promise<boolean> {
    const { threadId } = followed;
    followed.timeline.setThreadStatus(thread.status);
    const rows = followed.timeline.rows();
    const liveStatusJson = JSON.stringify(followed.timeline.liveStatus());
    const key = savedKeyOf(followed.projection, thread.status);
    const maxSequence = followed.nextSequence - 1;
    const stored = getStoredThreadTimeline(db, threadId);
    const saved =
      followed.saved !== null &&
      stored?.projectionKey === followed.saved.key &&
      stored.maxSequence === followed.saved.maxSequence
        ? followed.saved.rows
        : null;
    followed.saved = null;
    const { changed, removed } = planTimelineRowWrites(
      rows,
      saved ?? [],
      followed.timeline.retentionByCallId,
    );
    const isStale = () => !isCurrent(followed) || !maySave();
    timelinesBeingWritten.add(threadId);
    try {
      startThreadTimelineWrite(db, { projectionKey: key, threadId });
      const stale =
        saved === null
          ? listMissingTimelineRowKeys(
              rows,
              listStoredTimelineRowKeys(db, threadId),
            )
          : removed;
      for (;;) {
        await waitForUnspentEventLoopTurn();
        if (isStale()) return false;
        const batch = takeBatch(changed, stale);
        if (batch === null) break;
        runEventLoopWorkSync(`timeline-save ${threadId}`, () =>
          db.transaction((tx) => {
            writeStoredTimelineRows(tx, { rows: batch.rows, threadId });
            deleteStoredTimelineRows(tx, { keys: batch.keys, threadId });
          }),
        );
        await nextEventLoopTurn();
      }
      finishThreadTimelineWrite(db, { liveStatusJson, maxSequence, threadId });
      followed.saved = { key, maxSequence, rows };
      return true;
    } finally {
      timelinesBeingWritten.delete(threadId);
    }
  }

  function takeBatch(
    changed: Generator<StoredTimelineRow>,
    removed: StoredTimelineRowKey[],
  ): { keys: StoredTimelineRowKey[]; rows: StoredTimelineRow[] } | null {
    const rows: StoredTimelineRow[] = [];
    while (rows.length < SAVE_SLICE_ROWS) {
      const next = changed.next();
      if (next.done === true) break;
      rows.push(next.value);
    }
    const keys = removed.splice(0, SAVE_SLICE_ROWS);
    return rows.length === 0 && keys.length === 0 ? null : { keys, rows };
  }

  function check(thread: Thread): void {
    const source = readSaved(
      thread,
      describeStoredTimelineProjection(deps, thread),
      endSequenceOf(thread.id),
    );
    if (source === null) return;
    const difference = findStoredTimelineDifference(deps, thread, source);
    if (difference !== null) reject(thread.id, source, { difference });
  }

  function reject(
    threadId: string,
    { maxSequence }: TimelineRowSource,
    reason: { difference: string } | { error: string },
  ): void {
    rejectedThreadIds.add(threadId);
    followedByThreadId.delete(threadId);
    if (maySave()) resetThreadTimeline(db, threadId);
    deps.logger.warn(
      { ...reason, maxSequence, threadId },
      "A kept thread timeline is wrong, so bb rebuilds it from now on",
    );
  }

  function readPreparableThread(threadId: string): Thread | null {
    if (!db.$client.open || rejectedThreadIds.has(threadId) || !maySave()) {
      return null;
    }
    const thread = getThread(db, threadId);
    return thread === null || thread.deletedAt !== null ? null : thread;
  }

  async function prepare(threadId: string): Promise<void> {
    const isLongAndRead = longThreadIds.delete(threadId);
    const thread = readPreparableThread(threadId);
    if (
      thread === null ||
      (!isLongAndRead && !isSettledStatus(thread.status))
    ) {
      return;
    }
    forgetAfterOutsideWrite();
    const followed = follow(
      threadId,
      describeStoredTimelineProjection(deps, thread),
    );
    try {
      if (!(await fill(followed))) return;
      const settled = readPreparableThread(threadId);
      if (
        settled === null ||
        !isCurrent(followed) ||
        !isSettledStatus(settled.status) ||
        isSaved(followed, settled)
      ) {
        return;
      }
      if (!(await save(followed, settled))) return;
    } catch (error) {
      if (!db.$client.open) return;
      giveUp(followed, error);
      return;
    }
    await nextEventLoopTurn();
    const saved = readPreparableThread(threadId);
    if (saved !== null && isSettledStatus(saved.status)) check(saved);
  }

  async function drain(): Promise<void> {
    await nextEventLoopTurn();
    for (const threadId of waitingThreadIds) {
      if (!db.$client.open || !maySave()) {
        waitingThreadIds.clear();
        break;
      }
      waitingThreadIds.delete(threadId);
      try {
        await prepare(threadId);
      } catch (error) {
        if (!db.$client.open) break;
        deps.logger.warn(
          {
            threadId,
            error: error instanceof Error ? error.message : String(error),
          },
          "Could not check a kept thread timeline",
        );
      }
    }
    running = null;
  }

  function prepareLater(threadId: string): void {
    waitingThreadIds.add(threadId);
    running ??= drain();
  }

  deps.hub.onChangedMessage((message) => {
    if (message.entity !== "thread") return;
    if (message.changes.includes("thread-deleted")) {
      followedByThreadId.delete(message.id);
      return;
    }
    if (message.changes.includes("status-changed")) prepareLater(message.id);
  });

  function readKept(
    thread: Thread,
  ):
    | { saved: TimelineRowSource }
    | { endSequence: number; followed: FollowedThread } {
    forgetAfterOutsideWrite();
    const projection = describeStoredTimelineProjection(deps, thread);
    const endSequence = endSequenceOf(thread.id);
    const followed = followedByThreadId.get(thread.id);
    if (
      followed === undefined ||
      followed.projection.key !== projection.key ||
      followed.generation !== getThreadTimelineGeneration(thread.id)
    ) {
      const saved = readSaved(thread, projection, endSequence);
      if (saved !== null) return { saved };
    }
    return { endSequence, followed: follow(thread.id, projection) };
  }

  function read(thread: Thread): TimelineRowSource | null {
    if (!isEnabled()) {
      followedByThreadId.clear();
      return null;
    }
    if (rejectedThreadIds.has(thread.id)) return null;
    const kept = readKept(thread);
    return "saved" in kept
      ? kept.saved
      : readFollowed(kept.followed, thread, kept.endSequence);
  }

  return {
    answer(thread, answerFrom) {
      const source = read(thread);
      if (source === null) return null;
      try {
        return answerFrom(source);
      } catch (error) {
        if (error instanceof ApiError) throw error;
        reject(thread.id, source, {
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    },
    catchUp(threadId) {
      const followed = followedFarBehind(threadId);
      return followed === null ? null : fillFarBehind(followed);
    },
    cleanupSweep(now) {
      releaseUnused(now);
      return storedTimelineCleanupSweep(deps, timelinesBeingWritten);
    },
    read,
    async whenIdle() {
      while (running !== null) await running;
    },
  };
}
