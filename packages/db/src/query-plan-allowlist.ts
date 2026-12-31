import type { QueryPlanAllowlistEntry } from "./query-plan-guard.js";

const EVENTS = "packages/db/src/data/events.ts";
const QUEUED = "packages/db/src/data/queued-thread-messages.ts";
const THREADS = "packages/db/src/data/threads.ts";

function acceptedEventsIndex(
  caller: string,
  reason: string,
): QueryPlanAllowlistEntry {
  return { rule: "weaker-index", table: "events", caller, reason };
}

function boundedCorrelatedEvents(
  caller: string,
  reason: string,
): QueryPlanAllowlistEntry {
  return { rule: "correlated-subquery", table: "events", caller, reason };
}

export const QUERY_PLAN_ALLOWLIST: readonly QueryPlanAllowlistEntry[] = [
  acceptedEventsIndex(
    `${EVENTS}#isStoredTurnMainRunIdle`,
    "turn/mainRun/updated is rare per thread; measured 0.013 ms vs 0.012 ms",
  ),
  acceptedEventsIndex(
    `${EVENTS}#getStoredTurnRequestEventForTurn`,
    "turn/input/accepted is one per turn; measured 0.04 ms vs 0.01 ms",
  ),
  acceptedEventsIndex(
    `${EVENTS}#getLatestStoredTurnSystemOperationData`,
    "system/operation events are rare per thread",
  ),
  acceptedEventsIndex(
    `${EVENTS}#wouldRemoveSharedProviderSessionClaim`,
    "the partial thread/identity index holds one row per provider session",
  ),
  boundedCorrelatedEvents(
    `${EVENTS}#queryBatch`,
    "ORDER BY sequence DESC LIMIT 1 reads one index entry per requested thread",
  ),
  boundedCorrelatedEvents(
    `${EVENTS}#listThreadIdsWithLatestHostDaemonRestartInterruption`,
    "MAX(sequence) on the unique thread/sequence index reads one entry, once per thread",
  ),
  boundedCorrelatedEvents(
    `${EVENTS}#listOwnerStoppedBackgroundTaskRowsSinceLastRequestForHost`,
    "MAX(sequence) on the thread/type/sequence index reads one entry, once per live thread, and keeps the outer search after the thread's last request",
  ),
  boundedCorrelatedEvents(
    `${QUEUED}#isThreadQueueAutoSendPaused`,
    "Runs per manual stop; the later-request EXISTS seeks the first request after the stop and the NOT EXISTS ends at the first later turn start; check:query-costs measures it",
  ),
  boundedCorrelatedEvents(
    `${QUEUED}#listIdleThreadsWithQueuedMessages`,
    "Same manual-stop pause check as isThreadQueueAutoSendPaused, per idle thread with queued messages",
  ),
  boundedCorrelatedEvents(
    `${QUEUED}#deleteQueuedRetriesForThreadEventSuffixInTransaction`,
    "Runs per queued retry of the thread; the search is confined to the deleted suffix's sequence range",
  ),
  boundedCorrelatedEvents(
    `${EVENTS}#findLatestUnresolvedClientTurnRequestIdAfterSequence`,
    "Outer rows are requests after the last completed turn, and each search starts at its request's sequence; check:query-costs measures it",
  ),
  boundedCorrelatedEvents(
    `${EVENTS}#getStoredConversationOutlineProjectionState`,
    "LIMIT 1: the root-request search runs only for nested turns, and the first nested turn with a matching root ends the query; check:query-costs measures it",
  ),
  ...[
    "hydrateThreadSearchGroup",
    "listActiveVisiblePinnedThreadRootsWithPendingInteractionState",
    "listThreadsWithPendingInteractionState",
    "listThreadsWithPendingInteractionStateForProjects",
  ].map((caller) =>
    boundedCorrelatedEvents(
      `${THREADS}#${caller}`,
      "Reads the model of each listed thread's last turn request: ORDER BY sequence DESC LIMIT 1 reads one index entry per thread; check:query-costs measures it",
    ),
  ),
  boundedCorrelatedEvents(
    `${THREADS}#listTurnStartDeadlineCandidates`,
    "Turn-start deadline sweep over active threads; reads each thread's turn/completed rows once per sweep, linear in turns",
  ),
  boundedCorrelatedEvents(
    `${THREADS}#isThreadAwaitingTurnStartPastDeadline`,
    "Rechecks one deadline candidate; reads its turn/completed rows once, linear in turns",
  ),
  {
    rule: "full-scan",
    table: "prompt_history_entries",
    caller: "plugins/prompt-history/store.ts#page",
    reason: "Keyset page that walks the created_at index and stops at LIMIT",
  },
  {
    rule: "full-scan",
    table: "terminal_sessions",
    caller:
      "packages/db/src/data/terminal-sessions.ts#listTerminalSessionsChangedSince",
    reason:
      "Runs once when the Terminals plugin starts, to copy what an older bb listed; exited rows go after seven days",
  },
  {
    rule: "correlated-subquery",
    table: "events",
    caller: "packages/db/src/data/people.ts#listOpenQuestions",
    reason:
      "One indexed probe for each question that waits, at most 200; it runs only when several people use a bb",
  },
  {
    rule: "correlated-subquery",
    table: "thread_search_segments",
    caller: `${THREADS}#listThreadSearchMatchRows`,
    reason:
      "Thread search walks threads in result order and stops once the page and 101 counted matches are found; each probe stops at the thread's first matching segment, and a probed prefix with at most 1,000 matches restricts the walk to those segments' threads; check:query-costs measures it",
  },
  {
    rule: "nested-loop",
    table: "thread_search_segments",
    caller: `${THREADS}#listThreadSearchMatchRows`,
    reason:
      "query_tokens holds one row per distinct search token, so each segment probe scans only those few rows",
  },
];
