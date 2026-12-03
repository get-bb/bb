import { z } from "zod";

export const CLAUDE_PLUGIN_ID = "provider-claude-code";
export const CLAUDE_PLAN_MODE_EXTENSION_KIND =
  `${CLAUDE_PLUGIN_ID}/plan-mode` as const;

export const claudePlanModeSchema = z.object({
  active: z.boolean(),
});
export type ClaudePlanMode = z.infer<typeof claudePlanModeSchema>;

export const claudePlanModeStateSchema = z.union([
  claudePlanModeSchema,
  z.null(),
]);
export type ClaudePlanModeState = z.infer<typeof claudePlanModeStateSchema>;

export const claudeExtensionKinds = {
  "plan-mode": {
    state: claudePlanModeStateSchema,
  },
} as const;
