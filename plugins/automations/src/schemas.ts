import * as v from "valibot";
import {
  AUTOMATION_IDEMPOTENCY_KEY_MAX_LENGTH,
  AUTOMATION_NAME_MAX_LENGTH,
  AUTOMATION_RUNS_LIMIT_DEFAULT,
  AUTOMATION_RUNS_LIMIT_MAX,
  AUTOMATION_SCRIPT_FILE_MAX_LENGTH,
  AUTOMATION_SCRIPT_MAX_LENGTH,
  AUTOMATION_SCRIPT_TIMEOUT_DEFAULT_MS,
  AUTOMATION_SCRIPT_TIMEOUT_MAX_MS,
  AUTOMATION_SCRIPT_WORKING_DIRECTORY_MAX_LENGTH,
  isPrintableWorkingDirectoryPath,
  SCHEDULE_CRON_MAX_LENGTH,
  SCHEDULE_TIMEZONE_MAX_LENGTH,
} from "./limits.js";

export {
  AUTOMATION_RUNS_LIMIT_MAX,
  AUTOMATION_SCRIPT_TIMEOUT_MAX_MS,
} from "./limits.js";

const integer = v.pipe(v.number(), v.safeInteger());
const nonempty = v.pipe(v.string(), v.minLength(1));
export const permissionModeSchema = v.picklist([
  "accept-edits",
  "auto",
  "full",
]);
export type PermissionMode = v.InferOutput<typeof permissionModeSchema>;
export const reasoningLevelSchema = nonempty;
export type ReasoningLevel = v.InferOutput<typeof reasoningLevelSchema>;
export const serviceTierSchema = nonempty;
export type ServiceTier = v.InferOutput<typeof serviceTierSchema>;

export const unmanagedBranchSpecSchema = v.variant("kind", [
  v.strictObject({ kind: v.literal("existing"), name: nonempty }),
  v.strictObject({ kind: v.literal("new"), baseBranch: nonempty }),
]);

export const workspaceArgsSchema = v.variant("type", [
  v.strictObject({
    type: v.literal("unmanaged"),
    path: v.nullable(nonempty),
    branch: v.optional(unmanagedBranchSpecSchema),
  }),
  v.strictObject({
    type: v.literal("managed-worktree"),
    baseBranch: v.variant("kind", [
      v.strictObject({ kind: v.literal("named"), name: nonempty }),
      v.strictObject({ kind: v.literal("default") }),
    ]),
  }),
  v.strictObject({ type: v.literal("personal") }),
]);

export const reuseEnvironmentSchema = v.strictObject({
  type: v.literal("reuse"),
  environmentId: nonempty,
});

export const hostEnvironmentSchema = v.pipe(
  v.strictObject({
    type: v.literal("host"),
    hostId: v.optional(nonempty),
    workspace: workspaceArgsSchema,
  }),
  v.forward(
    v.check(
      (value) =>
        value.workspace.type === "personal" || value.hostId !== undefined,
      "hostId is required unless workspace.type is personal",
    ),
    ["hostId"],
  ),
);

export const projectDefaultEnvironmentSchema = v.strictObject({
  type: v.literal("project-default"),
});

export const agentEnvironmentSchema = v.variant("type", [
  reuseEnvironmentSchema,
  hostEnvironmentSchema,
  projectDefaultEnvironmentSchema,
]);
export type AgentEnvironment = v.InferOutput<typeof agentEnvironmentSchema>;

export const automationOriginSchema = v.picklist(["human", "app", "agent"]);
export type AutomationOrigin = v.InferOutput<typeof automationOriginSchema>;
export const automationRunModeSchema = v.picklist(["agent", "script"]);
export type AutomationRunMode = v.InferOutput<typeof automationRunModeSchema>;
export const automationRunStatusSchema = v.picklist([
  "running",
  "succeeded",
  "failed",
  "skipped",
]);
export type AutomationRunStatus = v.InferOutput<
  typeof automationRunStatusSchema
>;
export const automationRunTriggerSchema = v.picklist(["schedule", "manual"]);
export type AutomationRunTrigger = v.InferOutput<
  typeof automationRunTriggerSchema
>;
export const automationScriptInterpreterSchema = v.picklist([
  "bash",
  "sh",
  "node",
  "python3",
]);
export type AutomationScriptInterpreter = v.InferOutput<
  typeof automationScriptInterpreterSchema
>;
export const WORKING_DIRECTORY_CONTROL_CHARACTER_MESSAGE =
  "A script working directory path must not contain control characters";
export const automationScriptWorkingDirectorySchema = v.variant("type", [
  v.strictObject({ type: v.literal("automation-storage") }),
  v.strictObject({ type: v.literal("project") }),
  v.strictObject({
    type: v.literal("path"),
    path: v.pipe(
      v.pipe(
        nonempty,
        v.maxLength(AUTOMATION_SCRIPT_WORKING_DIRECTORY_MAX_LENGTH),
      ),
      v.check(
        isPrintableWorkingDirectoryPath,
        WORKING_DIRECTORY_CONTROL_CHARACTER_MESSAGE,
      ),
    ),
  }),
]);
export type AutomationScriptWorkingDirectory = v.InferOutput<
  typeof automationScriptWorkingDirectorySchema
>;

const automationScheduleTriggerSchema = v.strictObject({
  triggerType: v.literal("schedule"),
  cron: v.pipe(nonempty, v.maxLength(SCHEDULE_CRON_MAX_LENGTH)),
  timezone: v.pipe(nonempty, v.maxLength(SCHEDULE_TIMEZONE_MAX_LENGTH)),
});
const automationOnceTriggerSchema = v.strictObject({
  triggerType: v.literal("once"),
  runAt: v.pipe(integer, v.minValue(1)),
});
export const automationTriggerSchema = v.variant("triggerType", [
  automationScheduleTriggerSchema,
  automationOnceTriggerSchema,
]);
export type AutomationTrigger = v.InferOutput<typeof automationTriggerSchema>;

const automationAgentExecutionSchema = v.strictObject({
  mode: v.literal("agent"),
  prompt: nonempty,
  providerId: nonempty,
  model: nonempty,
  reasoningLevel: v.optional(reasoningLevelSchema, "medium"),
  serviceTier: v.optional(serviceTierSchema),
  permissionMode: permissionModeSchema,
  environment: agentEnvironmentSchema,
  targetThreadId: v.optional(nonempty),
});

const automationScriptTimeoutMsSchema = v.pipe(
  v.pipe(integer, v.minValue(1)),
  v.maxValue(AUTOMATION_SCRIPT_TIMEOUT_MAX_MS),
);

const automationScriptExecutionFields = {
  mode: v.literal("script"),
  script: v.optional(
    v.pipe(nonempty, v.maxLength(AUTOMATION_SCRIPT_MAX_LENGTH)),
  ),
  scriptFile: v.optional(
    v.pipe(nonempty, v.maxLength(AUTOMATION_SCRIPT_FILE_MAX_LENGTH)),
  ),
  interpreter: v.optional(automationScriptInterpreterSchema),
  timeoutMs: v.optional(
    automationScriptTimeoutMsSchema,
    AUTOMATION_SCRIPT_TIMEOUT_DEFAULT_MS,
  ),
  env: v.optional(v.record(v.string(), v.string())),
};

const automationScriptExecutionSchema = v.strictObject({
  ...automationScriptExecutionFields,
  workingDirectory: automationScriptWorkingDirectorySchema,
});

const storedAutomationScriptExecutionSchema = v.pipe(
  v.strictObject({
    ...automationScriptExecutionFields,
    workingDirectory: v.optional(automationScriptWorkingDirectorySchema),
  }),
  v.transform((execution) => ({
    ...execution,
    workingDirectory: execution.workingDirectory ?? {
      type: "automation-storage" as const,
    },
  })),
);

const automationScriptExecutionRequestSchema = v.strictObject({
  ...automationScriptExecutionFields,
  workingDirectory: v.optional(automationScriptWorkingDirectorySchema),
});

export const automationExecutionSchema = v.variant("mode", [
  automationAgentExecutionSchema,
  automationScriptExecutionSchema,
]);
export type AutomationExecution = v.InferOutput<
  typeof automationExecutionSchema
>;

const legacyEmptyPromptAgentExecutionSchema = v.strictObject({
  ...automationAgentExecutionSchema.entries,
  prompt: v.literal(""),
});
export const persistedAutomationExecutionSchema = v.union([
  automationExecutionSchema,
  storedAutomationScriptExecutionSchema,
]);
export const repairableAutomationExecutionSchema = v.union([
  persistedAutomationExecutionSchema,
  legacyEmptyPromptAgentExecutionSchema,
]);

const automationExecutionRequestBaseSchema = v.variant("mode", [
  automationAgentExecutionSchema,
  automationScriptExecutionRequestSchema,
]);

const automationExecutionRequestSchema = v.pipe(
  automationExecutionRequestBaseSchema,
  v.check(
    (exec) =>
      exec.mode !== "script" ||
      (exec.script != null) !== (exec.scriptFile != null),
    "provide exactly one of script | scriptFile",
  ),
);
export type AutomationExecutionRequest = v.InferOutput<
  typeof automationExecutionRequestSchema
>;

const automationScriptResponseExecutionSchema = v.strictObject({
  ...automationScriptExecutionSchema.entries,
  storedScriptPath: v.optional(nonempty),
});

const automationResponseExecutionSchema = v.variant("mode", [
  automationAgentExecutionSchema,
  automationScriptResponseExecutionSchema,
]);

const automationDetailExecutionSchema = v.variant("mode", [
  automationAgentExecutionSchema,
  v.strictObject({
    ...automationScriptResponseExecutionSchema.entries,
    resolvedWorkingDirectory: v.nullable(nonempty),
  }),
]);

const agentExecutionTargetSchema = v.variant("type", [
  v.strictObject({
    type: v.literal("target-thread"),
    threadId: nonempty,
  }),
  v.strictObject({
    type: v.literal("environment"),
    environment: agentEnvironmentSchema,
  }),
]);

const agentExecutionUpdateSchema = v.pipe(
  v.strictObject({
    prompt: v.optional(nonempty),
    providerId: v.optional(nonempty),
    model: v.optional(nonempty),
    reasoningLevel: v.optional(reasoningLevelSchema),
    serviceTier: v.optional(v.nullable(serviceTierSchema)),
    permissionMode: v.optional(permissionModeSchema),
    target: v.optional(agentExecutionTargetSchema),
  }),
  v.check(
    (value) =>
      value.prompt !== undefined ||
      value.providerId !== undefined ||
      value.model !== undefined ||
      value.reasoningLevel !== undefined ||
      value.serviceTier !== undefined ||
      value.permissionMode !== undefined ||
      value.target !== undefined,
    "at least one agent execution field is required",
  ),
);
export type AgentExecutionUpdate = v.InferOutput<
  typeof agentExecutionUpdateSchema
>;

const scriptExecutionUpdateSchema = v.pipe(
  v.pipe(
    v.strictObject({
      script: automationScriptExecutionFields.script,
      scriptFile: automationScriptExecutionFields.scriptFile,
      interpreter: automationScriptExecutionFields.interpreter,
      timeoutMs: v.optional(automationScriptTimeoutMsSchema),
      env: automationScriptExecutionFields.env,
      workingDirectory: v.optional(automationScriptWorkingDirectorySchema),
    }),
    v.check(
      (value) =>
        value.script !== undefined ||
        value.interpreter !== undefined ||
        value.timeoutMs !== undefined ||
        value.env !== undefined ||
        value.workingDirectory !== undefined,
      "at least one script execution field is required",
    ),
  ),
  v.forward(
    v.check(
      (value) => value.scriptFile === undefined || value.script !== undefined,
      "scriptFile names new script content and requires script",
    ),
    ["scriptFile"],
  ),
);
export type ScriptExecutionUpdate = v.InferOutput<
  typeof scriptExecutionUpdateSchema
>;

export const automationResponseSchema = v.strictObject({
  id: v.string(),
  projectId: v.string(),
  name: v.string(),
  enabled: v.boolean(),
  trigger: automationTriggerSchema,
  execution: automationResponseExecutionSchema,
  origin: automationOriginSchema,
  createdByThreadId: v.nullable(nonempty),
  nextRunAt: v.nullable(v.number()),
  lastRunAt: v.nullable(v.number()),
  runCount: v.pipe(integer, v.minValue(0)),
  lastRunStatus: v.nullable(automationRunStatusSchema),
  lastRunThreadId: v.nullable(nonempty),
  lastError: v.nullable(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
});
export type AutomationResponse = v.InferOutput<typeof automationResponseSchema>;

export const automationDetailResponseSchema = v.strictObject({
  ...automationResponseSchema.entries,
  execution: automationDetailExecutionSchema,
});
export type AutomationDetailResponse = v.InferOutput<
  typeof automationDetailResponseSchema
>;

export const legacyEmptyPromptAutomationResponseSchema = v.strictObject({
  ...automationResponseSchema.entries,
  execution: legacyEmptyPromptAgentExecutionSchema,
});

const invalidStoredAutomationReadProblemSchema = v.strictObject({
  id: v.string(),
  projectId: v.string(),
  name: v.string(),
  problem: v.literal("invalid-stored-data"),
});
export const missingAgentPromptAutomationReadProblemSchema = v.strictObject({
  ...legacyEmptyPromptAutomationResponseSchema.entries,
  problem: v.literal("missing-agent-prompt"),
});
export const automationReadProblemSchema = v.variant("problem", [
  missingAgentPromptAutomationReadProblemSchema,
  invalidStoredAutomationReadProblemSchema,
]);
export type AutomationReadProblem = v.InferOutput<
  typeof automationReadProblemSchema
>;
export const automationReadResultSchema = v.union([
  automationResponseSchema,
  automationReadProblemSchema,
]);
export type AutomationReadResult = v.InferOutput<
  typeof automationReadResultSchema
>;
export const automationDetailReadResultSchema = v.union([
  automationDetailResponseSchema,
  automationReadProblemSchema,
]);
export type AutomationDetailReadResult = v.InferOutput<
  typeof automationDetailReadResultSchema
>;

export const automationRunResponseSchema = v.strictObject({
  id: v.string(),
  automationId: v.string(),
  runMode: automationRunModeSchema,
  threadId: v.nullable(nonempty),
  status: automationRunStatusSchema,
  trigger: automationRunTriggerSchema,
  skipReason: v.nullable(v.string()),
  error: v.nullable(v.string()),
  output: v.nullable(v.string()),
  exitCode: v.nullable(integer),
  scheduledFor: v.number(),
  startedAt: v.number(),
  finishedAt: v.nullable(v.number()),
});
export type AutomationRunResponse = v.InferOutput<
  typeof automationRunResponseSchema
>;

export const projectAutomationInputSchema = v.strictObject({
  projectId: nonempty,
  automationId: nonempty,
});

export const listAutomationsInputSchema = v.union([
  v.strictObject({ projectId: nonempty }),
  v.strictObject({ targetThreadId: nonempty }),
]);
export type ListAutomationsInput = v.InferOutput<
  typeof listAutomationsInputSchema
>;

export const createAutomationInputSchema = v.strictObject({
  projectId: nonempty,
  name: v.pipe(nonempty, v.maxLength(AUTOMATION_NAME_MAX_LENGTH)),
  enabled: v.optional(v.boolean(), true),
  trigger: automationTriggerSchema,
  execution: automationExecutionRequestSchema,
  origin: automationOriginSchema,
  createdByThreadId: v.optional(nonempty),
});
export type CreateAutomationInput = v.InferInput<
  typeof createAutomationInputSchema
>;
export type ResolvedCreateAutomationInput = v.InferOutput<
  typeof createAutomationInputSchema
>;

export const updateAutomationInputSchema = v.pipe(
  v.pipe(
    v.strictObject({
      projectId: nonempty,
      automationId: nonempty,
      name: v.optional(
        v.pipe(nonempty, v.maxLength(AUTOMATION_NAME_MAX_LENGTH)),
      ),
      trigger: v.optional(automationTriggerSchema),
      execution: v.optional(automationExecutionRequestSchema),
      agent: v.optional(agentExecutionUpdateSchema),
      script: v.optional(scriptExecutionUpdateSchema),
    }),
    v.check(
      (value) =>
        value.name !== undefined ||
        value.trigger !== undefined ||
        value.execution !== undefined ||
        value.agent !== undefined ||
        value.script !== undefined,
      "at least one field is required",
    ),
  ),
  v.check(
    (value) =>
      [value.execution, value.agent, value.script].filter(
        (entry) => entry !== undefined,
      ).length <= 1,
    "execution, agent, and script updates cannot be combined",
  ),
);
export type UpdateAutomationInput = v.InferOutput<
  typeof updateAutomationInputSchema
>;

export const runAutomationInputSchema = v.strictObject({
  ...projectAutomationInputSchema.entries,
  idempotencyKey: v.optional(
    v.pipe(nonempty, v.maxLength(AUTOMATION_IDEMPOTENCY_KEY_MAX_LENGTH)),
  ),
});
export type RunAutomationInput = v.InferOutput<typeof runAutomationInputSchema>;

export const automationRunsInputSchema = v.strictObject({
  ...projectAutomationInputSchema.entries,
  limit: v.optional(
    v.pipe(
      v.pipe(integer, v.minValue(1)),
      v.maxValue(AUTOMATION_RUNS_LIMIT_MAX),
    ),
    AUTOMATION_RUNS_LIMIT_DEFAULT,
  ),
  cursor: v.optional(nonempty),
});
export type ResolvedAutomationRunsInput = v.InferOutput<
  typeof automationRunsInputSchema
>;

export const automationListResponseSchema = v.array(automationReadResultSchema);

export const automationRunListResponseSchema = v.strictObject({
  runs: v.array(automationRunResponseSchema),
  nextCursor: v.nullable(v.string()),
});
export type AutomationRunListResponse = v.InferOutput<
  typeof automationRunListResponseSchema
>;

export const automationRunRpcResponseSchema = v.strictObject({
  run: automationRunResponseSchema,
});
export type AutomationRunRpcResponse = v.InferOutput<
  typeof automationRunRpcResponseSchema
>;

const automationsOverviewEntrySchema = v.strictObject({
  automation: automationReadResultSchema,
  project: v.strictObject({ id: v.string(), name: v.string() }),
  /** Who made it, when that is someone else. */
  person: v.optional(v.string()),
});
export const automationsOverviewResponseSchema = v.strictObject({
  automations: v.array(automationsOverviewEntrySchema),
});
export type AutomationsOverviewResponse = v.InferOutput<
  typeof automationsOverviewResponseSchema
>;
