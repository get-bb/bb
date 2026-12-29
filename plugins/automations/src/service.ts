import * as v from "valibot";
import { isAbsolute, join } from "node:path";
import type { Client, Projects } from "@get-bb/plugin";
import { z } from "zod";
import {
  createAutomation,
  createManualRun,
  decodeAutomationRow,
  deleteAutomation,
  getAutomationForProject,
  listAllAutomations,
  listAutomationRuns,
  listAutomationsForProject,
  listAutomationsTargetingThread,
  listRunningAutomationRunsByThread,
  setAutomationEnabled,
  toAutomationResponse,
  toAutomationRunResponse,
  updateAutomation,
  closeAutomationRun,
  type AutomationRow,
  type Db,
} from "./data.js";
import { createAutomationId } from "./ids.js";
import {
  providerRoutingForEnvironment,
  type ProviderReads,
  resolvePermissionMode,
} from "./provider-permissions.js";
import { publishAutomationChange } from "./realtime.js";
import { isPrintableWorkingDirectoryPath } from "./limits.js";
import {
  AUTOMATION_RUNS_LIMIT_MAX,
  WORKING_DIRECTORY_CONTROL_CHARACTER_MESSAGE,
  automationRunListResponseSchema,
  automationsOverviewResponseSchema,
  type AgentExecutionUpdate,
  type AutomationExecution,
  type AutomationExecutionRequest,
  type AutomationDetailReadResult,
  type AutomationDetailResponse,
  type AutomationReadProblem,
  type AutomationReadResult,
  type AutomationRunListResponse,
  type AutomationRunRpcResponse,
  type AutomationResponse,
  type AutomationScriptWorkingDirectory,
  type AutomationsOverviewResponse,
  type ListAutomationsInput,
  type ResolvedCreateAutomationInput,
  type ResolvedAutomationRunsInput,
  type RunAutomationInput,
  type ScriptExecutionUpdate,
  type UpdateAutomationInput,
} from "./schemas.js";
import {
  computeInitialNextRunAt,
  computeNextScheduledTime,
  validateOnceDefinition,
  validateScheduleDefinition,
} from "./schedule-helpers.js";
import {
  automationScriptDir,
  deleteAutomationScriptDir,
  deleteAutomationScriptFile,
  readAutomationScript,
  writeInlineAutomationScript,
} from "./script-files.js";
import {
  errorMessage,
  executeAgentRun,
  executeScriptRun,
  type AgentThreads,
} from "./run.js";
import type { ScriptRunScope } from "./script-runner.js";
import {
  createScriptWorkingDirectoryResolver,
  projectPathForHost,
} from "./working-directory.js";

type ProjectReads = Pick<Client<typeof Projects>, "list" | "get">;
export interface SystemReads {
  config(): Promise<{ primaryHostId: string | null }>;
}
type ServiceApi = import("./run.js").ScriptRunApi & {
  threads: Pick<AgentThreads, "get">;
};

export interface AutomationService {
  overview(): Promise<AutomationsOverviewResponse>;
  list(
    input: ListAutomationsInput,
  ): AutomationReadResult[] | Promise<AutomationReadResult[]>;
  get(input: {
    projectId: string;
    automationId: string;
  }): Promise<AutomationDetailReadResult>;
  create(
    input: ResolvedCreateAutomationInput,
    userId?: string | null,
  ): Promise<AutomationDetailResponse>;
  update(input: UpdateAutomationInput): Promise<AutomationDetailResponse>;
  delete(input: {
    projectId: string;
    automationId: string;
  }): Promise<{ ok: true }>;
  pause(input: {
    projectId: string;
    automationId: string;
  }): AutomationResponse | Promise<AutomationResponse>;
  resume(input: {
    projectId: string;
    automationId: string;
  }): AutomationResponse | Promise<AutomationResponse>;
  run(input: RunAutomationInput): Promise<AutomationRunRpcResponse>;
  runs(
    input: ResolvedAutomationRunsInput,
  ): AutomationRunListResponse | Promise<AutomationRunListResponse>;
}

function requireProjectAutomation(
  db: Db,
  args: { projectId: string; automationId: string },
): AutomationRow {
  const automation = getAutomationForProject(db, args);
  if (!automation) throw new Error("Automation not found");
  return automation;
}

function validateTrigger(
  trigger: ResolvedCreateAutomationInput["trigger"],
  now = Date.now(),
): void {
  if (trigger.triggerType === "schedule") {
    validateScheduleDefinition({
      cron: trigger.cron,
      timezone: trigger.timezone,
    });
  } else {
    validateOnceDefinition({ runAt: trigger.runAt, now });
  }
}

function computeNextRunAt(
  trigger: ResolvedCreateAutomationInput["trigger"],
  now: number,
): number {
  if (trigger.triggerType === "once") {
    return trigger.runAt;
  }
  return computeNextScheduledTime({
    cron: trigger.cron,
    timezone: trigger.timezone,
    now,
  });
}

async function assertNotRecursiveCreation(
  bb: ServiceApi,
  db: Db,
  createdByThreadId: string | undefined,
): Promise<void> {
  if (createdByThreadId === undefined) return;
  if (listRunningAutomationRunsByThread(db, createdByThreadId).length > 0) {
    throw new Error(
      "Threads executing an automation run cannot create automations",
    );
  }
  const thread = await bb.threads.get(createdByThreadId);
  if (thread.originPluginId === "automations") {
    throw new Error("Automation-spawned threads cannot create automations");
  }
}

type ResolvedStoredExecution = {
  execution: AutomationExecution;
  writtenScriptFile?: string;
};

const PROJECT_WORKING_DIRECTORY = { type: "project" } as const;
const AUTOMATION_STORAGE_WORKING_DIRECTORY = {
  type: "automation-storage",
} as const;

function validateScriptWorkingDirectory(
  workingDirectory: AutomationScriptWorkingDirectory,
): void {
  if (workingDirectory.type !== "path") return;
  if (!isAbsolute(workingDirectory.path)) {
    throw new Error(
      "A script working directory must be automation-storage, project, or an absolute path on the bb server host",
    );
  }
  if (!isPrintableWorkingDirectoryPath(workingDirectory.path)) {
    throw new Error(WORKING_DIRECTORY_CONTROL_CHARACTER_MESSAGE);
  }
}

async function resolveStoredExecution(args: {
  pluginDataDir: string;
  automationId: string;
  execution: AutomationExecutionRequest;
  defaultWorkingDirectory: AutomationScriptWorkingDirectory;
}): Promise<ResolvedStoredExecution> {
  if (args.execution.mode !== "script") {
    return { execution: args.execution };
  }
  const execution = {
    ...args.execution,
    workingDirectory:
      args.execution.workingDirectory ?? args.defaultWorkingDirectory,
  };
  validateScriptWorkingDirectory(execution.workingDirectory);
  if (execution.script !== undefined) {
    const scriptFile = await writeInlineAutomationScript({
      dataDir: args.pluginDataDir,
      automationId: args.automationId,
      content: execution.script,
      scriptFile: execution.scriptFile,
    });
    const { script: _script, ...rest } = execution;
    return {
      execution: { ...rest, scriptFile },
      writtenScriptFile: scriptFile,
    };
  }
  return { execution };
}

async function applyScriptExecutionUpdate(args: {
  pluginDataDir: string;
  automationId: string;
  current: AutomationExecution;
  update: ScriptExecutionUpdate;
}): Promise<ResolvedStoredExecution> {
  const { current, update } = args;
  if (current.mode !== "script") {
    throw new Error(
      "Script execution options can only update script automations",
    );
  }
  if (update.workingDirectory !== undefined) {
    validateScriptWorkingDirectory(update.workingDirectory);
  }
  const { env: currentEnv, ...settings } = current;
  const env = update.env ?? currentEnv;
  const next = {
    ...settings,
    ...(update.interpreter !== undefined
      ? { interpreter: update.interpreter }
      : {}),
    ...(update.timeoutMs !== undefined ? { timeoutMs: update.timeoutMs } : {}),
    ...(update.workingDirectory !== undefined
      ? { workingDirectory: update.workingDirectory }
      : {}),
    ...(env !== undefined && Object.keys(env).length > 0 ? { env } : {}),
  };
  if (update.script === undefined) return { execution: next };
  const scriptFile = await writeInlineAutomationScript({
    dataDir: args.pluginDataDir,
    automationId: args.automationId,
    content: update.script,
    scriptFile: update.scriptFile ?? current.scriptFile,
  });
  const { script: _script, ...rest } = next;
  return {
    execution: { ...rest, scriptFile },
    writtenScriptFile: scriptFile,
  };
}

async function discardUncommittedScript(args: {
  bb: Pick<ServiceApi, "logger">;
  pluginDataDir: string;
  automationId: string;
  scriptFile: string | undefined;
}): Promise<void> {
  if (args.scriptFile === undefined) return;
  try {
    await deleteAutomationScriptFile({
      dataDir: args.pluginDataDir,
      automationId: args.automationId,
      scriptFile: args.scriptFile,
    });
  } catch (error) {
    args.bb.logger.warn(
      `Failed to discard uncommitted script for automation ${args.automationId}: ${errorMessage(error)}`,
    );
  }
}

function withStoredScriptPath(
  pluginDataDir: string,
  automation: AutomationResponse,
): AutomationResponse {
  if (
    automation.execution.mode !== "script" ||
    automation.execution.scriptFile === undefined
  ) {
    return automation;
  }
  return {
    ...automation,
    execution: {
      ...automation.execution,
      storedScriptPath: join(
        automationScriptDir(pluginDataDir, automation.id),
        automation.execution.scriptFile,
      ),
    },
  };
}

function toStoredAutomationResponse(
  pluginDataDir: string,
  row: AutomationRow,
): AutomationResponse {
  return withStoredScriptPath(pluginDataDir, toAutomationResponse(row));
}

type AutomationWriteOperation = "run" | "pause" | "resume" | "update";

const MISSING_PROMPT_OPERATION: Record<AutomationWriteOperation, string> = {
  run: "it can run",
  pause: "it can be paused",
  resume: "it can be resumed",
  update: "other fields can be updated",
};

const INVALID_DATA_OPERATION: Record<AutomationWriteOperation, string> = {
  run: "run",
  pause: "paused",
  resume: "resumed",
  update: "updated",
};

function automationWriteError(
  row: AutomationRow,
  operation: AutomationWriteOperation,
  problem: AutomationReadProblem["problem"],
): Error {
  return problem === "missing-agent-prompt"
    ? new Error(
        `Automation "${row.name}" requires a prompt before ${MISSING_PROMPT_OPERATION[operation]}. Edit it and add a prompt first.`,
      )
    : new Error(
        `Automation "${row.name}" has invalid stored data and cannot be ${INVALID_DATA_OPERATION[operation]}. Delete it and recreate it.`,
      );
}

function requireCanonicalAutomationForWrite(
  pluginDataDir: string,
  row: AutomationRow,
  operation: AutomationWriteOperation,
): AutomationResponse {
  const decoded = decodeAutomationRow(row);
  if ("error" in decoded) {
    throw automationWriteError(row, operation, decoded.automation.problem);
  }
  return withStoredScriptPath(pluginDataDir, decoded.automation);
}

function toStoredAutomationReadResult(
  bb: Pick<ServiceApi, "logger">,
  pluginDataDir: string,
  row: AutomationRow,
): AutomationReadResult {
  const decoded = decodeAutomationRow(row);
  if (!("error" in decoded)) {
    return withStoredScriptPath(pluginDataDir, decoded.automation);
  }
  if (decoded.automation.problem === "invalid-stored-data") {
    bb.logger.warn(
      `Malformed stored automation ${row.id}: ${decoded.error.message}`,
    );
  }
  return decoded.automation;
}

async function resolveWorkingDirectoryForDisplay(args: {
  system: SystemReads;
  bb: Pick<ServiceApi, "logger" | "projects">;
  pluginDataDir: string;
  automation: AutomationResponse;
  workingDirectory: AutomationScriptWorkingDirectory;
}): Promise<string | null> {
  try {
    const resolve = createScriptWorkingDirectoryResolver({
      projects: args.bb.projects,
      pluginDataDir: args.pluginDataDir,
      serverHostId: (await args.system.config()).primaryHostId,
    });
    return await resolve(args.automation.projectId, args.workingDirectory);
  } catch (error) {
    args.bb.logger.warn(
      `Failed to resolve working directory for automation ${args.automation.id}: ${errorMessage(error)}`,
    );
    return null;
  }
}

async function withResolvedWorkingDirectory(args: {
  system: SystemReads;
  bb: Pick<ServiceApi, "logger" | "projects">;
  pluginDataDir: string;
  automation: AutomationResponse;
}): Promise<AutomationDetailResponse> {
  const { automation } = args;
  const { execution } = automation;
  if (execution.mode !== "script") return { ...automation, execution };
  return {
    ...automation,
    execution: {
      ...execution,
      resolvedWorkingDirectory: await resolveWorkingDirectoryForDisplay({
        system: args.system,
        bb: args.bb,
        pluginDataDir: args.pluginDataDir,
        automation,
        workingDirectory: execution.workingDirectory,
      }),
    },
  };
}

async function toEditableAutomationResponse(args: {
  system: SystemReads;
  bb: Pick<ServiceApi, "logger" | "projects">;
  pluginDataDir: string;
  automation: AutomationResponse;
}): Promise<AutomationDetailResponse> {
  const detail = await withResolvedWorkingDirectory(args);
  const { execution } = detail;
  if (execution.mode !== "script" || execution.scriptFile === undefined) {
    return detail;
  }
  const { scriptFile, ...rest } = execution;
  return {
    ...detail,
    execution: {
      ...rest,
      script: await readAutomationScript({
        dataDir: args.pluginDataDir,
        automationId: detail.id,
        scriptFile,
      }),
    },
  };
}

async function toEditableAutomationReadResult(args: {
  system: SystemReads;
  bb: Pick<ServiceApi, "logger" | "projects">;
  pluginDataDir: string;
  row: AutomationRow;
}): Promise<AutomationDetailReadResult> {
  const automation = toStoredAutomationReadResult(
    args.bb,
    args.pluginDataDir,
    args.row,
  );
  if ("problem" in automation) return automation;
  return toEditableAutomationResponse({
    system: args.system,
    bb: args.bb,
    pluginDataDir: args.pluginDataDir,
    automation,
  });
}

async function cleanupSupersededScript(args: {
  bb: Pick<ServiceApi, "logger">;
  scriptRuns: ScriptRunScope;
  pluginDataDir: string;
  automationId: string;
  previous: AutomationExecution;
  next: AutomationExecution;
}): Promise<void> {
  if (args.previous.mode !== "script") return;
  const warn = (error: unknown): void => {
    args.bb.logger.warn(
      `Failed to remove superseded script for automation ${args.automationId}: ${errorMessage(error)}`,
    );
  };
  const location = {
    dataDir: args.pluginDataDir,
    automationId: args.automationId,
  };
  if (args.next.mode !== "script") {
    await deleteAutomationScriptDir(location).catch(warn);
    return;
  }
  const scriptFile = args.previous.scriptFile;
  if (
    scriptFile === undefined ||
    args.next.scriptFile === undefined ||
    scriptFile === args.next.scriptFile
  )
    return;
  const remove = () =>
    deleteAutomationScriptFile({ ...location, scriptFile }).catch(warn);
  const users = args.scriptRuns.runsUsing(args.automationId, scriptFile);
  if (users.length === 0) {
    await remove();
  } else {
    void Promise.allSettled(users).then(remove);
  }
}

function encodeRunCursor(startedAt: number, id: string): string {
  return Buffer.from(`${startedAt}:${id}`, "utf8").toString("base64url");
}

function applyAgentExecutionUpdate(
  execution: AutomationExecution,
  update: AgentExecutionUpdate,
): Extract<AutomationExecution, { mode: "agent" }> {
  if (execution.mode !== "agent") {
    throw new Error(
      "Agent execution options can only update agent automations",
    );
  }

  const next = {
    ...execution,
    ...(update.prompt !== undefined ? { prompt: update.prompt } : {}),
    ...(update.providerId !== undefined
      ? { providerId: update.providerId }
      : {}),
    ...(update.model !== undefined ? { model: update.model } : {}),
    ...(update.reasoningLevel !== undefined
      ? { reasoningLevel: update.reasoningLevel }
      : {}),
    ...(update.permissionMode !== undefined
      ? { permissionMode: update.permissionMode }
      : {}),
  };
  if (update.serviceTier === null) {
    delete next.serviceTier;
  } else if (update.serviceTier !== undefined) {
    next.serviceTier = update.serviceTier;
  }
  if (update.target === undefined) return next;
  if (update.target.type === "target-thread") {
    return { ...next, targetThreadId: update.target.threadId };
  }
  const { targetThreadId: _targetThreadId, ...withoutTargetThread } = next;
  return {
    ...withoutTargetThread,
    environment: update.target.environment,
  };
}

function parseRunCursor(
  cursor: string | undefined,
): { startedAt: number; id: string } | null {
  if (cursor === undefined) return null;
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator <= 0) throw new Error("Invalid runs cursor");
  const startedAt = Number(decoded.slice(0, separator));
  const id = decoded.slice(separator + 1);
  if (!Number.isFinite(startedAt) || id.length === 0) {
    throw new Error("Invalid runs cursor");
  }
  return { startedAt, id };
}

async function projectNameById(
  bb: Pick<ServiceApi, "logger">,
  area: ProjectReads,
): Promise<Map<string, string>> {
  try {
    const projects = projectSummaryListSchema.parse(
      await area.list({ includePersonal: true }),
    );
    return new Map(
      projects
        .filter(
          (project) =>
            project.deletedAt === undefined || project.deletedAt === null,
        )
        .map((project) => [project.id, project.name ?? project.id]),
    );
  } catch (error) {
    bb.logger.warn(
      `Failed to list projects for automations overview: ${errorMessage(error)}`,
    );
    return new Map();
  }
}

const projectAvailableSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["standard", "personal"]),
    sources: z.array(z.unknown()),
  })
  .passthrough();
const projectSummarySchema = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    deletedAt: z.number().nullable().optional(),
  })
  .passthrough();
const projectSummaryListSchema = z.array(projectSummarySchema);

async function requireProjectAvailable(
  projects: ProjectReads,
  projectId: string,
): Promise<z.infer<typeof projectAvailableSchema>> {
  try {
    return projectAvailableSchema.parse(await projects.get(projectId));
  } catch (error) {
    throw new Error(
      `Project ${projectId} is not available: ${errorMessage(error)}`,
    );
  }
}

function defaultScriptWorkingDirectory(
  project: z.infer<typeof projectAvailableSchema>,
  serverHostId: string | null,
): AutomationScriptWorkingDirectory {
  if (
    project.kind === "personal" ||
    serverHostId === null ||
    projectPathForHost(project, serverHostId) === null
  ) {
    return AUTOMATION_STORAGE_WORKING_DIRECTORY;
  }
  return PROJECT_WORKING_DIRECTORY;
}

export function createAutomationService(args: {
  system: SystemReads;
  projects: ProjectReads;
  providers: ProviderReads;
  bb: ServiceApi;
  threads: AgentThreads;
  db: Db;
  pluginDataDir: string;
  scriptRuns: ScriptRunScope;
}) {
  const { bb, db, pluginDataDir, scriptRuns } = args;

  return {
    async overview() {
      const projects = await projectNameById(bb, args.projects);
      const automations: AutomationsOverviewResponse["automations"] = [];
      for (const row of listAllAutomations(db)) {
        const projectName = projects.get(row.projectId);
        if (projects.size > 0 && projectName === undefined) continue;
        automations.push({
          automation: toStoredAutomationReadResult(bb, pluginDataDir, row),
          project: {
            id: row.projectId,
            name: projectName ?? row.projectId,
          },
        });
      }
      return v.parse(automationsOverviewResponseSchema, { automations });
    },

    list(input) {
      const rows =
        "projectId" in input
          ? listAutomationsForProject(db, input.projectId)
          : listAutomationsTargetingThread(db, input.targetThreadId);
      return rows.map((row) =>
        toStoredAutomationReadResult(bb, pluginDataDir, row),
      );
    },

    get(input) {
      return toEditableAutomationReadResult({
        system: args.system,
        bb,
        pluginDataDir,
        row: requireProjectAutomation(db, input),
      });
    },

    async create(
      payload: ResolvedCreateAutomationInput,
      userId: string | null = null,
    ) {
      const project = await requireProjectAvailable(
        args.projects,
        payload.projectId,
      );
      const now = Date.now();
      validateTrigger(payload.trigger, now);
      await assertNotRecursiveCreation(bb, db, payload.createdByThreadId);
      if (payload.execution.mode === "agent") {
        await resolvePermissionMode(
          args.providers,
          payload.execution.providerId,
          payload.execution.permissionMode,
          providerRoutingForEnvironment(payload.execution.environment),
        );
      }
      const automationId = createAutomationId();
      const stored = await resolveStoredExecution({
        pluginDataDir,
        automationId,
        execution: payload.execution,
        defaultWorkingDirectory:
          payload.execution.mode === "script" &&
          payload.execution.workingDirectory === undefined
            ? defaultScriptWorkingDirectory(
                project,
                (await args.system.config()).primaryHostId,
              )
            : AUTOMATION_STORAGE_WORKING_DIRECTORY,
      });
      let created: AutomationRow;
      try {
        created = createAutomation(db, {
          id: automationId,
          projectId: payload.projectId,
          name: payload.name,
          enabled: payload.enabled,
          trigger: payload.trigger,
          runMode: stored.execution.mode,
          execution: stored.execution,
          origin: payload.origin,
          createdByThreadId: payload.createdByThreadId ?? null,
          userId,
          nextRunAt: computeInitialNextRunAt({
            trigger: payload.trigger,
            enabled: payload.enabled,
            now,
          }),
        });
      } catch (error) {
        await discardUncommittedScript({
          bb,
          pluginDataDir,
          automationId,
          scriptFile: stored.writtenScriptFile,
        });
        throw error;
      }
      publishAutomationChange(bb, payload.projectId, "automations-changed");
      return withResolvedWorkingDirectory({
        system: args.system,
        bb,
        pluginDataDir,
        automation: toStoredAutomationResponse(pluginDataDir, created),
      });
    },

    async update(input) {
      const project = await requireProjectAvailable(
        args.projects,
        input.projectId,
      );
      const current = requireProjectAutomation(db, input);
      const currentAutomation = decodeAutomationRow(current).automation;
      if (
        "problem" in currentAutomation &&
        currentAutomation.problem === "invalid-stored-data"
      ) {
        throw automationWriteError(
          current,
          "update",
          currentAutomation.problem,
        );
      }
      if (
        [input.execution, input.agent, input.script].filter(
          (entry) => entry !== undefined,
        ).length > 1
      ) {
        throw new Error(
          "execution, agent, and script updates cannot be combined",
        );
      }
      const now = Date.now();
      const currentExecution = currentAutomation.execution;
      let stagedScriptFile: string | undefined;
      const patch: Parameters<typeof updateAutomation>[1]["patch"] = {};
      if (input.name !== undefined) patch.name = input.name;
      if (input.trigger !== undefined) {
        validateTrigger(input.trigger, now);
        patch.trigger = input.trigger;
        patch.nextRunAt = current.enabled
          ? computeNextRunAt(input.trigger, now)
          : null;
      }
      if (input.execution !== undefined) {
        if (input.execution.mode === "agent") {
          await resolvePermissionMode(
            args.providers,
            input.execution.providerId,
            input.execution.permissionMode,
            providerRoutingForEnvironment(input.execution.environment),
          );
        }
        const stored = await resolveStoredExecution({
          pluginDataDir,
          automationId: current.id,
          execution: input.execution,
          defaultWorkingDirectory:
            currentExecution.mode === "script"
              ? currentExecution.workingDirectory
              : input.execution.mode === "script" &&
                  input.execution.workingDirectory === undefined
                ? defaultScriptWorkingDirectory(
                    project,
                    (await args.system.config()).primaryHostId,
                  )
                : AUTOMATION_STORAGE_WORKING_DIRECTORY,
        });
        patch.execution = stored.execution;
        stagedScriptFile = stored.writtenScriptFile;
      }
      if (input.agent !== undefined) {
        const updatedExecution = applyAgentExecutionUpdate(
          currentExecution,
          input.agent,
        );
        if (
          input.agent.providerId !== undefined ||
          input.agent.permissionMode !== undefined ||
          input.agent.target?.type === "environment"
        ) {
          await resolvePermissionMode(
            args.providers,
            updatedExecution.providerId,
            updatedExecution.permissionMode,
            providerRoutingForEnvironment(updatedExecution.environment),
          );
        }
        patch.execution = updatedExecution;
      }
      if (input.script !== undefined) {
        const stored = await applyScriptExecutionUpdate({
          pluginDataDir,
          automationId: current.id,
          current: currentExecution,
          update: input.script,
        });
        patch.execution = stored.execution;
        stagedScriptFile = stored.writtenScriptFile;
      }
      if (
        "problem" in currentAutomation &&
        currentAutomation.problem === "missing-agent-prompt" &&
        (patch.execution === undefined ||
          (patch.execution.mode === "agent" && patch.execution.prompt === ""))
      ) {
        throw automationWriteError(
          current,
          "update",
          currentAutomation.problem,
        );
      }
      let updated: AutomationRow | null;
      try {
        updated = updateAutomation(db, {
          projectId: input.projectId,
          automationId: input.automationId,
          patch,
        });
      } catch (error) {
        await discardUncommittedScript({
          bb,
          pluginDataDir,
          automationId: current.id,
          scriptFile: stagedScriptFile,
        });
        throw error;
      }
      if (!updated) {
        await discardUncommittedScript({
          bb,
          pluginDataDir,
          automationId: current.id,
          scriptFile: stagedScriptFile,
        });
        throw new Error("Automation not found");
      }
      if (patch.execution !== undefined) {
        await cleanupSupersededScript({
          bb,
          scriptRuns,
          pluginDataDir,
          automationId: current.id,
          previous: currentExecution,
          next: patch.execution,
        });
      }
      publishAutomationChange(bb, input.projectId, "automations-changed");
      return withResolvedWorkingDirectory({
        system: args.system,
        bb,
        pluginDataDir,
        automation: toStoredAutomationResponse(pluginDataDir, updated),
      });
    },

    async delete(input) {
      const automation = requireProjectAutomation(db, input);
      deleteAutomation(db, input);
      await deleteAutomationScriptDir({
        dataDir: pluginDataDir,
        automationId: automation.id,
      });
      publishAutomationChange(bb, input.projectId, [
        "automations-changed",
        "automation-runs-changed",
      ]);
      return { ok: true };
    },

    pause(input) {
      const current = requireProjectAutomation(db, input);
      requireCanonicalAutomationForWrite(pluginDataDir, current, "pause");
      const updated = setAutomationEnabled(db, {
        projectId: input.projectId,
        automationId: current.id,
        enabled: false,
        nextRunAt: null,
      });
      if (!updated) throw new Error("Automation not found");
      publishAutomationChange(bb, input.projectId, "automations-changed");
      return toStoredAutomationResponse(pluginDataDir, updated);
    },

    resume(input) {
      const current = requireProjectAutomation(db, input);
      const canonical = requireCanonicalAutomationForWrite(
        pluginDataDir,
        current,
        "resume",
      );
      const { trigger } = canonical;
      const now = Date.now();
      validateTrigger(trigger, now);
      const updated = setAutomationEnabled(db, {
        projectId: input.projectId,
        automationId: current.id,
        enabled: true,
        nextRunAt: computeNextRunAt(trigger, now),
        lastError: null,
        resetConsecutiveFailures: true,
      });
      if (!updated) throw new Error("Automation not found");
      publishAutomationChange(bb, input.projectId, "automations-changed");
      return toStoredAutomationResponse(pluginDataDir, updated);
    },

    async run(input) {
      const automation = requireProjectAutomation(db, input);
      const { execution } = requireCanonicalAutomationForWrite(
        pluginDataDir,
        automation,
        "run",
      );
      const now = Date.now();
      const { run, deduped } = createManualRun(db, {
        automationId: automation.id,
        runMode: automation.runMode,
        idempotencyKey: input.idempotencyKey ?? null,
        now,
      });
      if (!deduped) {
        publishAutomationChange(bb, input.projectId, "automation-runs-changed");
        const closeFailedRun = (error: unknown): void => {
          closeAutomationRun(db, {
            runId: run.id,
            status: "failed",
            error: errorMessage(error),
            now: Date.now(),
          });
        };
        void (async () => {
          try {
            if (execution.mode === "agent") {
              await executeAgentRun(bb, db, {
                threads: args.threads,
                automation,
                run,
                execution,
                onFailure: closeFailedRun,
              });
            } else {
              await executeScriptRun(bb, db, {
                pluginDataDir,
                automation,
                run,
                execution,
                onFailure: closeFailedRun,
                scriptRuns,
                resolveWorkingDirectory: async (
                  projectId,
                  workingDirectory,
                ) => {
                  const resolve = createScriptWorkingDirectoryResolver({
                    projects: bb.projects,
                    pluginDataDir,
                    serverHostId: (await args.system.config()).primaryHostId,
                  });
                  return resolve(projectId, workingDirectory);
                },
              });
            }
          } catch (error) {
            closeFailedRun(error);
            bb.logger.error(
              `Manual automation run ${run.id} failed unexpectedly: ${errorMessage(error)}`,
            );
            publishAutomationChange(bb, input.projectId, [
              "automations-changed",
              "automation-runs-changed",
            ]);
          }
        })();
      }
      return { run: toAutomationRunResponse(run) };
    },

    runs(input) {
      requireProjectAutomation(db, input);
      const limit = Math.min(input.limit, AUTOMATION_RUNS_LIMIT_MAX);
      const runs = listAutomationRuns(db, {
        automationId: input.automationId,
        limit: limit + 1,
        cursor: parseRunCursor(input.cursor),
      });
      const hasMore = runs.length > limit;
      const page = hasMore ? runs.slice(0, limit) : runs;
      const last = page[page.length - 1];
      return v.parse(automationRunListResponseSchema, {
        runs: page.map(toAutomationRunResponse),
        nextCursor:
          hasMore && last ? encodeRunCursor(last.startedAt, last.id) : null,
      });
    },
  } satisfies AutomationService;
}
