import { z } from "zod";
import {
  getLatestThreadSequence,
  listCommandOutputDeltaTexts,
  listOpenBackgroundTaskItemRowsForHost,
  listOpenBackgroundTaskItemRowsForThread,
  listOpenCommandItemRowsByItemIds,
  type DbNotifier,
  type DbTransaction,
  type OpenBackgroundTaskItemRow,
} from "@bb/db";
import {
  backgroundTaskItemStatus,
  convertLegacyStoredThreadEvent,
  isBackgroundScriptTaskType,
  isSettledBackgroundTaskStatus,
  threadEventBackgroundTaskItemSchema,
  threadEventItemSchema,
  threadScope,
  turnScope,
} from "@bb/domain";
import type { ThreadEventBackgroundTaskItem } from "@bb/domain";
import type { AppDeps } from "../../types.js";
import { appendThreadEventsInTransaction } from "./thread-events.js";

interface SettleDanglingBackgroundTasksArgs {
  hostId: string;
  reason:
    | "host-connection-lost"
    | "host-daemon-no-longer-runs-task"
    | "host-daemon-restarted"
    | "host-removed";
}

type SettleDanglingBackgroundTasksDeps = Pick<AppDeps, "db" | "hub" | "logger">;
type SettleDanglingBackgroundTasksTransactionDeps = {
  db: DbTransaction;
  hub: DbNotifier;
  logger: AppDeps["logger"];
};

const storedEventDataSchema = z.record(z.string(), z.unknown());

const storedBackgroundTaskEventDataSchema = z.object({
  item: threadEventBackgroundTaskItemSchema,
});

const storedItemEventDataSchema = z.object({ item: threadEventItemSchema });

function parseStoredBackgroundTaskItem(
  row: OpenBackgroundTaskItemRow,
): ThreadEventBackgroundTaskItem | null {
  try {
    const data = storedEventDataSchema.safeParse(JSON.parse(row.data));
    if (!data.success) {
      return null;
    }
    const stored = convertLegacyStoredThreadEvent({
      type: row.type,
      data: data.data,
    });
    const parsed = storedBackgroundTaskEventDataSchema.safeParse(stored.data);
    return parsed.success ? parsed.data.item : null;
  } catch {
    return null;
  }
}

export function listOpenThreadBackgroundTasks(
  db: AppDeps["db"],
  args: { threadId: string },
): ThreadEventBackgroundTaskItem[] {
  return listOpenBackgroundTaskItemRowsForThread(db, args).flatMap((row) => {
    const item = parseStoredBackgroundTaskItem(row);
    return item === null || isSettledBackgroundTaskStatus(item.taskStatus)
      ? []
      : [item];
  });
}

export function settleDanglingBackgroundTasks(
  deps: SettleDanglingBackgroundTasksDeps,
  args: SettleDanglingBackgroundTasksArgs,
): void {
  settleBackgroundTaskRows(deps, args, (db) =>
    listOpenBackgroundTaskItemRowsForHost(db, { hostId: args.hostId }),
  );
}

export function settleBackgroundTasksTheDaemonNoLongerRuns(
  deps: SettleDanglingBackgroundTasksDeps,
  args: {
    hostId: string;
    openItemIdsByThreadId: ReadonlyMap<string, ReadonlySet<string>>;
    unsettledThreadIds: ReadonlySet<string>;
  },
): void {
  settleBackgroundTaskRows(
    deps,
    { hostId: args.hostId, reason: "host-daemon-no-longer-runs-task" },
    (db) =>
      listOpenBackgroundTaskItemRowsForHost(db, {
        hostId: args.hostId,
      }).filter(
        (row) =>
          !args.unsettledThreadIds.has(row.threadId) &&
          !args.openItemIdsByThreadId.get(row.threadId)?.has(row.itemId),
      ),
  );
}

export function settleBackgroundTaskTheDaemonNoLongerRuns(
  deps: SettleDanglingBackgroundTasksDeps,
  args: { hostId: string; threadId: string; itemId: string },
): void {
  settleBackgroundTaskRows(
    deps,
    { hostId: args.hostId, reason: "host-daemon-no-longer-runs-task" },
    (db) =>
      listOpenBackgroundTaskItemRowsForThread(db, {
        threadId: args.threadId,
        itemId: args.itemId,
      }),
  );
}

function settleBackgroundTaskRows(
  deps: SettleDanglingBackgroundTasksDeps,
  args: SettleDanglingBackgroundTasksArgs,
  loadRows: (db: DbTransaction) => readonly OpenBackgroundTaskItemRow[],
): void {
  const settledThreadIds = new Set<string>();
  deps.db.transaction(
    (tx) => {
      for (const threadId of appendDanglingBackgroundTaskCompletions(
        { db: tx, logger: deps.logger },
        { ownerStopped: true, rows: loadRows(tx) },
      )) {
        settledThreadIds.add(threadId);
      }
    },
    { behavior: "immediate" },
  );

  if (settledThreadIds.size === 0) {
    return;
  }
  deps.logger.info(
    {
      hostId: args.hostId,
      reason: args.reason,
      threadIds: [...settledThreadIds],
    },
    "Settled background tasks left open on the host",
  );
  for (const threadId of settledThreadIds) {
    deps.hub.notifyThread(threadId, ["events-appended"], {
      timelineSequence: getLatestThreadSequence(deps.db, {
        threadId: threadId,
      }),
      eventTypes: ["item/backgroundTask/completed"],
    });
  }
}

export function settleDanglingBackgroundTasksForStoppedThreadInTransaction(
  deps: SettleDanglingBackgroundTasksTransactionDeps,
  args: {
    keepScripts: boolean;
    threadId: string;
  },
): void {
  const rows = listOpenBackgroundTaskItemRowsForThread(deps.db, {
    threadId: args.threadId,
  }).filter((row) => {
    if (!args.keepScripts) {
      return true;
    }
    const item = parseStoredBackgroundTaskItem(row);
    return item === null || !isBackgroundScriptTaskType(item.taskType);
  });
  const settledThreadIds = appendDanglingBackgroundTaskCompletions(deps, {
    ownerStopped: false,
    rows,
  });
  for (const threadId of settledThreadIds) {
    deps.hub.notifyThread(threadId, ["events-appended"], {
      timelineSequence: getLatestThreadSequence(deps.db, {
        threadId: threadId,
      }),
      eventTypes: ["item/backgroundTask/completed"],
    });
  }
}

function appendDanglingBackgroundTaskCompletions(
  deps: Pick<SettleDanglingBackgroundTasksTransactionDeps, "db" | "logger">,
  args: { ownerStopped: boolean; rows: readonly OpenBackgroundTaskItemRow[] },
): Set<string> {
  const settledThreadIds = new Set<string>();
  for (const row of args.rows) {
    const item = parseStoredBackgroundTaskItem(row);
    if (!item) {
      deps.logger.warn(
        { itemId: row.itemId, threadId: row.threadId },
        "Skipping dangling background task with unparsable item payload",
      );
      continue;
    }
    const providerThreadId = row.providerThreadId ?? "";
    const forcedStop = !isSettledBackgroundTaskStatus(item.taskStatus);
    const taskStatus = forcedStop ? "stopped" : item.taskStatus;
    if (forcedStop && item.parentToolCallId !== undefined) {
      interruptOpenParentCommand(deps.db, {
        commandItemId: item.parentToolCallId,
        environmentId: row.environmentId,
        providerThreadId,
        threadId: row.threadId,
      });
    }
    appendThreadEventsInTransaction(deps.db, [
      {
        threadId: row.threadId,
        environmentId: row.environmentId,
        providerThreadId,
        type: "item/backgroundTask/completed",
        scope: threadScope(),
        data: {
          providerThreadId,
          item: {
            ...item,
            ...(forcedStop && args.ownerStopped
              ? { ownerStopped: true as const }
              : {}),
            status: backgroundTaskItemStatus(taskStatus),
            taskStatus,
          },
        },
      },
    ]);
    settledThreadIds.add(row.threadId);
  }
  return settledThreadIds;
}

function interruptOpenParentCommand(
  db: DbTransaction,
  args: {
    commandItemId: string;
    environmentId: string | null;
    providerThreadId: string;
    threadId: string;
  },
): void {
  for (const row of listOpenCommandItemRowsByItemIds(db, {
    itemIds: [args.commandItemId],
    threadId: args.threadId,
  })) {
    const stored = storedItemEventDataSchema.safeParse(
      convertLegacyStoredThreadEvent({
        type: "item/started",
        data: storedEventDataSchema.parse(JSON.parse(row.data)),
      }).data,
    );
    if (!stored.success || stored.data.item.type !== "commandExecution") {
      continue;
    }
    appendThreadEventsInTransaction(db, [
      {
        threadId: args.threadId,
        environmentId: args.environmentId,
        providerThreadId: args.providerThreadId,
        type: "item/completed",
        scope: turnScope(row.turnId),
        data: {
          providerThreadId: args.providerThreadId,
          item: {
            ...stored.data.item,
            status: "interrupted",
            aggregatedOutput: listCommandOutputDeltaTexts(db, {
              itemId: row.itemId,
              threadId: args.threadId,
              turnId: row.turnId,
            }).join(""),
          },
        },
      },
    ]);
  }
}
