// do-code: what the open thread's view reads of the thread beyond its timeline, from its own state
// (ThreadState, its summary and runs): the row it is drawn with while the sidebar does not list it
// yet, the attempts its timeline's work is grouped by, and the marks of what is beside it. See
// DESIGN.md, "Translating a thread".
import { besideOf, type Beside } from "@do-code/client/beside";
import type { HeardMessage } from "@do-code/client/heard";
import { credentialChoices, isSecretRequest, requestKindOf } from "@do-code/client/requests";
import type { ThreadRuns } from "@do-code/client/runs";
import { workplaceOf, type ThreadState, type ThreadSummary } from "@do-code/protocol";
import * as DateTime from "effect/DateTime";
import type {
  EnvironmentThreadShell,
  ThreadRunSummary,
  ThreadRuntimeSummary,
} from "~/model/state/shell";
import { formatSubagentDisplayTitle } from "~/model/state/subagentDisplay";
import type { ThreadId } from "@do-code/shared/types";

import { hasActionablePlan } from "./threadPlans";
import { rowModelOf, placeFieldsOf, viewerFieldsOf } from "./threadShell";
import type { TimelineAttempt } from "./session-logic";

const dt = (ms: number): DateTime.Utc => DateTime.makeUnsafe(ms);

/**
 * The latest moment anything in the thread says it changed: its summary's, and each of its rows'
 * (a message's time and end, a call's start and end, a steer, a request asked or answered).
 */
export function latestChangeOf(
  state: ThreadState,
  summary: ThreadSummary,
  runs: ThreadRuns,
): number {
  let latest = summary.updatedAt;
  const see = (ms: number | null | undefined) => {
    if (ms != null && ms > latest) latest = ms;
  };
  const lastTime = runs.times.at(-1) ?? summary.createdAt;
  state.messages.forEach((message, index) => {
    const at = runs.times[index]!;
    see(at);
    if (message.role !== "assistant") return;
    if (message.status !== "streaming") see(message.endedAt);
    for (const part of message.parts) {
      if (part.type !== "tool") continue;
      see(part.startedAt);
      see(part.endedAt);
    }
  });
  for (const queued of runs.pendingSteers) see(queued.createdAt || lastTime);
  for (const request of state.requests) see(request.createdAt);
  return latest;
}

/** The request the thread waits on a person for, as its row says it (none for a secret). */
function pendingKindOf(state: ThreadState): "user_input" | "approval" | null {
  const pending = state.requests
    .filter((request) => !isSecretRequest(request))
    .toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .at(-1);
  if (pending === undefined) return null;
  return credentialChoices(pending) !== undefined ||
    requestKindOf(pending.kind, pending.data) === "user_input"
    ? "user_input"
    : "approval";
}

/**
 * The open thread's row while the sidebar does not list it (a link opened before the rows came,
 * a thread archived while open): made from its summary and state as the sidebar's would be, with
 * the run and runtime the thread's own state says (threadStatus.ts).
 */
export function unlistedThreadShellOf(input: {
  readonly state: ThreadState;
  readonly summary: ThreadSummary;
  readonly runs: ThreadRuns;
  readonly latestUserMessage: HeardMessage | null;
  readonly latestRun: ThreadRunSummary | null;
  readonly runtime: ThreadRuntimeSummary | null;
  /** How many rows its timeline shows. */
  readonly itemCount: number;
}): EnvironmentThreadShell {
  const { state, summary, runs } = input;
  const parentId = summary.parentId as ThreadId | null;
  const title = summary.title.trim() === "" ? "New thread" : summary.title.trim();
  const pending = pendingKindOf(state);
  return {
    id: summary.id as ThreadId,
    title: parentId === null ? title : formatSubagentDisplayTitle(title),
    model: rowModelOf(summary.model, summary.thinking),
    interactionMode: summary.interactionMode ?? "default",
    // Where the thread works, as its resources say.
    ...placeFieldsOf(summary.id, workplaceOf(state.resources ?? [])),
    pullRequests: summary.facts?.pullRequests ?? [],
    lineage: {
      parentThreadId: parentId,
      relationshipToParent: parentId === null ? null : "subagent",
      rootThreadId: parentId ?? (summary.id as ThreadId),
    },
    latestRun: input.latestRun,
    runtime: input.runtime,
    latestUserMessageAt:
      input.latestUserMessage === null ? null : new Date(input.latestUserMessage.at).toISOString(),
    hasPendingApprovals: pending === "approval",
    hasPendingUserInput: pending === "user_input",
    hasActionableProposedPlan: hasActionablePlan(state),
    itemCount: input.itemCount,
    visibleItemCount: input.itemCount,
    createdAt: new Date(summary.createdAt).toISOString(),
    updatedAt: new Date(latestChangeOf(state, summary, runs)).toISOString(),
    ...viewerFieldsOf(summary),
    titleRegeneration: null,
  };
}

const unlistedThreadOfChat = new WeakMap<
  object,
  { readonly itemCount: number; readonly thread: EnvironmentThreadShell }
>();

/**
 * The open thread's row while the sidebar does not list it (`unlistedThreadShellOf`, as the view
 * draws it), once its state is held: the same one for each moment of the thread (its chat, from
 * state/threadViews.ts) and count of rows. The view starts its snooze clock again whenever the row
 * it draws changes, so a new one on each render had it render again until React gave up, once
 * the thread left the sidebar while open (archived from elsewhere).
 */
export function unlistedThreadOf(
  chat: {
    readonly state: ThreadState | undefined;
    readonly summary: ThreadSummary | undefined;
    readonly runs: ThreadRuns | undefined;
    readonly latestUserMessage: HeardMessage | null;
  },
  work: {
    readonly latestRun: ThreadRunSummary | null;
    readonly runtime: ThreadRuntimeSummary | null;
  },
  itemCount: number,
): EnvironmentThreadShell | null {
  const { state, summary, runs } = chat;
  if (state === undefined || summary === undefined || runs === undefined) return null;
  const held = unlistedThreadOfChat.get(chat);
  if (held !== undefined && held.itemCount === itemCount) return held.thread;
  const { latestRun, runtime } = work;
  const thread = unlistedThreadShellOf({
    state,
    summary,
    runs,
    latestUserMessage: chat.latestUserMessage,
    latestRun,
    runtime,
    itemCount,
  });
  unlistedThreadOfChat.set(chat, { itemCount, thread });
  return thread;
}

export const NO_ATTEMPTS: ReadonlyArray<TimelineAttempt> = [];

/**
 * The attempts of a thread's runs, which its timeline groups a run's work by: one for each run
 * that began (Do Code tries a run once), on the run's root node. Each is the one in `previous`
 * where it did not change, so that the rows that hold one keep theirs.
 */
export function threadAttemptsOf(
  runs: ThreadRuns | undefined,
  previous: ReadonlyArray<TimelineAttempt> = NO_ATTEMPTS,
): ReadonlyArray<TimelineAttempt> {
  if (runs === undefined) return NO_ATTEMPTS;
  const before = new Map(previous.map((attempt) => [attempt.id, attempt] as const));
  const next: TimelineAttempt[] = [];
  for (const run of runs.runs) {
    if (run.queued !== undefined) continue;
    const id = `attempt:${run.id}` as TimelineAttempt["id"];
    const completedAt = run.endedAt === undefined ? null : run.endedAt;
    const old = before.get(id);
    if (
      old !== undefined &&
      old.status === run.status &&
      (old.completedAt?.epochMilliseconds ?? null) === completedAt
    ) {
      next.push(old);
      continue;
    }
    next.push({
      id,
      runId: run.id,
      attemptOrdinal: 1,
      rootNodeId: `node:${run.id}`,
      status: run.status,
      completedAt: completedAt === null ? null : dt(completedAt),
    } as unknown as TimelineAttempt);
  }
  return next.length === previous.length &&
    next.every((attempt, index) => attempt === previous[index])
    ? previous
    : next;
}

const besideOfState = new WeakMap<ThreadState, Beside>();

/** What is beside the thread (`besideOf`), once for each moment of it. */
export function threadBesideOf(state: ThreadState): Beside {
  let beside = besideOfState.get(state);
  if (beside === undefined) {
    beside = besideOf(state);
    besideOfState.set(state, beside);
  }
  return beside;
}
