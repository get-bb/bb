import { workflowHandoff } from "@bb/plugin-pilots/workflow-handoff";
import { observeStore } from "./workflow-store.js";

export default workflowHandoff((handoff, settings, db) => {
  observeStore(db);
  const start: unknown = Reflect.get(globalThis, "__bbTestWorkflowHandoff");
  if (typeof start !== "function") throw Error("Missing test observer");
  return start(handoff, settings);
});
