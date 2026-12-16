import { defineService, state, method } from "@get-bb/plugin";
import { ThreadView } from "@get-bb/plugin/thread-view";
import { z } from "zod";
import { workflowRunViewSchema as run } from "../../../plugins/workflows/src/view-schema.js";

const id = z.string().trim().min(1);
export const WorkflowRuns = defineService("workflows/runs", {
  active: state({ id, output: z.strictObject({ runs: z.array(run) }) }),
  view: state({
    id,
    input: z.strictObject({ runId: id.nullable() }),
    output: z.strictObject({ run: run.nullable() }),
  }),
  stop: method({
    id,
    input: z.strictObject({ runId: id }),
    output: z.strictObject({ stopped: z.boolean(), run }),
  }),
});

export const appServices = { inject: [ThreadView, WorkflowRuns] } as const;
