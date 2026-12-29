import type { TimelineWorkflowWorkRow } from "@bb/server-contract";

export function workflowRow(
  row: Partial<TimelineWorkflowWorkRow> = {},
): TimelineWorkflowWorkRow {
  const id = row.id ?? "row-workflow";
  return {
    id,
    threadId: "thr_test",
    turnId: "turn_test",
    sourceSeqStart: 1,
    sourceSeqEnd: 1,
    startedAt: 1,
    createdAt: 1,
    kind: "work",
    workKind: "workflow",
    status: "pending",
    itemId: id,
    taskType: "local_workflow",
    workflowName: "fixture-workflow",
    description: "Fixture workflow",
    model: null,
    taskStatus: "running",
    stoppable: false,
    summary: null,
    error: null,
    usage: null,
    script: null,
    workflow: null,
    completedAt: null,
    ...row,
  };
}

export function backgroundCommandRow(
  row: Partial<TimelineWorkflowWorkRow> = {},
): TimelineWorkflowWorkRow {
  return workflowRow({
    description: "Count ticks from 1 to 6 with 1 second delays",
    workflowName: null,
    status: "completed",
    taskStatus: "completed",
    ...row,
    taskType: "local_bash",
  });
}

export function backgroundScriptRow(
  row: Partial<TimelineWorkflowWorkRow> = {},
): TimelineWorkflowWorkRow {
  return workflowRow({
    description: "Running the integration suite",
    workflowName: null,
    status: "completed",
    taskStatus: "completed",
    script: {
      jobId: "j_42",
      startedAt: null,
      currentCall: null,
      lastNotice: null,
      outputTail: null,
      outputBytes: 0,
      result: null,
    },
    ...row,
    taskType: "local_script",
  });
}
