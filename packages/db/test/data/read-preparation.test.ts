import { expect, it, vi } from "vitest";
import { threadScope, turnScope, type PromptInput } from "@bb/domain";
import type { DbConnection } from "../../src/connection.js";
import {
  getLatestModelFallbackRowSinceTurnRequest,
  getLatestStoredConversationOutlineSequence,
  insertEvents,
  listStoredConversationOutlineEventRows,
  listStoredEventRows,
  listStoredRootConversationOutlineEventRows,
  listTodoSnapshotEventRowsForThread,
  type InsertEventInput,
} from "../../src/data/events.js";
import {
  getProjectExecutionDefaults,
  upsertProjectExecutionDefaults,
} from "../../src/data/project-execution-defaults.js";
import { createProject } from "../../src/data/projects.js";
import {
  createPromptHistoryEntry,
  listPromptHistoryPage,
  listStoredProjectPromptHistoryRows,
  listStoredThreadPromptHistoryRows,
} from "../../src/data/prompt-history.js";
import { upsertHost } from "../../src/data/hosts.js";
import {
  countNonDeletedAssignedChildThreads,
  countThreads,
  createThread,
  listLifecycleThreadDependents,
  listNonDeletedChildThreads,
  listNonDeletedHiddenSourceThreads,
  listThreadsWithPendingInteractionState,
  listUnarchivedAssignedChildThreads,
  type CreateThreadInput,
} from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";

import { getOwnerUserId } from "../../src/data/users.js";
interface Subject {
  projectId: string;
  threadId: string;
  promptHistoryBefore: {
    createdAt: number;
    id: string;
    requestSequence: number;
  };
  childIds: string[];
  hiddenSourceIds: string[];
  dependentIds: string[];
  listedThreadIds: string[];
  projectThreadIds: string[];
}

const ids = (rows: readonly { id: string }[]) =>
  rows.map((row) => row.id).sort();
const sequences = (rows: readonly { sequence: number }[]) =>
  rows.map((row) => row.sequence);
const sorted = (values: readonly string[]) => [...values].sort();

const eventFixture = [
  { type: "client/turn/requested", scope: threadScope() },
  { type: "turn/started", scope: turnScope("turn-read") },
  { type: "turn/plan/updated", scope: turnScope("turn-read") },
  { type: "provider/modelFallback", scope: turnScope("turn-read") },
  { type: "turn/completed", scope: turnScope("turn-read") },
] satisfies Pick<InsertEventInput, "type" | "scope">[];

const promptInput: PromptInput[] = [
  { type: "text", text: "cached read", mentions: [] },
];

const cases: {
  name: string;
  read: (db: DbConnection, subject: Subject) => unknown;
  full: (subject: Subject) => unknown;
  empty: (subject: Subject) => unknown;
}[] = [
  {
    name: "todo snapshot",
    read: (db, { threadId }) =>
      sequences(listTodoSnapshotEventRowsForThread(db, { threadId })),
    full: () => [3],
    empty: () => [],
  },
  {
    name: "model fallback",
    read: (db, { threadId }) =>
      getLatestModelFallbackRowSinceTurnRequest(db, { threadId })?.sequence ??
      null,
    full: () => 4,
    empty: () => null,
  },
  {
    name: "latest conversation outline sequence",
    read: (db, { threadId }) =>
      getLatestStoredConversationOutlineSequence(db, { threadId }),
    full: () => 5,
    empty: () => 0,
  },
  {
    name: "conversation outline rows",
    read: (db, { threadId }) =>
      sequences(
        listStoredConversationOutlineEventRows(db, {
          sequenceStart: 2,
          threadId,
        }),
      ),
    full: () => [2, 5],
    empty: () => [],
  },
  {
    name: "root conversation outline rows",
    read: (db, { threadId }) =>
      sequences(
        listStoredRootConversationOutlineEventRows(db, {
          sequenceStart: 0,
          threadId,
        }),
      ),
    full: () => [1, 2, 5],
    empty: () => [],
  },
  {
    name: "event rows",
    read: (db, { threadId }) =>
      sequences(listStoredEventRows(db, { threadId })),
    full: () => [1, 2, 3, 4, 5],
    empty: () => [],
  },
  {
    name: "event rows of one type",
    read: (db, { threadId }) =>
      sequences(
        listStoredEventRows(db, { threadId, types: ["turn/plan/updated"] }),
      ),
    full: () => [3],
    empty: () => [],
  },
  {
    name: "event rows of several types",
    read: (db, { threadId }) =>
      sequences(
        listStoredEventRows(db, {
          threadId,
          types: ["turn/started", "turn/completed", "provider/modelFallback"],
        }),
      ),
    full: () => [2, 4, 5],
    empty: () => [],
  },
  {
    name: "limited event rows of several types",
    read: (db, { threadId }) =>
      sequences(
        listStoredEventRows(db, {
          limit: 2,
          order: "desc",
          threadId,
          types: ["turn/started", "turn/completed"],
        }),
      ),
    full: () => [5, 2],
    empty: () => [],
  },
  {
    name: "bounded event rows",
    read: (db, { threadId }) =>
      sequences(
        listStoredEventRows(db, {
          afterSequence: 1,
          beforeSequence: 5,
          order: "desc",
          threadId,
        }),
      ),
    full: () => [4, 3, 2],
    empty: () => [],
  },
  {
    name: "child count",
    read: (db, { threadId }) =>
      countNonDeletedAssignedChildThreads(db, { parentThreadId: threadId }),
    full: ({ childIds }) => childIds.length,
    empty: () => 0,
  },
  {
    name: "unarchived children",
    read: (db, { threadId }) =>
      ids(listUnarchivedAssignedChildThreads(db, { parentThreadId: threadId })),
    full: ({ childIds }) => sorted(childIds),
    empty: () => [],
  },
  {
    name: "non-deleted children",
    read: (db, { threadId }) =>
      ids(listNonDeletedChildThreads(db, { parentThreadId: threadId })),
    full: ({ childIds }) => sorted(childIds),
    empty: () => [],
  },
  {
    name: "hidden source threads",
    read: (db, { threadId }) =>
      ids(listNonDeletedHiddenSourceThreads(db, { sourceThreadId: threadId })),
    full: ({ hiddenSourceIds }) => sorted(hiddenSourceIds),
    empty: () => [],
  },
  {
    name: "lifecycle dependents",
    read: (db, { threadId }) =>
      ids(listLifecycleThreadDependents(db, threadId)),
    full: ({ dependentIds }) => sorted(dependentIds),
    empty: () => [],
  },
  {
    name: "project execution defaults",
    read: (db, { projectId }) =>
      getProjectExecutionDefaults(db, { projectId })?.model ?? null,
    full: () => "cached-model",
    empty: () => null,
  },
  {
    name: "thread prompt history",
    read: (db, { threadId }) =>
      listStoredThreadPromptHistoryRows(db, { limit: 10, threadId }).length,
    full: () => 1,
    empty: () => 0,
  },
  {
    name: "project prompt history",
    read: (db, { projectId }) =>
      listStoredProjectPromptHistoryRows(db, { limit: 10, projectId }).length,
    full: () => 1,
    empty: () => 0,
  },
  {
    name: "prompt history first page",
    read: (db) => listPromptHistoryPage(db, { before: null, limit: 10 }).length,
    full: () => 2,
    empty: () => 2,
  },
  {
    name: "prompt history next page",
    read: (db, { promptHistoryBefore }) =>
      listPromptHistoryPage(db, {
        before: promptHistoryBefore,
        limit: 10,
      }).length,
    full: () => 1,
    empty: () => 0,
  },
  {
    name: "project thread count",
    read: (db, { projectId }) => countThreads(db, { projectId }).total,
    full: ({ projectThreadIds }) => projectThreadIds.length,
    empty: ({ projectThreadIds }) => projectThreadIds.length,
  },
  {
    name: "child thread count",
    read: (db, { threadId }) =>
      countThreads(db, { parent: { kind: "id", parentThreadId: threadId } })
        .total,
    full: ({ childIds }) => childIds.length,
    empty: () => 0,
  },
  {
    name: "project thread count grouped by project",
    read: (db, { projectId }) =>
      countThreads(db, { groupBy: "project", projectId }).groups,
    full: ({ projectId, projectThreadIds }) => [
      { key: projectId, count: projectThreadIds.length },
    ],
    empty: ({ projectId, projectThreadIds }) => [
      { key: projectId, count: projectThreadIds.length },
    ],
  },
  {
    name: "project thread list",
    read: (db, { projectId }) =>
      ids(listThreadsWithPendingInteractionState(db, { projectId })),
    full: ({ projectThreadIds }) => sorted(projectThreadIds),
    empty: ({ projectThreadIds }) => sorted(projectThreadIds),
  },
  {
    name: "thread list by id",
    read: (db, { listedThreadIds }) =>
      ids(
        listThreadsWithPendingInteractionState(db, {
          includeHidden: true,
          threadIds: listedThreadIds,
        }),
      ),
    full: ({ listedThreadIds }) => sorted(listedThreadIds),
    empty: ({ listedThreadIds }) => sorted(listedThreadIds),
  },
  {
    name: "paged child thread list",
    read: (db, { threadId }) =>
      listThreadsWithPendingInteractionState(db, {
        limit: 1,
        offset: 1,
        parentThreadId: threadId,
      }).length,
    full: () => 1,
    empty: () => 0,
  },
];

function seedWorld() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "read-host" });
  const makeProject = (name: string) =>
    createProject(db, noopNotifier, {
      name,
      source: { type: "local_path", hostId: host.id, path: `/tmp/${name}` },
    }).project;
  const fullProject = makeProject("full");
  const emptyProject = makeProject("empty");
  const makeThread = (projectId: string, extra: Partial<CreateThreadInput>) =>
    createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId,
      providerId: "codex",
      status: "idle",
      ...extra,
    });

  const parent = makeThread(fullProject.id, {});
  const children = [
    makeThread(fullProject.id, { parentThreadId: parent.id }),
    makeThread(fullProject.id, { parentThreadId: parent.id }),
  ];
  const hiddenSource = makeThread(fullProject.id, {
    sourceThreadId: parent.id,
    visibility: "hidden",
  });
  const dependent = makeThread(fullProject.id, {
    lifecycleOwnerThreadId: parent.id,
  });
  const lonely = makeThread(emptyProject.id, {});

  insertEvents(
    db,
    noopNotifier,
    eventFixture.map((event, index) => ({
      ...event,
      data: "{}",
      threadId: parent.id,
      sequence: index + 1,
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
    })),
  );
  upsertProjectExecutionDefaults(db, {
    projectId: fullProject.id,
    providerId: "codex",
    model: "cached-model",
    reasoningLevel: "medium",
    permissionMode: "auto",
    serviceTier: "default",
  });
  createPromptHistoryEntry(db, {
    createdAt: 50,
    input: promptInput,
    projectId: fullProject.id,
    requestSequence: 1,
    scope: "thread",
    threadId: parent.id,
  });
  createPromptHistoryEntry(db, {
    createdAt: 100,
    input: promptInput,
    projectId: fullProject.id,
    requestSequence: 2,
    scope: "project",
    threadId: parent.id,
  });

  const childIds = children.map((child) => child.id);
  const full: Subject = {
    projectId: fullProject.id,
    threadId: parent.id,
    promptHistoryBefore: { createdAt: 100, id: "", requestSequence: 2 },
    childIds,
    hiddenSourceIds: [hiddenSource.id],
    dependentIds: [dependent.id],
    listedThreadIds: [parent.id, ...childIds, hiddenSource.id],
    projectThreadIds: [parent.id, ...childIds, dependent.id],
  };
  const empty: Subject = {
    projectId: emptyProject.id,
    threadId: lonely.id,
    promptHistoryBefore: { createdAt: 0, id: "", requestSequence: 0 },
    childIds: [],
    hiddenSourceIds: [],
    dependentIds: [],
    listedThreadIds: [lonely.id],
    projectThreadIds: [lonely.id],
  };
  return { db, empty, full };
}

it.each(cases)(
  "reuses the compiled $name read with fresh bindings",
  ({ read, full, empty }) => {
    const world = seedWorld();
    const { db } = world;
    try {
      expect(read(db, world.empty)).toEqual(empty(world.empty));
      expect(read(db, world.full)).toEqual(full(world.full));
      const prepare = vi.spyOn(db.$client, "prepare");
      try {
        for (let iteration = 0; iteration < 3; iteration += 1) {
          expect(read(db, world.full)).toEqual(full(world.full));
          expect(read(db, world.empty)).toEqual(empty(world.empty));
        }
        expect(prepare).not.toHaveBeenCalled();
      } finally {
        prepare.mockRestore();
      }
    } finally {
      db.$client.close();
    }
  },
);
