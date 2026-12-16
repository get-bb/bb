import {
  INTEGER_FIELDS,
  WORKFLOW_SETTING_DESCRIPTORS,
} from "../../../plugins/workflows/src/settings.js";

function field(key: keyof typeof INTEGER_FIELDS) {
  const {
    label,
    description,
    default: value,
  } = WORKFLOW_SETTING_DESCRIPTORS[key];
  const { minimum: min, maximum: max } = INTEGER_FIELDS[key];
  return {
    type: "number",
    label,
    description,
    default: value,
    integer: { min, max },
  } as const;
}
export const settings = {
  maxActiveRuns: field("maxActiveRuns"),
  maxConcurrentAgents: field("maxConcurrentAgents"),
  maxAgentCalls: field("maxAgentCalls"),
  totalRunTimeoutMs: field("totalRunTimeoutMs"),
  retentionDays: field("retentionDays"),
  maxNotificationBytes: field("maxNotificationBytes"),
} satisfies Record<keyof typeof INTEGER_FIELDS, ReturnType<typeof field>>;
