// agents: the opening of a sub-thread whose task is a workflow's script: its first message, drawn
// as the workflow's script under the sub-thread's title (WorkflowOpeningBlock), read from Agents'
// own `ThreadState` (DESIGN.md, "Translating a thread"). Agents' sub-threads have no workflow of
// their own (no phases, no member agents): only the script's first line says that it is one.
import { userMessageIdOf, type ThreadRuns } from "@bb-box/agents-client/runs";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";

import type { Subthread } from "./threadSubthreads";

/** A workflow's opening: the message that is its script, and what the thread that started it calls it. */
export interface WorkflowOpening {
  readonly messageId: string;
  readonly script: string;
  /** The sub-thread's title on the thread that started it; null until that thread is read. */
  readonly title: string | null;
}

// A workflow's script opens with its `meta` export, after any leading comments.
const WORKFLOW_SCRIPT_START =
  /^\s*(?:(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*)*export\s+const\s+meta\b/;

/**
 * The first message of a person's the thread's timeline says: one waiting in the queue (or left
 * it undelivered) first, then the thread's own, then a steer its run has not taken in yet.
 */
function firstSaid(
  state: ThreadState,
  runs: ThreadRuns,
): { readonly id: string; readonly text: string } | undefined {
  const queued = runs.runs.find(
    (run) => run.queued !== undefined && !runs.said.has(run.queued.id),
  )?.queued;
  if (queued !== undefined) return queued;
  const first = state.messages.find((message) => message.role === "user");
  if (first !== undefined)
    return {
      id: userMessageIdOf(first),
      text: first.parts
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n\n"),
    };
  return runs.pendingSteers[0];
}

/**
 * The thread that started this one, where this one opens with a workflow's script: what the
 * opening's title is read from. Null for any other thread, so that an ordinary sub-thread does
 * not follow the thread that started it.
 */
export function workflowOpeningParentId(
  summary: Pick<ThreadSummary, "parentId"> | undefined,
  state: ThreadState | undefined,
  runs: ThreadRuns | undefined,
): string | null {
  if (summary?.parentId == null || state === undefined || runs === undefined)
    return null;
  const first = firstSaid(state, runs);
  return first !== undefined && WORKFLOW_SCRIPT_START.test(first.text)
    ? summary.parentId
    : null;
}

/** The opening of a sub-thread whose first message is a workflow's script, else null. */
export function workflowOpeningOf(
  summary: Pick<ThreadSummary, "id" | "parentId"> | undefined,
  state: ThreadState | undefined,
  runs: ThreadRuns | undefined,
  parentSubthreads: ReadonlyArray<Subthread>,
): WorkflowOpening | null {
  if (workflowOpeningParentId(summary, state, runs) === null) return null;
  const first = firstSaid(state!, runs!)!;
  const started = parentSubthreads.find(
    (one) => one.childThreadId === summary!.id,
  );
  return {
    messageId: first.id,
    script: first.text,
    title: started?.title ?? null,
  };
}
