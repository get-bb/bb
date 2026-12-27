import {
  deleteUnfinishedThreadTimelineBatch,
  getExperiments,
  listUnfinishedThreadTimelineIds,
  resetAllThreadTimelines,
} from "@bb/db";
import type { AppDeps } from "../../types.js";
import {
  nextEventLoopTurn,
  waitForUnspentEventLoopTurn,
} from "../system/event-loop-turn.js";
import { defineItemSweep, type ItemSweep } from "../system/item-sweep.js";

const CLEANUP_BATCH_ROWS = 500;

export function storedTimelineCleanupSweep(
  { db }: Pick<AppDeps, "db">,
  timelinesBeingWritten: ReadonlySet<string>,
): ItemSweep {
  return defineItemSweep({
    name: "stored-timeline-cleanup",
    concurrency: 1,
    list: () => {
      if (!getExperiments(db).storedTimeline) resetAllThreadTimelines(db);
      return listUnfinishedThreadTimelineIds(db);
    },
    key: (threadId) => threadId,
    process: async (threadId) => {
      while (!timelinesBeingWritten.has(threadId)) {
        const finished = deleteUnfinishedThreadTimelineBatch(db, {
          maxRows: CLEANUP_BATCH_ROWS,
          threadId,
        });
        if (finished) return;
        await nextEventLoopTurn();
        await waitForUnspentEventLoopTurn();
      }
    },
  });
}
