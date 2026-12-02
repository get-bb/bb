// do-code: a thread's row as the web app reads it (`EnvironmentThreadShell`: the sidebar, the
// palette, notifications, a thread's header), made straight from Do Code's own row of it
// (`ThreadSummary`, from `@do-code/client`'s `createThreadRows`). See DESIGN.md, "The sidebar:
// the page's rows".
import { requestKindOf } from "@do-code/client/requests";
import { runIdOf } from "@do-code/client/runs";
import { placeKey, type ThreadFacts, type ThreadSummary } from "@do-code/protocol";
import type { EnvironmentThreadShell } from "~/model/state/shell";
import { formatSubagentDisplayTitle } from "~/model/state/subagentDisplay";
import type { OrchestrationV2ProviderFailureClass, RunId, ThreadId } from "@do-code/shared/types";

import { thinkingLevelOf, type ModelChoice } from "./models";

const iso = (ms: number): string => new Date(ms).toISOString();
const isoOrNull = (ms: number | null | undefined): string | null =>
  ms === null || ms === undefined ? null : iso(ms);

/**
 * The thread's `provider/model` and thinking level as the composer reads them. A thread that
 * thinks "off" states no level: the composer shows the model's default (as it always has).
 */
export function rowModelOf(model: string, thinking: string): ModelChoice {
  const id = model.trim() === "" ? "default" : model.trim();
  const level = thinking === "off" ? undefined : thinkingLevelOf(thinking);
  return level === undefined ? { model: id } : { model: id, thinking: level };
}

/**
 * Where the thread works, as its facts say: the place as one string (`worktreePath`, which the
 * client hands back as `cwd`), its branch, and the repository's name (and remote's `owner/name`).
 */
export function placeFieldsOf(
  threadId: string,
  place: ThreadFacts["workplace"] | null | undefined,
): Pick<
  EnvironmentThreadShell,
  "worktreePath" | "branch" | "doCodeRepository" | "doCodeRepositoryRemote"
> {
  if (place === null || place === undefined) {
    return { worktreePath: null, branch: null, doCodeRepository: null };
  }
  const remote = place.remote?.trim() || undefined;
  return {
    worktreePath: placeKey(threadId, place),
    branch: place.branch,
    doCodeRepository: place.repository?.trim() || null,
    ...(remote === undefined ? {} : { doCodeRepositoryRemote: remote }),
  };
}

/**
 * What is the signed-in person's about the thread. A thread is settled for someone when it is
 * settled for all or they settled it themselves; someone who stopped watching has no row in
 * their inbox, so what they once did with theirs (settled, snoozed) is not shown as the thread's.
 */
export function viewerFieldsOf(summary: ThreadSummary) {
  const viewer = summary.viewer;
  const kept = viewer !== undefined && (viewer.role !== null || viewer.inboxAt !== null);
  const settledAt = summary.settledAt ?? (kept ? viewer.settledAt : null) ?? null;
  const settled = settledAt !== null;
  const unsettledAt = viewer?.unsettledAt ?? null;
  return {
    archivedAt: isoOrNull(summary.archivedAt),
    // Settled is "settled"; brought back by a person is "active".
    settledOverride: settled
      ? ("settled" as const)
      : unsettledAt !== null
        ? ("active" as const)
        : null,
    settledAt: settled ? iso(settledAt) : null,
    unsettledAt: isoOrNull(unsettledAt),
    snoozedUntil: isoOrNull(kept ? viewer.snoozedUntil : null),
    snoozedAt: isoOrNull(kept ? viewer.snoozedAt : null),
    pinnedAt: isoOrNull(viewer?.pinnedAt ?? summary.pinnedAt),
    autoSettleDisabledAt: isoOrNull(summary.autoSettleDisabledAt),
    pinOrderKey: viewer?.pinOrderKey ?? null,
    activeOrderKey: viewer?.activeOrderKey ?? null,
    // Visits are the backend's, so unread is the same in every window of theirs.
    lastVisitedAt: isoOrNull(viewer?.visitedAt),
  };
}

/** Facts for a summary that has none yet, from the one word of status it does have. */
function factsFromStatus(summary: ThreadSummary, firstMessageId?: string): ThreadFacts {
  const ran = summary.status !== "idle" || summary.updatedAt > summary.createdAt;
  const status =
    summary.status === "working" || summary.status === "waiting"
      ? "running"
      : summary.status === "error"
        ? "failed"
        : "completed";
  return {
    latestRun: ran
      ? {
          id: firstMessageId ?? summary.id,
          status,
          requestedAt: summary.updatedAt,
          startedAt: summary.updatedAt,
          endedAt: status === "running" ? null : summary.updatedAt,
        }
      : null,
    pending:
      summary.status === "waiting"
        ? { id: `${summary.id}:pending`, kind: "other", createdAt: summary.updatedAt }
        : null,
    lastUserMessageAt: ran ? summary.updatedAt : null,
    latestMessage: null,
    queued: 0,
    queueHeld: false,
    lastError: summary.status === "error" ? { message: "The run failed." } : null,
    hasPlan: false,
    pullRequests: [],
  };
}

const ERROR_CLASSES = new Set([
  "usage_limit",
  "provider_error",
  "transport_error",
  "permission_error",
  "validation_error",
]);
/** A class the app has a name for, else `unknown`. */
const errorClassOf = (value: string | undefined): OrchestrationV2ProviderFailureClass =>
  (value !== undefined && ERROR_CLASSES.has(value)
    ? value
    : "unknown") as OrchestrationV2ProviderFailureClass;

/**
 * What the row says the thread waits on a person for. A secret is asked for on a card in the
 * timeline and reads as input ("Input" in the sidebar), not as something to approve.
 */
const pendingKindOf = (kind: string) =>
  kind === "secret" ? ("user_input" as const) : requestKindOf(kind);

/**
 * The thread's row. `firstMessageId`: the message a thread launched from here began with, while
 * the backend has not yet written the summary's facts (the run is named after it).
 */
export function threadShellOf(
  summary: ThreadSummary,
  firstMessageId?: string,
): EnvironmentThreadShell {
  const facts = summary.facts ?? factsFromStatus(summary, firstMessageId);
  const run = facts.latestRun;
  const runId = (
    run === null ? null : run.id.startsWith("run:") ? run.id : runIdOf(run.id)
  ) as RunId | null;
  const running = run?.status === "running";
  const failed = run?.status === "failed";
  const pendingKind = facts.pending === null ? null : pendingKindOf(facts.pending.kind);
  const items = (facts.latestMessage === null ? 0 : 1) + (run === null ? 0 : 1);
  const parentId = summary.parentId as ThreadId | null;
  return {
    id: summary.id as ThreadId,
    title: parentId === null ? summary.title : formatSubagentDisplayTitle(summary.title),
    model: rowModelOf(summary.model, summary.thinking),
    // The thread's own mode, as its composer set it. A summary from before there was one is doing.
    interactionMode: summary.interactionMode ?? "default",
    ...placeFieldsOf(summary.id, summary.facts?.workplace),
    ...(summary.channel === undefined
      ? {}
      : { doCodeChannel: { workspaceId: summary.workspaceId, channel: summary.channel } }),
    ...(summary.paused === undefined || summary.settledAt !== null
      ? {}
      : { doCodePaused: true as const }),
    pullRequests: summary.facts?.pullRequests ?? [],
    lineage: {
      parentThreadId: parentId,
      relationshipToParent: parentId === null ? null : "subagent",
      rootThreadId: parentId ?? (summary.id as ThreadId),
    },
    latestRun:
      runId === null || run === null
        ? null
        : {
            runId,
            status: run.status,
            requestedAt: iso(run.requestedAt),
            startedAt: isoOrNull(run.startedAt),
            completedAt: running ? null : iso(run.endedAt ?? summary.updatedAt),
            assistantMessageId: null,
          },
    // `activeRunId` clears when the run ends, and a thread that has run reads as ready only with
    // a terminal status, never `idle`.
    runtime:
      run === null
        ? null
        : {
            status: run.status,
            activeRunId: running ? runId : null,
            activityStartedAt: running ? iso(run.startedAt ?? run.requestedAt) : null,
            lastError: failed ? (facts.lastError?.message ?? "The run failed.") : null,
            lastErrorClass: failed ? errorClassOf(facts.lastError?.class) : null,
            usageLimitResetAt: null,
            updatedAt: iso(summary.updatedAt),
          },
    latestUserMessageAt: isoOrNull(facts.lastUserMessageAt),
    latestUserAuthoredMessageAt: isoOrNull(facts.lastUserMessageAt),
    hasPendingApprovals: pendingKind !== null && pendingKind !== "user_input",
    hasPendingUserInput: pendingKind === "user_input",
    // "Plan Ready": the thread is in plan mode, at rest, with a plan nobody has acted on.
    hasActionableProposedPlan: facts.hasPlan === true,
    // The summary does not count items; these say only whether there is anything.
    itemCount: items,
    visibleItemCount: items,
    createdAt: iso(summary.createdAt),
    updatedAt: iso(summary.updatedAt),
    ...viewerFieldsOf(summary),
    // "Regenerate title" dims the row while a model writes the new one.
    titleRegeneration:
      facts.retitling === undefined
        ? null
        : {
            requestId: `retitle:${facts.retitling.startedAt}`,
            startedAt: iso(facts.retitling.startedAt),
          },
  };
}

/**
 * The row of a thread nothing has run in yet that the backend does not know of: a draft the
 * composer holds until its first message is sent.
 */
export function draftThreadShellOf(input: {
  readonly id: ThreadId;
  readonly model: ModelChoice;
  readonly interactionMode: EnvironmentThreadShell["interactionMode"];
  readonly branch: string | null;
  readonly worktreePath: string | null;
  /** ISO. */
  readonly createdAt: string;
}): EnvironmentThreadShell {
  return {
    id: input.id,
    title: "New thread",
    model: input.model,
    interactionMode: input.interactionMode,
    branch: input.branch,
    worktreePath: input.worktreePath,
    doCodeRepository: null,
    pullRequests: [],
    lineage: { rootThreadId: input.id, parentThreadId: null, relationshipToParent: null },
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    autoSettleDisabledAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    titleRegeneration: null,
  };
}
