import { readWorkflowMetadata } from "./parser.js";
import type { WorkflowRunInspection, WorkflowService } from "./service.js";
import { truncateWithEllipsis } from "./text-measure.js";
import type {
  WorkflowCallView,
  WorkflowPhaseView,
  WorkflowRunView,
} from "./view-schema.js";

const MAX_FALLBACK_LABEL_WIDTH = 80;

function fallbackCallLabel(prompt: string, index: number): string {
  const normalized = prompt.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return `Agent ${index + 1}`;
  return truncateWithEllipsis(normalized, MAX_FALLBACK_LABEL_WIDTH);
}

function callView(
  call: WorkflowRunInspection["calls"][number],
): WorkflowCallView {
  return {
    id: call.id,
    index: call.callIndex,
    label: call.options.title ?? fallbackCallLabel(call.prompt, call.callIndex),
    phase: call.options.phase,
    status: call.status,
    provider: call.execution.provider,
    model: call.execution.model,
    reasoningLevel: call.execution.reasoningLevel,
    cached: call.source === "cached",
    childThreadId: call.childThreadId,
    providerRetryAttempts: call.providerRetryAttempts,
    repairAttempts: call.repairAttempts,
    error: call.error,
    createdAt: call.createdAt,
    startedAt: call.startedAt,
    finishedAt: call.finishedAt,
  };
}

export function buildWorkflowRunView(
  run: WorkflowRunInspection,
): WorkflowRunView {
  const metadata = readWorkflowMetadata(run.source);
  const calls = run.calls.map(callView);
  const declaredPhaseTitles = new Set(
    metadata.phases.map((phase) => phase.title),
  );
  const undeclaredPhaseTitles: string[] = [];
  const seenUndeclaredPhaseTitles = new Set<string>();
  for (const call of calls) {
    if (
      call.phase !== null &&
      !declaredPhaseTitles.has(call.phase) &&
      !seenUndeclaredPhaseTitles.has(call.phase)
    ) {
      seenUndeclaredPhaseTitles.add(call.phase);
      undeclaredPhaseTitles.push(call.phase);
    }
  }
  if (
    run.phase !== null &&
    !declaredPhaseTitles.has(run.phase) &&
    !seenUndeclaredPhaseTitles.has(run.phase)
  ) {
    undeclaredPhaseTitles.push(run.phase);
  }
  const phases: WorkflowPhaseView[] = [
    ...metadata.phases.map((phase) => ({
      title: phase.title,
      detail: phase.detail,
      calls: calls.filter((call) => call.phase === phase.title),
    })),
    ...undeclaredPhaseTitles.map((title) => ({
      title,
      detail: null,
      calls: calls.filter((call) => call.phase === title),
    })),
  ];

  return {
    id: run.id,
    name: run.name,
    description: metadata.description,
    status: run.status,
    currentPhase: run.phase,
    phases,
    unphasedCalls: calls.filter((call) => call.phase === null),
    resultAvailable: run.status === "succeeded" && run.resultJson !== null,
    error: run.error,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  };
}

export function workflowViews(service: WorkflowService) {
  function workflowForThread(threadId: string, runId: string | null) {
    const run =
      runId === null
        ? service.inspectLatestForThread(threadId)
        : service.inspect(runId);
    if (run === null) return null;
    if (run.originThreadId !== threadId) {
      throw new Error("This workflow run is not available in this thread");
    }
    return run;
  }

  return {
    active(threadId: string) {
      return {
        runs: service
          .inspectActiveForThread(threadId)
          .map(buildWorkflowRunView),
      };
    },
    view(threadId: string, { runId }: { runId: string | null }) {
      const run = workflowForThread(threadId, runId);
      return { run: run === null ? null : buildWorkflowRunView(run) };
    },
    async stop(threadId: string, { runId }: { runId: string }) {
      const run = workflowForThread(threadId, runId);
      if (run === null) throw new Error(`Unknown workflow run ${runId}`);
      const stopped = await service.stop(run.id);
      const latest = workflowForThread(threadId, run.id);
      if (latest === null) throw new Error(`Unknown workflow run ${runId}`);
      return { stopped, run: buildWorkflowRunView(latest) };
    },
  };
}
