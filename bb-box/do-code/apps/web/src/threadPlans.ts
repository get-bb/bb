// do-code: a thread's plans as its views draw them, read from Do Code's own `ThreadState`
// (`plans`, and the messages whose tool calls wrote them): the to-do strip over the composer and
// the latest proposed plan. Each plan belongs to the run of the message that wrote it
// (`@do-code/client`'s `runsOf`). See DESIGN.md, "Translating a thread".
import { runsOf } from "@do-code/client/runs";
import type { Plan, ThreadState } from "@do-code/protocol";
import type { PlanId, RunId } from "@do-code/shared/types";

import type { ActivePlanState, LatestProposedPlanState } from "./session-logic";

/** What a run is named by: the thread's own time, and the ids its messages are known by. */
type Chat = { readonly createdAt: number; readonly idOf?: (messageId: string) => string };

type Placed = {
  readonly plan: Plan;
  readonly runId: RunId | null;
  readonly ordinal: number;
  readonly time: number;
};

/**
 * Where each plan was written: the run of the message whose `plan` or `todo` call wrote it, that
 * run's place among the runs, and when the call ended (else when its message did).
 */
function placedPlans(state: ThreadState, chat: Chat): Placed[] {
  const plans = state.plans ?? [];
  if (plans.length === 0) return [];
  const { runs, runOf, times } = runsOf(state, chat);
  const ordinals = new Map(runs.map((run, index) => [run.id, index + 1] as const));
  const byCall = new Map<string, { runId: RunId | null; time: number }>();
  state.messages.forEach((message, index) => {
    const at = times[index]!;
    const end = message.status === "streaming" ? undefined : (message.endedAt ?? at);
    for (const part of message.parts) {
      if (part.type !== "tool" || (part.name !== "plan" && part.name !== "todo")) continue;
      byCall.set(part.toolCallId, {
        runId: (runOf[index]?.id ?? null) as RunId | null,
        time: part.endedAt ?? end ?? at,
      });
    }
  });
  return plans.map((plan) => {
    const found = byCall.get(plan.toolCallId);
    const runId = found?.runId ?? null;
    return {
      plan,
      runId,
      ordinal: runId === null ? -1 : (ordinals.get(runId) ?? -1),
      time: found?.time ?? plan.createdAt,
    };
  });
}

/** The to-do list of the run at work, else the latest one; null where it has no steps. */
export function activePlanOf(
  state: ThreadState | undefined,
  chat: Chat,
  latestRunId: RunId | undefined,
): ActivePlanState | null {
  if (state === undefined) return null;
  const todos = placedPlans(state, chat).filter(
    (one) => one.plan.kind === "todo" && one.plan.status !== "superseded",
  );
  const chosen =
    todos.findLast((one) => one.runId === latestRunId) ??
    todos.reduce<Placed | null>(
      (latest, one) => (latest === null || one.ordinal >= latest.ordinal ? one : latest),
      null,
    );
  if (chosen === null || chosen.plan.kind !== "todo" || chosen.plan.steps.length === 0) return null;
  return {
    createdAt: new Date(chosen.time).toISOString(),
    runId: chosen.runId,
    explanation: chosen.plan.explanation ?? null,
    steps: chosen.plan.steps.map(({ text, status }) => ({
      step: text,
      status: status === "running" ? "inProgress" : status,
    })),
  };
}

/** The steps over the composer: the to-do list of the run at work, while it works. */
export function composerTasksPlanOf(
  plan: ActivePlanState | null,
  activeRunId: RunId | null,
  activeRunSettled: boolean,
): ActivePlanState | null {
  return plan !== null && activeRunId !== null && !activeRunSettled && plan.runId === activeRunId
    ? plan
    : null;
}

/** The latest proposed plan, of the latest run where it has one. */
export function latestProposedPlanOf(
  state: ThreadState | undefined,
  chat: Chat,
  latestRunId: RunId | string | null | undefined,
): LatestProposedPlanState | null {
  if (state === undefined) return null;
  const proposed = placedPlans(state, chat).filter((one) => one.plan.kind === "proposed");
  const candidates = latestRunId ? proposed.filter((one) => one.runId === latestRunId) : proposed;
  const chosen = [...(candidates.length > 0 ? candidates : proposed)]
    .toSorted(
      (left, right) =>
        new Date(left.time).toISOString().localeCompare(new Date(right.time).toISOString()) ||
        left.plan.id.localeCompare(right.plan.id),
    )
    .at(-1);
  if (chosen === undefined || chosen.plan.kind !== "proposed") return null;
  const at = new Date(chosen.time).toISOString();
  return {
    id: chosen.plan.id as PlanId,
    createdAt: at,
    updatedAt: at,
    runId: chosen.runId,
    planMarkdown: chosen.plan.markdown,
    status: chosen.plan.status,
  };
}

/** Whether a thread has a proposed plan that waits to be carried out. */
export const hasActionablePlan = (state: ThreadState | undefined): boolean =>
  (state?.plans ?? []).some((plan) => plan.kind === "proposed" && plan.status === "active");
