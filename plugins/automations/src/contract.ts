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
// Each call sees what its caller can see: access.ts has the rules.
export const Automations = defineService(
  "automations",
  {
    overview: method({
      access: "everyone",
      alias: "automations_overview",
      output: automationsOverviewResponseSchema,
    }),
    list: method({
      access: "everyone",
      alias: "automations_list",
      input: listAutomationsInputSchema,
      output: automationListResponseSchema,
    }),
    get: method({
      access: "everyone",
      alias: "automations_get",
      input: projectAutomationInputSchema,
      output: automationDetailReadResultSchema,
    }),
    create: method({
      access: "everyone",
      alias: "automations_create",
      input: createAutomationInputSchema,
      output: automationDetailResponseSchema,
    }),
    update: method({
      access: "everyone",
      alias: "automations_update",
      input: updateAutomationInputSchema,
      output: automationDetailResponseSchema,
    }),
    delete: method({
      access: "everyone",
      alias: "automations_delete",
      input: projectAutomationInputSchema,
      output: v.strictObject({ ok: v.literal(true) }),
    }),
    pause: method({
      access: "everyone",
      alias: "automations_pause",
      input: projectAutomationInputSchema,
      output: automationResponseSchema,
    }),
    resume: method({
      access: "everyone",
      alias: "automations_resume",
      input: projectAutomationInputSchema,
      output: automationResponseSchema,
    }),
    run: method({
      access: "everyone",
      alias: "automations_run",
      input: runAutomationInputSchema,
      output: automationRunRpcResponseSchema,
    }),
    runs: method({
      access: "everyone",
      alias: "automations_runs",
      input: automationRunsInputSchema,
      output: automationRunListResponseSchema,
    }),
    changed: event(change, {
      alias: "automations",
      access: { project: "viewer" },
    }),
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
