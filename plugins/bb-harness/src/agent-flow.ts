import { contentText } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  GenerationTask,
  LiveDoc,
  defineDoc,
  defineTask,
  hook,
  hookTask,
  type ConversationId,
  type Extension,
  type RunSummary,
  type SubmissionId,
} from "@earendil-works/pi-durable";
import { z } from "zod";
import type { AgentFlow } from "../agent-flow-contract.js";

const budget = defineDoc<{
  input: SubmissionId | null;
  used: number;
  limit: number;
}>({
  kind: "bb.agent-flow.budget",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ input: null, used: 0, limit: 0 }),
  checkpointWhen: () => true,
});

const decision = z
  .strictObject({ continue: z.string().regex(/\S/u) })
  .optional();

export function agentFlow(
  flow: AgentFlow,
  scoped: <T>(
    id: ConversationId,
    fn: (thread: string) => T | Promise<T>,
  ) => Promise<T>,
  signal: AbortSignal,
): Extension {
  const { onYield, afterRun } = flow;
  const limit = onYield
    ? z.int().min(1).max(32).parse(flow.maxContinuations)
    : 0;

  const task = defineTask<
    | { kind: "yield"; first: SubmissionId; used: number; limit: number }
    | { kind: "afterRun"; run: RunSummary },
    { phase: "invoke" },
    { continue: string } | null
  >({
    name: "bb.agent-flow.invoke",
    version: 1,
    initial: () => ({ phase: "invoke" }),
    phases: {
      async invoke({ input }, runtime, context) {
        const { conversationId, taskId } = runtime;
        const callSignal = AbortSignal.any([signal, runtime.signal]);
        const answer =
          input.kind === "afterRun"
            ? input.run.answer
            : (await runtime.snapshot(LiveDoc, conversationId, context))?.run
                ?.yield?.answer;
        if (answer === undefined) throw new Error("Missing agent flow answer");
        const entry = await runtime.entry(AssistantEntry, answer, context);
        const message = entry?.model?.[0];
        if (message?.role !== "assistant") {
          throw new Error("Missing agent response");
        }
        const result = await scoped(conversationId, async (threadId) => {
          callSignal.throwIfAborted();
          const info = {
            key: `${threadId}:agent-flow:${taskId}`,
            text: contentText(message.content),
            signal: callSignal,
          };
          if (input.kind === "afterRun") {
            await afterRun?.(threadId, { ...info, reason: input.run.reason });
            return null;
          }
          const maxContinuations = Math.min(input.limit, limit);
          if (!onYield || input.used >= maxContinuations) return null;
          const response = await onYield(threadId, {
            ...info,
            continuations: input.used,
            maxContinuations,
          });
          return decision.parse(response) ?? null;
        });
        callSignal.throwIfAborted();
        await runtime.commit(async (tx) => {
          if (result && input.kind === "yield") {
            const counter = await tx.doc(budget, conversationId);
            counter.input = input.first;
            counter.used = input.used + 1;
            counter.limit = Math.min(input.limit, limit);
          }
          return {
            status: "terminal",
            outcome: { status: "completed", result },
          };
        }, context);
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context,
      ),
  });

  return {
    name: "bb.agent-flow",
    tasks: [task],
    hooks: [
      hook(GenerationTask, {
        ...(onYield && {
          async onYield(_answer, api, context) {
            const [live, previous] = await Promise.all([
              api.snapshot(LiveDoc, api.conversationId, context),
              api.snapshot(budget, api.conversationId, context),
            ]);
            const first = live?.run?.inputs[0];
            if (first === undefined) return;
            const current = previous?.input === first ? previous : undefined;
            const used = current?.used ?? 0;
            const runLimit = Math.min(limit, current?.limit ?? limit);
            if (used >= runLimit) return;
            return {
              kind: "tasks",
              tasks: [
                hookTask(task, {
                  kind: "yield",
                  first,
                  used,
                  limit: runLimit,
                }),
              ],
            };
          },
        }),
        ...(afterRun && {
          afterRun: (run) => ({
            tasks: [hookTask(task, { kind: "afterRun", run })],
          }),
        }),
      }),
    ],
  };
}
