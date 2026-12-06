import { LOCAL_SCRIPT_TASK_TYPE } from "@get-bb/plugin-sdk/provider-bridge";
import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import type { JobView, ScriptJobStatus } from "./script-jobs.js";
import { toolKey } from "./translate.js";

type DeltaOf<K extends ThreadDelta["kind"]> = Extract<ThreadDelta, { kind: K }>;
type TaskShape = Extract<
  DeltaOf<"item.close">["item"],
  { type: "backgroundTask" }
>;

export const UNNAMED_JOB = "Script";

const TASK_STATUS = {
  running: "running",
  succeeded: "completed",
  failed: "failed",
  timed_out: "failed",
  lost: "failed",
  stopped: "stopped",
} as const satisfies Record<ScriptJobStatus, TaskShape["taskStatus"]>;

const ITEM_STATUS = {
  running: "pending",
  succeeded: "completed",
  failed: "failed",
  timed_out: "failed",
  lost: "failed",
  stopped: "interrupted",
} as const satisfies Record<ScriptJobStatus, TaskShape["status"]>;

const ENDED: Partial<Record<ScriptJobStatus, string>> = {
  timed_out: "Stopped at its time limit",
  lost: "Lost when bb restarted",
};

const SCRIPT_ERROR = "Script error:\n";

function failureOf(result: string): string {
  const at = result.indexOf(SCRIPT_ERROR);
  const said = at === -1 ? result : result.slice(at + SCRIPT_ERROR.length);
  return said.trim().split("\n", 1)[0] ?? "";
}

export function jobViewDeltas(view: JobView, opening: boolean): ThreadDelta[] {
  const key = {
    providerItemId: `job:${view.id}`,
    parentRef: toolKey(view.callId),
  };
  const running = view.status === "running";
  const failure = ENDED[view.status] ?? failureOf(view.result ?? "");
  const item: TaskShape = {
    type: "backgroundTask",
    familyId: view.id,
    taskType: LOCAL_SCRIPT_TASK_TYPE,
    description: view.description ?? UNNAMED_JOB,
    status: ITEM_STATUS[view.status],
    taskStatus: TASK_STATUS[view.status],
    skipTranscript: false,
    ...(running ? { stoppable: true as const } : {}),
    ...(ITEM_STATUS[view.status] === "failed" && failure !== ""
      ? { error: failure }
      : {}),
    script: {
      jobId: view.id,
      startedAt: view.startedAt,
      outputBytes: view.outputBytes,
      ...(view.currentCall === null ? {} : { currentCall: view.currentCall }),
      ...(view.lastNotice === null ? {} : { lastNotice: view.lastNotice }),
      ...(view.outputTail === "" ? {} : { outputTail: view.outputTail }),
      ...(view.result === null ? {} : { result: view.result }),
    },
  };
  if (!running) {
    return [{ kind: "item.close", key, status: item.status, item }];
  }
  return opening
    ? [{ kind: "item.open", key, item, attach: "currentOrLast" }]
    : [{ kind: "item.progress", key, snapshot: item, flush: true }];
}
