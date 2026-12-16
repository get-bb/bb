import {
  type Db,
  createRun,
  claimQueuedRun,
  recoverInterruptedRuns,
  cancelRun,
  getRunRequired,
} from "../../../plugins/workflows/src/data.js";
import { DEFAULT_WORKFLOW_SETTINGS } from "../../../plugins/workflows/src/settings.js";

function store(db: Db) {
  return {
    create: () =>
      createRun(db, {
        projectId: "project",
        originThreadId: "origin",
        environmentId: "folder",
        originProvider: "fake",
        originModel: "test",
        originReasoningLevel: "medium",
        originPermissionMode: "full",
        name: "sweep",
        source: "return null",
        sourceHash: "hash",
        argsJson: "null",
        settingsJson: JSON.stringify(DEFAULT_WORKFLOW_SETTINGS),
        resumedFromRunId: null,
      }),
    claim: () => claimQueuedRun(db, 1),
    recover: () => recoverInterruptedRuns(db),
    read: (id: string) => getRunRequired(db, id),
    cancel: (id: string) => cancelRun(db, id),
  };
}
export type WorkflowStore = ReturnType<typeof store>;
export function observeStore(db: Db) {
  const observe: unknown = Reflect.get(globalThis, "__bbTestWorkflowStore");
  if (typeof observe === "function") observe(store(db));
}
