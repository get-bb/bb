import { defineService, state, remote } from "@get-bb/plugin-sdk/next";
import { z } from "zod";
import { workflowRunViewSchema } from "./view-schema.js";
export type {
  WorkflowCallView,
  WorkflowPhaseView,
  WorkflowRunView,
} from "./view-schema.js";

const runLookupInputSchema = z
  .object({
    threadId: z.string().trim().min(1),
    runId: z.string().trim().min(1).nullable(),
  })
  .strict();

const threadLookupInputSchema = z
  .object({ threadId: z.string().trim().min(1) })
  .strict();

const legacyGroup = { name: "runs", by: "threadId" } as const;
export const workflows = defineService(":workflows", {
  active: state({
    method: "workflowActiveRuns",
    legacyGroup,
    input: threadLookupInputSchema,
    output: z.object({ runs: z.array(workflowRunViewSchema) }).strict(),
  }),
  view: state({
    method: "workflowRunView",
    legacyGroup,
    input: runLookupInputSchema,
    output: z.object({ run: workflowRunViewSchema.nullable() }).strict(),
  }),
  stop: remote({
    method: "workflowStopRun",
    input: z
      .object({
        threadId: z.string().trim().min(1),
        runId: z.string().trim().min(1),
      })
      .strict(),
    output: z
      .object({ stopped: z.boolean(), run: workflowRunViewSchema })
      .strict(),
  }),
});
