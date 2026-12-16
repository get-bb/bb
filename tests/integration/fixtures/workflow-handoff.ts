import { workflowHandoff } from "@bb/plugin-pilots/workflow-handoff";

export default workflowHandoff((handoff, settings) => {
  const start: unknown = Reflect.get(globalThis, "__bbTestWorkflowHandoff");
  if (typeof start !== "function") throw Error("Missing test observer");
  return start(handoff, settings);
});
