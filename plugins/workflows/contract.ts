import { defineService, method, state } from "@get-bb/plugin";
import { z } from "zod";

const workflowRunStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);

const workflowCallViewSchema = z
  .object({
    id: z.string(),
    index: z.number().int().nonnegative(),
    label: z.string(),
    phase: z.string().nullable(),
    status: workflowRunStatusSchema,
    provider: z.string(),
    model: z.string(),
    reasoningLevel: z.string(),
    cached: z.boolean(),
    childThreadId: z.string().nullable(),
    providerRetryAttempts: z.number().int().nonnegative(),
    repairAttempts: z.number().int().nonnegative(),
    error: z.string().nullable(),
    createdAt: z.number(),
    startedAt: z.number().nullable(),
    finishedAt: z.number().nullable(),
  })
  .strict();

const workflowPhaseViewSchema = z
  .object({
    title: z.string(),
    detail: z.string().nullable(),
    calls: z.array(workflowCallViewSchema),
  })
  .strict();

const workflowRunViewSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    status: workflowRunStatusSchema,
    currentPhase: z.string().nullable(),
    phases: z.array(workflowPhaseViewSchema),
    unphasedCalls: z.array(workflowCallViewSchema),
    resultAvailable: z.boolean(),
    error: z.string().nullable(),
    createdAt: z.number(),
    startedAt: z.number().nullable(),
    finishedAt: z.number().nullable(),
  })
  .strict();

const threadId = z.string().trim().min(1);
const runId = z.string().trim().min(1);

export const threadRunsTag = (threadId: string) => `runs:${threadId}`;
const tags = ({ id }: { id: string }) => [threadRunsTag(id)];

export const Workflows = defineService("workflows", {
  active: state({
    description: "The runs a thread started that have not finished.",
    id: threadId,
    access: { thread: "viewer" },
    output: z.object({ runs: z.array(workflowRunViewSchema) }).strict(),
    tags,
    alias: { method: "workflowActiveRuns", id: "threadId" },
  }),
  view: state({
    description:
      "One run of a thread with its phases and agent calls. A null runId means the latest run.",
    id: threadId,
    access: { thread: "viewer" },
    input: z.object({ runId: runId.nullable() }).strict(),
    output: z.object({ run: workflowRunViewSchema.nullable() }).strict(),
    tags,
    alias: { method: "workflowRunView", id: "threadId" },
  }),
  stop: method({
    description: "Stop a run and the agents it is waiting for.",
    id: threadId,
    access: { thread: "editor" },
    input: z.object({ runId }).strict(),
    output: z
      .object({ stopped: z.boolean(), run: workflowRunViewSchema })
      .strict(),
    alias: { method: "workflowStopRun", id: "threadId" },
  }),
});

export type WorkflowCallView = z.infer<typeof workflowCallViewSchema>;
export type WorkflowPhaseView = z.infer<typeof workflowPhaseViewSchema>;
export type WorkflowRunView = z.infer<typeof workflowRunViewSchema>;
