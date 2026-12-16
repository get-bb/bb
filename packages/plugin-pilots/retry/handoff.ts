import { definePlugin } from "@get-bb/plugin/server";
import { Threads } from "@get-bb/plugin/threads";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";
import { createReader } from "./reader.js";
import {
  checkRetryHandoff,
  awaitRetryHandoff,
  type HandoffInput,
  type RetryHandoff,
} from "../../../plugins/workflows/src/handoff-policy.js";
import { settings } from "./settings.js";
import {
  validateWorkflowSettings,
  type WorkflowSettings,
} from "../../../plugins/workflows/src/settings.js";

export interface WorkflowHandoff {
  read(args: HandoffInput): Promise<RetryHandoff>;
  wait(threadId: string, signal: AbortSignal): Promise<RetryHandoff>;
}
export function workflowHandoff(
  start: (
    handoff: WorkflowHandoff,
    settings: () => WorkflowSettings,
  ) => void | (() => void),
) {
  return definePlugin({
    settings,
    inject: [Threads],
    optional: [RetryDecisions],
    apply(ctx) {
      const { bind, readDecision } = createReader();
      bind(ctx);
      const read = (args: HandoffInput) =>
        checkRetryHandoff(ctx.threads, readDecision, args);
      ctx.effect(() =>
        start(
          {
            read,
            wait: (threadId, signal) =>
              awaitRetryHandoff(
                threadId,
                AbortSignal.any([ctx.signal, signal]),
                read,
                ctx.log.warn,
              ),
          },
          () => validateWorkflowSettings(ctx.settings),
        ),
      );
    },
  });
}
