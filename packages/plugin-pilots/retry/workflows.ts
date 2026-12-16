import { definePlugin } from "@get-bb/plugin/server";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";
import { workflowPlugin } from "../../../plugins/workflows/src/server.js";
import { createReader } from "./reader.js";

export function createWorkflows() {
  const { bind, readDecision } = createReader();
  const preview = workflowPlugin(readDecision);
  const service = definePlugin({ optional: [RetryDecisions], apply: bind });
  return { preview, service, readDecision };
}
