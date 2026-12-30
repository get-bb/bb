import type { DbConnection } from "../../src/connection.js";
import { bumpThreadEventRewriteGeneration } from "../../src/data/event-rewrite-generation.js";
import { openTables } from "../../../plugin/src/internal/tables.js";
import { HistoryStore } from "../../../../plugins/prompt-history/store.js";
import { entries } from "../../../../plugins/prompt-history/table.js";
import {
  getThreadConversationOutlineRecord,
  upsertThreadConversationOutlineRecord,
} from "../../src/data/thread-conversation-outlines.js";
import {
  getThreadPluginMetadata,
  insertThreadPluginMetadata,
  listPluginThreadMetadata,
  listThreadPluginMetadataRows,
  patchThreadPluginMetadata,
} from "../../src/data/thread-plugin-metadata.js";
import {
  markThreadPruningPolicyWork,
  markThreadPruningWork,
} from "../../src/data/thread-pruning-work.js";
import {
  advanceThreadPruning,
  deleteThreadScopedPruningCursors,
  findUnprunableThreadEventSequence,
  getNextThreadPruningPolicy,
  pickThreadPruningThread,
} from "../../src/data/thread-pruning.js";
import {
  cancelThreadPurge,
  deleteThreadPurgeBatch,
  getThreadPurge,
  isThreadPurgeRequested,
  markThreadPurgeStarted,
  nextThreadPurge,
  requestThreadPurge,
} from "../../src/data/thread-purges.js";
import {
  createThreadSection,
  deleteThreadSection,
  getThreadSectionById,
  listThreadSections,
  renameThreadSection,
} from "../../src/data/thread-sections.js";
import {
  getStoredThreadTabs,
  replaceStoredThreadTabs,
} from "../../src/data/thread-tabs.js";
import {
  deleteStoredTimelineRows,
  deleteUnfinishedThreadTimelineBatch,
  findStoredTimelineSegmentStart,
  finishThreadTimelineWrite,
  getStoredThreadTimeline,
  listLastStoredTimelineRootRows,
  listStoredTimelineChildRows,
  listStoredTimelineDelegationRows,
  listStoredTimelineMessageKeys,
  listStoredTimelineRootMessageRows,
  listStoredTimelineRootRowsReaching,
  listStoredTimelineRowKeys,
  listUnfinishedThreadTimelineIds,
  resetAllThreadTimelines,
  resetThreadTimeline,
  startThreadTimelineWrite,
  TIMELINE_ROOT_PATH,
  writeStoredTimelineRows,
  type StoredTimelineRow,
} from "../../src/data/thread-timelines.js";
import {
  archiveThread,
  countNonDeletedAssignedChildThreads,
  countThreads,
  createThread,
  deleteThread,
  getThread,
  getThreadExecutionOverride,
  getThreadStartupContext,
  hasActiveThreadAttention,
  getSidebarAttentionSummary,
  listSidebarAttentionThreadIds,
  listPinnedSidebarThreads,
  listSidebarThreadPage,
  listActiveHostThreads,
  listActiveVisiblePinnedThreadRoots,
  listActiveVisiblePinnedThreadRootsWithPendingInteractionState,
  listArchivedThreadsPendingTeardown,
  listExistingThreadIds,
  listLifecycleThreadDependents,
  listLiveThreadsInEnvironment,
  listNonDeletedChildThreads,
  listNonDeletedHiddenSourceThreads,
  listRunningThreads,
  listRuntimeHostThreadIds,
  listThreadAncestors,
  listThreadDeletionTree,
  listThreadDescendants,
  listThreadEnvironmentAssignmentsOnHost,
  listThreadMentionRowsByIds,
  listThreadsWithPendingInteractionState,
  listThreadsWithPendingInteractionStateForProjects,
  listUnarchivedAssignedChildThreads,
  markThreadDeleted,
  markThreadStorageDeleted,
  pinThread,
  reorderPinnedThread,
  searchThreadsWithPendingInteractionState,
  setThreadExecutionOverride,
  setThreadStartupContext,
  unarchiveThread,
  unpinThread,
  updateThread,
  upsertThreadSearchSegmentBatch,
  upsertThreadSearchSegments,
  type ReorderPinnedThreadArgs,
  clearThreadForkHistoryCopyMark,
  getThreadFailureKind,
  getThreadStatus,
  hasLiveChildThread,
  hasProjectThreads,
  isThreadCopyingForkHistory,
  listActiveThreadIdsOnHost,
  listDeletedThreadsAwaitingPurge,
  listDeletedThreadsAwaitingPurgeOnHost,
  listLiveThreadStatusesOnHost,
  listNonDeletedThreadIdsForProviderInStatuses,
  listNonDeletedThreadStatusesOnHost,
  listProjectDeletionThreads,
  listStartingThreadIds,
  listThreadIdsCopyingForkHistory,
  markThreadProvisioningStartupContextDispatched,
  setProvisioningThreadStartupContext,
} from "../../src/data/threads.js";
import { listDeletedProjectIds } from "../../src/data/projects.js";
import { listProvisioningEnvironmentIds } from "../../src/data/environments.js";
import {
  deleteLegacyDeferredThreadMessage,
  dropLegacyDeferredThreadMessagesTable,
  legacyDeferredThreadMessagesTableExists,
  listLegacyDeferredThreadMessages,
} from "../../src/data/legacy-deferred-thread-messages.js";
import type { HistoryFixture, HistoryTurn } from "../../src/history-fixture.js";
import { noopNotifier } from "../../src/notifier.js";
import { registerCostGroup, type QueryCostCase } from "./case.js";
import {
  GITHUB_PLUGIN_ID,
  INSTALLED_PLUGIN_IDS,
  seedThreads,
  storedTimelineRowsOf,
  TIMELINE_ROOT_ROWS_PER_TURN,
  type ThreadsSeed,
} from "./threads-cases-seed.js";
import {
  hasPendingCoalescedTurnRequest,
  hasThreadStartTurnRequest,
  listThreadIdsAwaitingTurnRequestAnswers,
  listThreadIdsWithOverdueUnreadSteers,
  listThreadIdsWithOwedStopForHost,
  listThreadIdsWithTurnRequestsForHost,
  readThreadRunState,
  writeThreadLifecycleStateInTransaction,
} from "../../src/data/thread-run-state.js";

import { getOwnerUserId } from "../../src/data/users.js";
const THREADS = "packages/db/src/data/threads.ts";
const SECTIONS = "packages/db/src/data/thread-sections.ts";
const RUN_STATE = "packages/db/src/data/thread-run-state.ts";
const TABS = "packages/db/src/data/thread-tabs.ts";
const PLUGIN_METADATA = "packages/db/src/data/thread-plugin-metadata.ts";
const OUTLINES = "packages/db/src/data/thread-conversation-outlines.ts";
const TIMELINES = "packages/db/src/data/thread-timelines.ts";
const PRUNING = "packages/db/src/data/thread-pruning.ts";
const PRUNING_WORK = "packages/db/src/data/thread-pruning-work.ts";
const PURGES = "packages/db/src/data/thread-purges.ts";
const PROMPT_HISTORY = "plugins/prompt-history/store.ts";
const PROJECTS = "packages/db/src/data/projects.ts";
const ENVIRONMENTS = "packages/db/src/data/environments.ts";
const LEGACY_DEFERRED =
  "packages/db/src/data/legacy-deferred-thread-messages.ts";
const PROMPT_HISTORY_ENTRY_LIMIT = 50;
const PROMPT_HISTORY_PAGE_MAX_LIMIT = 1_000;
const PURGE_EVENT_ROWS = 64;
const PURGE_EVENT_BYTES = 512 * 1024;
const PURGE_ROWS = 128;
const FORK_HISTORY_COPY_BATCH_ROWS = 10;
const TIMELINE_WINDOW_TURNS = 90;
const THREAD_SEARCH_LIMIT_PER_GROUP_MAX = 50;

function turnAt(fixture: HistoryFixture, index: number): HistoryTurn {
  const turn = fixture.turns.at(index);
  if (turn === undefined) throw new Error(`Expected history turn ${index}`);
  return turn;
}

function first<T>(values: readonly T[], label: string): T {
  const value = values[0];
  if (value === undefined) throw new Error(`Expected ${label}`);
  return value;
}

function outlineItemsJson(turns: number): string {
  return JSON.stringify(
    Array.from({ length: turns * 2 }, (_, item) => ({
      id: `outline-next-${item}`,
      role: item % 2 === 0 ? "user" : "assistant",
      preview: `Turn ${item}: check the failing build, fix the cause, and rerun the targeted tests.`,
      attachmentSummary: null,
    })),
  );
}

function purgeThreadRows(db: DbConnection, threadId: string): void {
  while (
    deleteThreadPurgeBatch(db, {
      maxEventBytes: PURGE_EVENT_BYTES,
      maxEventRows: PURGE_EVENT_ROWS,
      maxRows: PURGE_ROWS,
      threadId,
    }) > 0
  );
}

let reorderArgs: Omit<ReorderPinnedThreadArgs, "db" | "notifier"> | null = null;
let nextOutlineItemsJson = "";
let nextTimelineRows: readonly StoredTimelineRow[] = [];
const TIMELINE_PAGE_SEGMENTS = 20;
const TIMELINE_WRITE_ROWS = 100;

function requireReorderArgs(): Omit<
  ReorderPinnedThreadArgs,
  "db" | "notifier"
> {
  if (reorderArgs === null) throw new Error("Expected reorder arguments");
  return reorderArgs;
}

const THREAD_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${THREADS}#upsertThreadSearchSegmentBatch`,
    run: (db, fixture, seed) =>
      upsertThreadSearchSegmentBatch(db, {
        updatedAt: Date.now(),
        segments: fixture.turns
          .slice(-FORK_HISTORY_COPY_BATCH_ROWS / 2)
          .flatMap((turn, index) => [
            {
              threadId: seed.managerRootId,
              sourceKind: "user_message" as const,
              sourceKey: `event:${turn.requestSequence}`,
              sourceSeq: turn.requestSequence,
              text: `Turn ${index}: check the failing build, fix the cause, and rerun the targeted tests.`,
            },
            {
              threadId: seed.managerRootId,
              sourceKind: "assistant_message" as const,
              sourceKey: `event:${turn.completedSequence - 1}`,
              sourceSeq: turn.completedSequence - 1,
              text: `Turn ${index}: the build passes now. I changed the failing query and reran the targeted tests.`,
            },
          ]),
      }),
  },
  {
    name: `${THREADS}#createThread`,
    run: (db, fixture, seed) =>
      createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: fixture.projectId,
        environmentId: fixture.environmentId,
        providerId: "provider-a",
        title: "Fix flaky timeline scroll test",
        titleFallback: "Fix the flaky timeline scroll test in apps/app",
        sectionId: seed.biggestSectionId,
        pinned: true,
        status: "pending",
        parentThreadId: seed.managerRootId,
        lifecycleOwnerThreadId: seed.managerRootId,
        pluginMetadata: {
          pluginId: GITHUB_PLUGIN_ID,
          metadata: { prNumber: 9001, state: "open" },
        },
        startupContext: "Continue from the parent's plan.",
      }),
  },
  {
    name: `${THREADS}#getThread`,
    run: (db, fixture) => getThread(db, fixture.threadId),
  },
  {
    name: `${THREADS}#listThreadMentionRowsByIds`,
    run: (db, _fixture, seed) =>
      listThreadMentionRowsByIds(db, seed.mentionThreadIds),
  },
  {
    name: `${THREADS}#listActiveVisiblePinnedThreadRoots`,
    run: (db) => listActiveVisiblePinnedThreadRoots(db),
  },
  {
    name: `${THREADS}#countThreads`,
    growsWith: {
      history:
        "Counts every thread grouped by host, and the seed grows the thread count",
    },
    run: (db) =>
      countThreads(db, {
        groupBy: "host",
        includeArchived: true,
        includeHidden: true,
      }),
  },
  {
    name: `${THREADS}#listRunningThreads`,
    run: (db) => listRunningThreads(db),
  },
  {
    name: `${THREADS}#listArchivedThreadsPendingTeardown`,
    run: (db, _fixture, seed) =>
      listArchivedThreadsPendingTeardown(db, seed.archivedIdsWithOpenTerminals),
  },
  {
    name: `${THREADS}#listSidebarAttentionThreadIds`,
    growsWith: {
      history:
        "Lists IDs for native desktop attention badges across all projects",
    },
    run: (db) => listSidebarAttentionThreadIds(db),
  },
  {
    name: `${THREADS}#getSidebarAttentionSummary`,
    growsWith: {
      history:
        "Counts visible threads with pending interactions across all projects",
    },
    run: (db) => getSidebarAttentionSummary(db),
  },
  {
    name: `${THREADS}#listPinnedSidebarThreads`,
    growsWith: {
      history: "Fetches all visible pinned roots and their descendants",
    },
    run: (db) => listPinnedSidebarThreads(db),
  },
  {
    name: `${THREADS}#listSidebarThreadPage`,
    growsWith: {
      history:
        "Selects the next 50 roots in activity order, then reads only those trees",
    },
    run: (db) => listSidebarThreadPage(db, { cursor: null, limit: 50 }),
  },
  {
    name: `${THREADS}#hasActiveThreadAttention`,
    run: (db) => hasActiveThreadAttention(db),
  },
  {
    name: `${THREADS}#listLiveThreadsInEnvironment`,
    growsWith: {
      history:
        "Lists every live thread in the busiest environment, and the seed grows its thread count",
    },
    run: (db, _fixture, seed) =>
      listLiveThreadsInEnvironment(db, {
        environmentId: seed.busiestEnvironmentId,
      }),
  },
  {
    name: `${THREADS}#listThreadEnvironmentAssignmentsOnHost`,
    run: (db, _fixture, seed) =>
      listThreadEnvironmentAssignmentsOnHost(db, {
        hostId: seed.busiestHostId,
        threadIds: seed.hostAssignmentThreadIds,
      }),
  },
  {
    name: `${THREADS}#listExistingThreadIds`,
    run: (db, _fixture, seed) =>
      listExistingThreadIds(db, seed.existingLookupIds),
  },
  {
    name: `${THREADS}#listRuntimeHostThreadIds`,
    growsWith: {
      history:
        "Returns every live or running thread on the host, and the seed grows live threads with the thread count",
    },
    run: (db, _fixture, seed) =>
      listRuntimeHostThreadIds(db, { hostId: seed.busiestHostId }),
  },
  {
    name: `${THREADS}#listActiveHostThreads`,
    run: (db, _fixture, seed) =>
      listActiveHostThreads(db, { hostId: seed.busiestHostId }),
  },
  {
    name: `${THREADS}#pinThread`,
    run: (db, _fixture, seed) =>
      pinThread(db, noopNotifier, { threadId: seed.unpinnedLiveThreadId }),
  },
  {
    name: `${THREADS}#unpinThread`,
    run: (db, _fixture, seed) =>
      unpinThread(db, noopNotifier, {
        threadId: first(seed.pinnedThreadIds, "a pinned thread"),
      }),
  },
  {
    name: `${THREADS}#reorderPinnedThread`,
    prepare: (db) => {
      const roots = listActiveVisiblePinnedThreadRoots(db);
      const moved = roots.at(-1);
      const head = roots[0];
      if (moved === undefined || head === undefined || moved === head) {
        throw new Error("Expected at least two pinned roots");
      }
      reorderArgs = {
        threadId: moved.id,
        previousThreadId: null,
        nextThreadId: head.id,
      };
    },
    run: (db) =>
      reorderPinnedThread({
        db,
        notifier: noopNotifier,
        ...requireReorderArgs(),
      }),
  },
  {
    name: `${THREADS}#updateThread`,
    run: (db, fixture, seed) =>
      updateThread(db, noopNotifier, fixture.threadId, {
        title: "Make the query cost check catch history growth",
        sectionId: seed.biggestSectionId,
        lastReadAt: Date.now(),
      }),
  },
  {
    name: `${THREADS}#getThreadExecutionOverride`,
    run: (db, fixture) => getThreadExecutionOverride(db, fixture.threadId),
  },
  {
    name: `${THREADS}#setThreadExecutionOverride`,
    run: (db, fixture) =>
      setThreadExecutionOverride(db, {
        threadId: fixture.threadId,
        modelOverride: "gpt-5",
        reasoningLevelOverride: "high",
      }),
  },
  {
    name: `${THREADS}#setThreadStartupContext`,
    run: (db, fixture) =>
      setThreadStartupContext(db, {
        threadId: fixture.threadId,
        startupContext: "Resume from the last completed turn.",
      }),
  },
  {
    name: `${THREADS}#getThreadStartupContext`,
    run: (db, fixture) => getThreadStartupContext(db, fixture.threadId),
  },
  {
    name: `${THREADS}#deleteThread`,
    prepare: (db, _fixture, seed) =>
      purgeThreadRows(db, seed.deletedPurgeThreadId),
    run: (db, _fixture, seed) =>
      deleteThread(db, noopNotifier, seed.deletedPurgeThreadId),
  },
  {
    name: `${THREADS}#listThreadAncestors`,
    run: (db, _fixture, seed) => listThreadAncestors(db, seed.chainLeafIds),
  },
  {
    name: `${THREADS}#listThreadDescendants`,
    growsWith: {
      history:
        "Returns the orchestrator's whole subtree, and the seed grows its child threads",
    },
    run: (db, _fixture, seed) =>
      listThreadDescendants(db, seed.descendantRootIds, {
        includeArchived: false,
        includeHidden: false,
      }),
  },
  {
    name: `${THREADS}#listLifecycleThreadDependents`,
    run: (db, _fixture, seed) =>
      listLifecycleThreadDependents(db, seed.managerRootId),
  },
  {
    name: `${THREADS}#listThreadDeletionTree`,
    growsWith: {
      history:
        "Returns the orchestrator's whole thread tree, and the seed grows its child threads",
    },
    run: (db, _fixture, seed) =>
      listThreadDeletionTree(db, seed.orchestratorId),
  },
  {
    name: `${THREADS}#markThreadDeleted`,
    growsWith: {
      history:
        "Marks the orchestrator's whole thread tree deleted, and the seed grows its child threads",
    },
    run: (db, _fixture, seed) =>
      markThreadDeleted(db, noopNotifier, { threadId: seed.orchestratorId }),
  },
  {
    name: `${THREADS}#markThreadStorageDeleted`,
    run: (db, _fixture, seed) =>
      markThreadStorageDeleted(db, { threadId: seed.deletedPurgeThreadId }),
  },
  {
    name: `${THREADS}#archiveThread`,
    run: (db, _fixture, seed) =>
      archiveThread(db, noopNotifier, seed.managerRootId),
  },
  {
    name: `${THREADS}#unarchiveThread`,
    run: (db, _fixture, seed) =>
      unarchiveThread(db, noopNotifier, seed.archivedRootId),
  },
];

const THREAD_LISTING_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${THREADS}#upsertThreadSearchSegments`,
    run: (db, fixture) =>
      upsertThreadSearchSegments(db, {
        updatedAt: Date.now(),
        segments: [
          {
            threadId: fixture.threadId,
            sourceKind: "user_message",
            sourceKey: `event:${fixture.latestSequence + 1}`,
            sourceSeq: fixture.latestSequence + 1,
            text: "Then rerun the targeted tests and update the docs.",
          },
        ],
      }),
  },
  {
    name: `${THREADS}#searchThreadsWithPendingInteractionState`,
    growsWith: {
      history:
        "Collects every matching segment's FTS key once, and the seed grows the matches; the thread walk stops at the page and 101 counted matches",
    },
    run: (db) =>
      searchThreadsWithPendingInteractionState(db, {
        query: "tests",
        limitPerGroup: THREAD_SEARCH_LIMIT_PER_GROUP_MAX,
      }),
  },
  {
    name: `${THREADS}#searchThreadsWithPendingInteractionState`,
    variant: "missing prefix alongside common words",
    run: (db) =>
      searchThreadsWithPendingInteractionState(db, {
        query: "the tests missingprefix",
        limitPerGroup: THREAD_SEARCH_LIMIT_PER_GROUP_MAX,
      }),
  },
  {
    name: `${THREADS}#listThreadsWithPendingInteractionStateForProjects`,
    growsWith: {
      history:
        "Lists every live visible thread in ten projects, and the seed grows the thread count",
    },
    run: (db, _fixture, seed) =>
      listThreadsWithPendingInteractionStateForProjects(db, {
        projectIds: seed.projectIds,
        archived: false,
      }),
  },
  {
    name: `${THREADS}#listThreadsWithPendingInteractionState`,
    growsWith: {
      history:
        "Lists every live visible thread on the busiest host, and the seed grows the thread count",
    },
    run: (db, _fixture, seed) =>
      listThreadsWithPendingInteractionState(db, {
        hostId: seed.busiestHostId,
        archived: false,
        includeHidden: false,
      }),
  },
  {
    name: `${THREADS}#listActiveVisiblePinnedThreadRootsWithPendingInteractionState`,
    run: (db) =>
      listActiveVisiblePinnedThreadRootsWithPendingInteractionState(db),
  },
  {
    name: `${THREADS}#countNonDeletedAssignedChildThreads`,
    run: (db, _fixture, seed) =>
      countNonDeletedAssignedChildThreads(db, {
        parentThreadId: seed.orchestratorId,
      }),
  },
  {
    name: `${THREADS}#listUnarchivedAssignedChildThreads`,
    run: (db, _fixture, seed) =>
      listUnarchivedAssignedChildThreads(db, {
        parentThreadId: seed.orchestratorId,
      }),
  },
  {
    name: `${THREADS}#listNonDeletedChildThreads`,
    growsWith: {
      history:
        "Returns every child of the orchestrator, and the seed grows its children",
    },
    run: (db, _fixture, seed) =>
      listNonDeletedChildThreads(db, { parentThreadId: seed.orchestratorId }),
  },
  {
    name: `${THREADS}#listNonDeletedHiddenSourceThreads`,
    run: (db, _fixture, seed) =>
      listNonDeletedHiddenSourceThreads(db, {
        sourceThreadId: seed.managerRootId,
      }),
  },
];

const RUN_STATE_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${RUN_STATE}#readThreadRunState`,
    run: (db, _fixture, seed) => readThreadRunState(db, seed.idleThreadId),
  },
  {
    name: `${RUN_STATE}#writeThreadLifecycleStateInTransaction`,
    run: (db, _fixture, seed) =>
      db.transaction((tx) => {
        const thread = getThread(tx, seed.idleThreadId);
        if (thread === null) throw new Error("Seeded idle thread is missing");
        return writeThreadLifecycleStateInTransaction(tx, {
          failureKind: null,
          next: {
            heldCompletion: null,
            requests: [],
            status: "starting",
            stop: {
              ackedAt: null,
              reason: "manual-stop",
              requestedAt: 1,
              sentAt: null,
            },
          },
          previous: { heldCompletion: null, requests: [], stop: null },
          thread,
        });
      }),
  },
  {
    name: `${RUN_STATE}#hasThreadStartTurnRequest`,
    run: (db, _fixture, seed) =>
      hasThreadStartTurnRequest(db, seed.idleThreadId),
  },
  {
    name: `${RUN_STATE}#hasPendingCoalescedTurnRequest`,
    prepare: (db, _fixture, seed) =>
      db.transaction((tx) => {
        const thread = getThread(tx, seed.idleThreadId);
        if (thread === null) throw new Error("Seeded idle thread is missing");
        const previous = readThreadRunState(tx, seed.idleThreadId);
        const baseMessage = {
          content: [{ type: "text" as const, text: "Notice", mentions: [] }],
          senderUserId: null,
          model: "model-1",
          reasoningLevel: "medium",
          permissionMode: "full" as const,
          serviceTier: "default",
          payload: { kind: "inline" as const },
          systemNotice: { kind: "child-outcome-batch" as const, subject: null },
          deliveryMode: "steer-if-supported" as const,
        };
        writeThreadLifecycleStateInTransaction(tx, {
          failureKind: null,
          previous,
          thread,
          next: {
            ...previous,
            status: thread.status,
            requests: [
              ...previous.requests,
              {
                hostId: seed.busiestHostId,
                kind: "steer",
                messages: [baseMessage],
                phase: "sent",
                requestId: "coalesce-cost-1",
                sentAt: 1,
                syncTitle: false,
              },
              {
                hostId: seed.busiestHostId,
                kind: "steer",
                messages: [
                  {
                    ...baseMessage,
                    coalesce: { key: "other-notice", state: "[]" },
                  },
                ],
                phase: "unread",
                requestId: "coalesce-cost-2",
                sentAt: 2,
                syncTitle: false,
              },
              {
                hostId: seed.busiestHostId,
                kind: "steer",
                messages: [baseMessage],
                phase: "unread",
                requestId: "coalesce-cost-3",
                sentAt: 3,
                syncTitle: false,
              },
              {
                hostId: seed.busiestHostId,
                kind: "steer",
                messages: [
                  {
                    ...baseMessage,
                    coalesce: { key: "other-notice", state: "[]" },
                  },
                ],
                phase: "sent",
                requestId: "coalesce-cost-4",
                sentAt: 4,
                syncTitle: false,
              },
              {
                hostId: seed.busiestHostId,
                kind: "steer",
                messages: [
                  {
                    ...baseMessage,
                    coalesce: { key: "child-outcomes", state: "[]" },
                  },
                ],
                phase: "unread",
                requestId: "coalesce-cost-5",
                sentAt: 5,
                syncTitle: false,
              },
            ],
          },
        });
      }),
    run: (db, _fixture, seed) =>
      hasPendingCoalescedTurnRequest(db, {
        coalesceKey: "child-outcomes",
        threadId: seed.idleThreadId,
      }),
  },
  {
    name: `${RUN_STATE}#listThreadIdsAwaitingTurnRequestAnswers`,
    run: (db) => listThreadIdsAwaitingTurnRequestAnswers(db),
  },
  {
    name: `${RUN_STATE}#listThreadIdsWithOverdueUnreadSteers`,
    run: (db) =>
      listThreadIdsWithOverdueUnreadSteers(db, { before: Date.now() }),
  },
  {
    name: `${RUN_STATE}#listThreadIdsWithOwedStopForHost`,
    run: (db, _fixture, seed) =>
      listThreadIdsWithOwedStopForHost(db, { hostId: seed.busiestHostId }),
  },
  {
    name: `${RUN_STATE}#listThreadIdsWithTurnRequestsForHost`,
    run: (db, _fixture, seed) =>
      listThreadIdsWithTurnRequestsForHost(db, { hostId: seed.busiestHostId }),
  },
];

const SECTION_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${SECTIONS}#getThreadSectionById`,
    run: (db, _fixture, seed) =>
      getThreadSectionById(db, seed.biggestSectionId),
  },
  {
    name: `${SECTIONS}#listThreadSections`,
    run: (db) => listThreadSections(db),
  },
  {
    name: `${SECTIONS}#createThreadSection`,
    run: (db) =>
      createThreadSection(db, noopNotifier, { name: "Release blockers" }),
  },
  {
    name: `${SECTIONS}#renameThreadSection`,
    run: (db, _fixture, seed) =>
      renameThreadSection(db, noopNotifier, {
        id: seed.biggestSectionId,
        name: "Ship before Friday",
      }),
  },
  {
    name: `${SECTIONS}#deleteThreadSection`,
    growsWith: {
      history:
        "Clears the section from every thread in it, and the seed grows the section's threads",
    },
    run: (db, _fixture, seed) =>
      deleteThreadSection(db, noopNotifier, { id: seed.biggestSectionId }),
  },
];

const TAB_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${TABS}#getStoredThreadTabs`,
    run: (db, _fixture, seed) => getStoredThreadTabs(db, seed.tabsThreadId),
  },
  {
    name: `${TABS}#replaceStoredThreadTabs`,
    run: (db, _fixture, seed) =>
      replaceStoredThreadTabs(db, {
        expectedRevision: seed.tabsRevision,
        threadId: seed.tabsThreadId,
        tabsJson: JSON.stringify({
          activeTabId: "tab-review",
          tabs: [
            { id: "tab-timeline", kind: "timeline" },
            {
              id: "tab-review",
              kind: "diff",
              path: "packages/db/src/data/threads.ts",
            },
          ],
        }),
      }),
  },
];

const PLUGIN_METADATA_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${PLUGIN_METADATA}#getThreadPluginMetadata`,
    run: (db, _fixture, seed) =>
      getThreadPluginMetadata(
        db,
        seed.pluginMetadataThreadId,
        GITHUB_PLUGIN_ID,
      ),
  },
  {
    name: `${PLUGIN_METADATA}#listThreadPluginMetadataRows`,
    run: (db, _fixture, seed) =>
      listThreadPluginMetadataRows(
        db,
        seed.pluginMetadataThreadId,
        INSTALLED_PLUGIN_IDS,
      ),
  },
  {
    name: `${PLUGIN_METADATA}#listPluginThreadMetadata`,
    run: (db, _fixture, seed) =>
      listPluginThreadMetadata(
        db,
        GITHUB_PLUGIN_ID,
        seed.pluginMetadataThreadIds,
      ),
  },
  {
    name: `${PLUGIN_METADATA}#insertThreadPluginMetadata`,
    run: (db, _fixture, seed) =>
      insertThreadPluginMetadata(db, {
        threadId: seed.pluginMetadataThreadId,
        pluginId: "browser-automation",
        metadata: { sessionId: "browser-1", url: "http://localhost:5173" },
      }),
  },
  {
    name: `${PLUGIN_METADATA}#patchThreadPluginMetadata`,
    run: (db, _fixture, seed) =>
      patchThreadPluginMetadata(db, {
        threadId: seed.pluginMetadataThreadId,
        pluginId: GITHUB_PLUGIN_ID,
        set: { state: "merged", mergedAt: Date.now() },
        remove: ["checks"],
      }),
  },
];

const OUTLINE_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${OUTLINES}#getThreadConversationOutlineRecord`,
    growsWith: {
      history:
        "Reads the thread's stored outline JSON, one item per turn, so the row grows with the thread",
    },
    run: (db, fixture) =>
      getThreadConversationOutlineRecord(db, fixture.threadId),
  },
  {
    name: `${OUTLINES}#upsertThreadConversationOutlineRecord`,
    growsWith: {
      history:
        "Writes the thread's stored outline JSON, one item per turn, so the row grows with the thread",
    },
    prepare: (_db, fixture) => {
      nextOutlineItemsJson = outlineItemsJson(fixture.turns.length + 1);
    },
    run: (db, fixture) =>
      upsertThreadConversationOutlineRecord(db, {
        threadId: fixture.threadId,
        projectionKey: `v3:${fixture.latestSequence + 1}`,
        itemsJson: nextOutlineItemsJson,
      }),
  },
  {
    name: "packages/db/src/data/event-rewrite-generation.ts#bumpThreadEventRewriteGeneration",
    prepare: (db, fixture) =>
      upsertThreadConversationOutlineRecord(db, {
        threadId: fixture.threadId,
        projectionKey: `v3:${fixture.latestSequence}`,
        itemsJson: outlineItemsJson(fixture.turns.length),
      }),
    run: (db, fixture) =>
      bumpThreadEventRewriteGeneration(db, fixture.threadId),
  },
];

const TIMELINE_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${TIMELINES}#resetThreadTimeline`,
    run: (db, fixture) => resetThreadTimeline(db, fixture.threadId),
  },
  {
    name: `${TIMELINES}#resetAllThreadTimelines`,
    run: (db) => resetAllThreadTimelines(db),
  },
  {
    name: `${TIMELINES}#listUnfinishedThreadTimelineIds`,
    run: (db) => listUnfinishedThreadTimelineIds(db),
  },
  {
    name: `${TIMELINES}#deleteUnfinishedThreadTimelineBatch`,
    prepare: (db, fixture) => resetThreadTimeline(db, fixture.threadId),
    run: (db, fixture) =>
      deleteUnfinishedThreadTimelineBatch(db, {
        maxRows: TIMELINE_WRITE_ROWS,
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${TIMELINES}#getStoredThreadTimeline`,
    run: (db, fixture) => getStoredThreadTimeline(db, fixture.threadId),
  },
  {
    name: `${TIMELINES}#findStoredTimelineSegmentStart`,
    run: (db, fixture) =>
      findStoredTimelineSegmentStart(db, {
        beforeSequence: fixture.latestSequence + 1,
        segmentLimit: TIMELINE_PAGE_SEGMENTS,
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${TIMELINES}#listLastStoredTimelineRootRows`,
    run: (db, fixture) =>
      listLastStoredTimelineRootRows(db, {
        beforeSequence: fixture.latestSequence + 1,
        limit: 750,
        sequenceStart: turnAt(fixture, -TIMELINE_PAGE_SEGMENTS).requestSequence,
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${TIMELINES}#listStoredTimelineRootRowsReaching`,
    growsWith: {
      history: "Reads the index entry of each row above the page",
    },
    run: (db, fixture) =>
      listStoredTimelineRootRowsReaching(db, {
        sequence: turnAt(fixture, -TIMELINE_PAGE_SEGMENTS).requestSequence,
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${TIMELINES}#listStoredTimelineChildRows`,
    run: (db, fixture) =>
      listStoredTimelineChildRows(db, {
        end: 200,
        parentPath: `${(fixture.turns.length - 1) * TIMELINE_ROOT_ROWS_PER_TURN + 1}`,
        start: 0,
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${TIMELINES}#listStoredTimelineDelegationRows`,
    run: (db, fixture) =>
      listStoredTimelineDelegationRows(db, {
        itemId: first(turnAt(fixture, -1).commandItemIds, "command item"),
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${TIMELINES}#listStoredTimelineRootMessageRows`,
    growsWith: {
      history: "Reads each message of the thread",
    },
    run: (db, fixture) =>
      listStoredTimelineRootMessageRows(db, fixture.threadId),
  },
  {
    name: `${TIMELINES}#listStoredTimelineMessageKeys`,
    growsWith: {
      history: "Reads one index entry for each message of the thread",
    },
    run: (db, fixture) => listStoredTimelineMessageKeys(db, fixture.threadId),
  },
  {
    name: `${TIMELINES}#listStoredTimelineRowKeys`,
    growsWith: {
      history: "Reads one index entry for each saved row of the thread",
      turnSize: "Reads one index entry for each saved row of the thread",
    },
    run: (db, fixture) => listStoredTimelineRowKeys(db, fixture.threadId),
  },
  {
    name: `${TIMELINES}#startThreadTimelineWrite`,
    run: (db, fixture) =>
      startThreadTimelineWrite(db, {
        projectionKey: "v2",
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${TIMELINES}#finishThreadTimelineWrite`,
    run: (db, fixture) =>
      finishThreadTimelineWrite(db, {
        liveStatusJson: "{}",
        maxSequence: fixture.latestSequence + 1,
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${TIMELINES}#writeStoredTimelineRows`,
    prepare: (_db, fixture) => {
      nextTimelineRows =
        storedTimelineRowsOf(fixture).slice(-TIMELINE_WRITE_ROWS);
    },
    run: (db, fixture) =>
      writeStoredTimelineRows(db, {
        rows: nextTimelineRows,
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${TIMELINES}#deleteStoredTimelineRows`,
    run: (db, fixture) =>
      deleteStoredTimelineRows(db, {
        keys: Array.from({ length: TIMELINE_WRITE_ROWS }, (_, position) => ({
          parentPath: TIMELINE_ROOT_PATH,
          position,
        })),
        threadId: fixture.threadId,
      }),
  },
];

const PRUNING_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${PRUNING}#getNextThreadPruningPolicy`,
    run: (db) => getNextThreadPruningPolicy(db, new Set()),
  },
  {
    name: `${PRUNING}#pickThreadPruningThread`,
    run: (db) =>
      pickThreadPruningThread(db, {
        excludedThreadIds: new Set(),
        policy: "resolved-items",
      }),
  },
  {
    name: `${PRUNING}#findUnprunableThreadEventSequence`,
    run: (db, fixture) =>
      findUnprunableThreadEventSequence(db, {
        threadId: fixture.threadId,
        sequenceStart: turnAt(fixture, -TIMELINE_WINDOW_TURNS).requestSequence,
        beforeSequence: fixture.latestSequence + 1,
      }),
  },
  {
    name: `${PRUNING}#advanceThreadPruning`,
    run: (db, fixture) =>
      advanceThreadPruning(db, { threadId: fixture.threadId }),
  },
  {
    name: `${PRUNING}#deleteThreadScopedPruningCursors`,
    run: (db, _fixture, seed) =>
      deleteThreadScopedPruningCursors(db, seed.scopedCursorThreadId),
  },
  {
    name: `${PRUNING_WORK}#markThreadPruningWork`,
    run: (db, fixture) =>
      markThreadPruningWork(db, [
        fixture.threadId,
        ...fixture.neighborThreadIds,
      ]),
  },
  {
    name: `${PRUNING_WORK}#markThreadPruningPolicyWork`,
    run: (db, _fixture, seed) =>
      markThreadPruningPolicyWork(db, seed.archiveTreeIds, "rate-limits"),
  },
];

const PURGE_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${PURGES}#requestThreadPurge`,
    run: (db, _fixture, seed) =>
      requestThreadPurge(db, { now: Date.now(), threadId: seed.managerRootId }),
  },
  {
    name: `${PURGES}#nextThreadPurge`,
    run: (db) => nextThreadPurge(db, { excludedThreadIds: new Set() }),
  },
  {
    name: `${PURGES}#isThreadPurgeRequested`,
    run: (db, _fixture, seed) =>
      isThreadPurgeRequested(db, seed.deletedPurgeThreadId),
  },
  {
    name: `${PURGES}#getThreadPurge`,
    run: (db, _fixture, seed) => getThreadPurge(db, seed.deletedPurgeThreadId),
  },
  {
    name: `${PURGES}#markThreadPurgeStarted`,
    run: (db, _fixture, seed) =>
      markThreadPurgeStarted(db, {
        now: Date.now(),
        threadId: seed.deletedPurgeThreadId,
      }),
  },
  {
    name: `${PURGES}#cancelThreadPurge`,
    run: (db, _fixture, seed) =>
      cancelThreadPurge(db, seed.deletedPurgeThreadId),
  },
  {
    name: `${PURGES}#deleteThreadPurgeBatch`,
    run: (db, fixture) =>
      db.transaction((tx) =>
        deleteThreadPurgeBatch(tx, {
          maxEventBytes: PURGE_EVENT_BYTES,
          maxEventRows: PURGE_EVENT_ROWS,
          maxRows: PURGE_ROWS,
          threadId: fixture.threadId,
        }),
      ),
  },
];

const promptHistories = new WeakMap<DbConnection, HistoryStore>();
function promptHistory(db: DbConnection): HistoryStore {
  const store =
    promptHistories.get(db) ??
    new HistoryStore(
      openTables({
        pluginId: "bb--prompt-history",
        database: db,
        adopted: ["prompt_history_entries"],
        assertLive() {},
      }).open(entries),
    );
  promptHistories.set(db, store);
  return store;
}

const promptHistoryOwner = { id: "usr_owner", isOwner: true };

const PROMPT_HISTORY_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    prepare: (db) => void promptHistory(db),
    name: `${PROMPT_HISTORY}#HistoryStore.add`,
    run: (db, fixture) =>
      promptHistory(db).add({
        id: "phist_cost",
        projectId: fixture.projectId,
        threadId: fixture.threadId,
        scope: "thread",
        sequence: fixture.latestSequence,
        input: '[{"type":"text","text":"Then update the docs."}]',
        createdAt: Date.now(),
        userId: null,
      }),
  },
  {
    prepare: (db) => void promptHistory(db),
    name: `${PROMPT_HISTORY}#HistoryStore.remove`,
    run: (db, fixture) =>
      promptHistory(db).remove(
        fixture.threadId,
        fixture.latestSequence,
        fixture.latestSequence,
      ),
  },
  {
    prepare: (db) => void promptHistory(db),
    name: `${PROMPT_HISTORY}#HistoryStore.ofProject`,
    run: (db, _fixture, seed) =>
      promptHistory(db).ofProject(
        promptHistoryOwner,
        seed.busiestProjectId,
        PROMPT_HISTORY_ENTRY_LIMIT * 2,
      ),
  },
  {
    prepare: (db) => void promptHistory(db),
    name: `${PROMPT_HISTORY}#HistoryStore.ofThread`,
    run: (db, fixture) =>
      promptHistory(db).ofThread(
        promptHistoryOwner,
        fixture.threadId,
        PROMPT_HISTORY_ENTRY_LIMIT * 2,
      ),
  },
  {
    prepare: (db) => void promptHistory(db),
    name: `${PROMPT_HISTORY}#HistoryStore.page`,
    run: (db, _fixture, { promptHistoryCursor: at }) =>
      promptHistory(db).page(
        promptHistoryOwner,
        { createdAt: at.createdAt, sequence: at.requestSequence, id: at.id },
        PROMPT_HISTORY_PAGE_MAX_LIMIT + 1,
      ),
  },
  {
    prepare: (db) => void promptHistory(db),
    name: `${PROMPT_HISTORY}#HistoryStore.thread`,
    run: (db, fixture) => promptHistory(db).thread(fixture.threadId),
  },
];

const THREAD_LIFECYCLE_CASES: readonly QueryCostCase<ThreadsSeed>[] = [
  {
    name: `${THREADS}#getThreadFailureKind`,
    run: (db, fixture) => getThreadFailureKind(db, fixture.threadId),
  },
  {
    name: `${THREADS}#getThreadStatus`,
    run: (db, fixture) => getThreadStatus(db, fixture.threadId),
  },
  {
    name: `${THREADS}#setProvisioningThreadStartupContext`,
    run: (db, fixture) =>
      setProvisioningThreadStartupContext(db, {
        provisioningId: "provisioning-in-flight",
        replace: false,
        startupContext: JSON.stringify({ kind: "provisioning" }),
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${THREADS}#markThreadProvisioningStartupContextDispatched`,
    run: (db, fixture) =>
      markThreadProvisioningStartupContextDispatched(db, {
        provisioningId: "provisioning-in-flight",
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${THREADS}#clearThreadForkHistoryCopyMark`,
    run: (db, fixture) => clearThreadForkHistoryCopyMark(db, fixture.threadId),
  },
  {
    name: `${THREADS}#listThreadIdsCopyingForkHistory`,
    run: (db) => listThreadIdsCopyingForkHistory(db),
  },
  {
    name: `${THREADS}#isThreadCopyingForkHistory`,
    run: (db, fixture) => isThreadCopyingForkHistory(db, fixture.threadId),
  },
  {
    name: `${THREADS}#hasLiveChildThread`,
    run: (db, _fixture, seed) => hasLiveChildThread(db, seed.managerRootId),
  },
  {
    name: `${THREADS}#listStartingThreadIds`,
    run: (db) => listStartingThreadIds(db),
  },
  {
    name: `${THREADS}#listActiveThreadIdsOnHost`,
    run: (db, _fixture, seed) =>
      listActiveThreadIdsOnHost(db, {
        hostId: seed.busiestHostId,
        includeStopping: true,
      }),
  },
  {
    name: `${THREADS}#listNonDeletedThreadStatusesOnHost`,
    growsWith: {
      history:
        "Returns every non-deleted active, starting, stopping, idle or errored thread on the host for daemon reconciliation, and the seed grows the host's thread count",
    },
    run: (db, _fixture, seed) =>
      listNonDeletedThreadStatusesOnHost(db, {
        hostId: seed.busiestHostId,
        statuses: ["active", "starting", "stopping", "idle", "error"],
      }),
  },
  {
    name: `${THREADS}#listLiveThreadStatusesOnHost`,
    growsWith: {
      history:
        "Returns every live active or idle thread on the host for restart resume, and the seed grows the host's thread count",
    },
    run: (db, _fixture, seed) =>
      listLiveThreadStatusesOnHost(db, {
        hostId: seed.busiestHostId,
        statuses: ["active", "idle"],
      }),
  },
  {
    name: `${THREADS}#listNonDeletedThreadIdsForProviderInStatuses`,
    growsWith: {
      history:
        "Returns every working thread of one provider for recovery after a restart, and the seed grows the thread count",
    },
    run: (db) =>
      listNonDeletedThreadIdsForProviderInStatuses(db, {
        providerId: "provider-a",
        statuses: ["active", "idle"],
      }),
  },
  {
    name: `${THREADS}#listDeletedThreadsAwaitingPurge`,
    run: (db) => listDeletedThreadsAwaitingPurge(db),
  },
  {
    name: `${THREADS}#listDeletedThreadsAwaitingPurgeOnHost`,
    run: (db, _fixture, seed) =>
      listDeletedThreadsAwaitingPurgeOnHost(db, { hostId: seed.busiestHostId }),
  },
  {
    name: `${THREADS}#listProjectDeletionThreads`,
    growsWith: {
      history:
        "Returns every thread of the project being deleted, and the seed grows the project's thread count",
    },
    run: (db, _fixture, seed) =>
      listProjectDeletionThreads(db, { projectId: seed.busiestProjectId }),
  },
  {
    name: `${THREADS}#hasProjectThreads`,
    run: (db, _fixture, seed) => hasProjectThreads(db, seed.busiestProjectId),
  },
  {
    name: `${PROJECTS}#listDeletedProjectIds`,
    run: (db) => listDeletedProjectIds(db),
  },
  {
    name: `${ENVIRONMENTS}#listProvisioningEnvironmentIds`,
    run: (db) => listProvisioningEnvironmentIds(db),
  },
  {
    name: `${LEGACY_DEFERRED}#legacyDeferredThreadMessagesTableExists`,
    run: (db) => legacyDeferredThreadMessagesTableExists(db),
  },
  {
    name: `${LEGACY_DEFERRED}#listLegacyDeferredThreadMessages`,
    run: (db) => listLegacyDeferredThreadMessages(db),
  },
  {
    name: `${LEGACY_DEFERRED}#deleteLegacyDeferredThreadMessage`,
    run: (db, fixture) =>
      deleteLegacyDeferredThreadMessage(db, fixture.queuedMessageId),
  },
  {
    name: `${LEGACY_DEFERRED}#dropLegacyDeferredThreadMessagesTable`,
    run: (db) => dropLegacyDeferredThreadMessagesTable(db),
  },
];

export const THREADS_COST_GROUP = registerCostGroup<ThreadsSeed>({
  name: "threads",
  seed: seedThreads,
  cases: [
    ...THREAD_CASES,
    ...THREAD_LISTING_CASES,
    ...RUN_STATE_CASES,
    ...SECTION_CASES,
    ...TAB_CASES,
    ...PLUGIN_METADATA_CASES,
    ...OUTLINE_CASES,
    ...TIMELINE_CASES,
    ...PRUNING_CASES,
    ...PURGE_CASES,
    ...PROMPT_HISTORY_CASES,
    ...THREAD_LIFECYCLE_CASES,
  ],
});
