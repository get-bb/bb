import { withinDeadline } from "./deadline.js";
import * as v from "valibot";
import { definePlugin } from "@get-bb/plugin/server";
import type { ServiceClient } from "@get-bb/plugin";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";
import { workflowPlugin } from "../../../plugins/workflows/src/server.js";
import type { ReadDecision } from "../../../plugins/workflows/src/retry-handoff.js";

export function createWorkflows() {
  let active: AbortSignal | undefined;
  let binding:
    | { client: ServiceClient<typeof RetryDecisions>; signal: AbortSignal }
    | undefined;
  const readDecision: ReadDecision = async (threadId) => {
    if (!active) throw Error("Workflow decisions have not started");
    active.throwIfAborted();
    if (!binding) return "absent";
    const { client, signal } = binding;
    signal.throwIfAborted();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const result = await withinDeadline(deadline, () => client.get(threadId));
    return v.parse(RetryDecisions.members.get.output, result);
  };
  const preview = workflowPlugin(readDecision);
  const service = definePlugin({
    optional: [RetryDecisions],
    apply(ctx) {
      active = ctx.signal;
      ctx.inject([RetryDecisions], (child) => {
        binding = {
          client: child.providerRetryDecisions,
          signal: child.signal,
        };
        return () => {
          binding = undefined;
        };
      });
    },
  });
  return { preview, service, readDecision };
}
