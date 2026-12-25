import {
  automationDetailReadResultSchema,
  automationDetailResponseSchema,
  automationListResponseSchema,
  automationResponseSchema,
  automationRunListResponseSchema,
  automationRunRpcResponseSchema,
  automationRunsInputSchema,
  automationsOverviewResponseSchema,
  createAutomationInputSchema,
  listAutomationsInputSchema,
  projectAutomationInputSchema,
  runAutomationInputSchema,
  updateAutomationInputSchema,
} from "./schemas.js";
import * as v from "valibot";
import { defineService, event, method } from "@get-bb/plugin";
const change = v.object({
  projectId: v.string(),
  kind: v.picklist(["automations-changed", "automation-runs-changed"]),
});
export type AutomationChange = v.InferOutput<typeof change>;
export const Automations = defineService(
  "automations",
  {
    overview: method({
      alias: "automations_overview",
      output: automationsOverviewResponseSchema,
    }),
    list: method({
      alias: "automations_list",
      input: listAutomationsInputSchema,
      output: automationListResponseSchema,
    }),
    get: method({
      alias: "automations_get",
      input: projectAutomationInputSchema,
      output: automationDetailReadResultSchema,
    }),
    create: method({
      alias: "automations_create",
      input: createAutomationInputSchema,
      output: automationDetailResponseSchema,
    }),
    update: method({
      alias: "automations_update",
      input: updateAutomationInputSchema,
      output: automationDetailResponseSchema,
    }),
    delete: method({
      alias: "automations_delete",
      input: projectAutomationInputSchema,
      output: v.strictObject({ ok: v.literal(true) }),
    }),
    pause: method({
      alias: "automations_pause",
      input: projectAutomationInputSchema,
      output: automationResponseSchema,
    }),
    resume: method({
      alias: "automations_resume",
      input: projectAutomationInputSchema,
      output: automationResponseSchema,
    }),
    run: method({
      alias: "automations_run",
      input: runAutomationInputSchema,
      output: automationRunRpcResponseSchema,
    }),
    runs: method({
      alias: "automations_runs",
      input: automationRunsInputSchema,
      output: automationRunListResponseSchema,
    }),
    changed: event(change, { alias: "automations" }),
  },
  {
    formerly: {
      "automations:automations": {
        overview: "overview",
        list: "list",
        get: "get",
        create: "create",
        update: "update",
        delete: "delete",
        pause: "pause",
        resume: "resume",
        run: "run",
        runs: "runs",
      },
    },
  },
);
