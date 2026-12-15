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
import { defineService, remote } from "@get-bb/plugin-sdk/next";
const change = v.object({
  projectId: v.string(),
  kind: v.picklist(["automations-changed", "automation-runs-changed"]),
});
export type AutomationChange = v.InferOutput<typeof change>;
export const automations = defineService(
  ":automations",
  {
    overview: remote({
      method: "automations_overview",
      input: v.null(),
      output: automationsOverviewResponseSchema,
    }),
    list: remote({
      method: "automations_list",
      input: listAutomationsInputSchema,
      output: automationListResponseSchema,
    }),
    get: remote({
      method: "automations_get",
      input: projectAutomationInputSchema,
      output: automationDetailReadResultSchema,
    }),
    create: remote({
      method: "automations_create",
      input: createAutomationInputSchema,
      output: automationDetailResponseSchema,
    }),
    update: remote({
      method: "automations_update",
      input: updateAutomationInputSchema,
      output: automationDetailResponseSchema,
    }),
    delete: remote({
      method: "automations_delete",
      input: projectAutomationInputSchema,
      output: v.strictObject({ ok: v.literal(true) }),
    }),
    pause: remote({
      method: "automations_pause",
      input: projectAutomationInputSchema,
      output: automationResponseSchema,
    }),
    resume: remote({
      method: "automations_resume",
      input: projectAutomationInputSchema,
      output: automationResponseSchema,
    }),
    run: remote({
      method: "automations_run",
      input: runAutomationInputSchema,
      output: automationRunRpcResponseSchema,
    }),
    runs: remote({
      method: "automations_runs",
      input: automationRunsInputSchema,
      output: automationRunListResponseSchema,
    }),
  },
  { events: { changed: change }, channels: { changed: "automations" } },
);
