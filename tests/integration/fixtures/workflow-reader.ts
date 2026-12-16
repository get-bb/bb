import { definePlugin } from "@get-bb/plugin/app";
import { WorkflowRuns } from "@bb/plugin-pilots/workflow-runs";

export default definePlugin({ inject: [WorkflowRuns], apply() {} });
