import fs from "node:fs/promises";
import path from "node:path";
import type { AgentRuntimeBridgeLaunch } from "@bb/agent-runtime";
import { flattenPromptInputGroups } from "@bb/domain";
import { killProcessesWithCwdUnder } from "@bb/process-utils";
import {
  COMPETING_TURN_ERROR_CODE,
  STALE_TURN_ERROR_CODE,
  STEER_UNCONFIRMED_ERROR_CODE,
  TURN_START_UNCONFIRMED_ERROR_CODE,
  type HostDaemonCommandResult,
  type HostDaemonContributedEnvEntry,
} from "@bb/host-daemon-contract";
import type { RuntimeEntry } from "../runtime-manager.js";
import {
  CommandDispatchError,
  ExpectedCommandDispatchError,
  resolveRuntimeBridgeLaunch,
  type CommandDispatchOptions,
  type CommandOf,
} from "../command-dispatch-support.js";
import {
  requireContainedPath,
  stagePromptAttachmentGroups,
  stagePromptAttachments,
} from "./prompt-attachments.js";
import { providerInstallationGateKey } from "../provider-installation-gate.js";
import { resolveHostContributedEnvEntries } from "../git-system-config.js";
import { requireResolvedWorkspaceForCommand } from "../workspace-resolution.js";
import {
  currentTurnSubmitTrace,
  markTurnSubmitTraceSpan,
} from "../turn-submit-trace.js";

type TurnSubmitCommand = CommandOf<"turn.submit">;
type ExistingThreadRuntimeCommand =
  | TurnSubmitCommand
  | CommandOf<"thread.goal.clear">;

const TURN_SUBMIT_ACTIVE_TURN_WAIT_MS = 5_000;
const TURN_SUBMIT_STEER_ATTEMPTS = 2;

function resolveThreadContributedEnv(
  contributedEnv: readonly HostDaemonContributedEnvEntry[],
  options: CommandDispatchOptions,
) {
  return resolveHostContributedEnvEntries(contributedEnv, {
    dataDir: options.dataDir,
    baseEnv: options.runtimeManager.getShellEnv(),
  });
}

interface ResumeThreadRuntimeIfMissingArgs {
  command: ExistingThreadRuntimeCommand;
  entry: RuntimeEntry;
  options: CommandDispatchOptions;
}

interface StageThreadCommandInputArgs {
  command: Pick<
    TurnSubmitCommand,
    "input" | "inputGroups" | "requestId" | "threadId"
  >;
  fetchProjectAttachment: CommandDispatchOptions["fetchProjectAttachment"];
  projectId: string;
  threadStorageRootPath: string;
}

interface StagedThreadCommandInput {
  cleanup: () => Promise<void>;
  input: TurnSubmitCommand["input"];
}

export async function deleteThreadStorage(
  command: CommandOf<"thread.storage.delete">,
  options: CommandDispatchOptions,
): Promise<void> {
  const storagePath = requireContainedPath(
    options.threadStorageRootPath,
    path.join(options.threadStorageRootPath, command.threadId),
    "Thread storage path escapes the storage root",
  );
  await killProcessesWithCwdUnder({ directories: [storagePath] });
  await fs.rm(storagePath, { recursive: true, force: true });
}

type ThreadStartRuntimeCommand =
  | CommandOf<"thread.start">
  | CommandOf<"thread.rewind.prepare">;

interface RequireSupportedProviderCliArgs {
  command: ThreadStartRuntimeCommand;
  options: CommandDispatchOptions;
}

interface ThreadStartRuntime {
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  entry: RuntimeEntry;
}

async function cleanupAfterPostStagingFailure(
  cleanup: () => Promise<void>,
): Promise<void> {
  try {
    await cleanup();
  } catch {}
}

function isUnconfirmedSubmitError(error: unknown): boolean {
  return (
    error instanceof CommandDispatchError &&
    (error.code === STEER_UNCONFIRMED_ERROR_CODE ||
      error.code === TURN_START_UNCONFIRMED_ERROR_CODE)
  );
}

async function requireSupportedProviderCliForThreadStart({
  command,
  options,
}: RequireSupportedProviderCliArgs): Promise<void> {
  if (!command.bridgeLaunch.capabilities.providerInstallation) {
    return;
  }

  const requirement =
    command.type === "thread.rewind.prepare"
      ? ("thread_rewind" as const)
      : undefined;
  await options.refreshShellEnv({ allowStale: true });
  const installationEnv = command.contributedEnv.filter(
    ({ source }) => !("core" in source && source.core === "thread-token"),
  );
  const status = await options.runtimeManager.providerInstallationGate.run(
    providerInstallationGateKey({
      providerId: command.providerId,
      bridgeLaunch: command.bridgeLaunch,
      requirement,
      contributedEnv: installationEnv,
    }),
    async () => {
      const bridgeLaunch = await resolveRuntimeBridgeLaunch(
        command.bridgeLaunch,
        options,
      );
      return options.providerInstallationStatus({
        providerId: command.providerId,
        bridgeLaunch,
        checkUpdates: false,
        ...(requirement !== undefined ? { requirement } : {}),
        contributedEnv: resolveThreadContributedEnv(installationEnv, options),
      });
    },
  );
  if (!status.versionUnsupported) {
    return;
  }

  const currentVersion = status.currentVersion
    ? ` ${status.currentVersion}`
    : "";
  const requiredVersion = status.minimumSupportedVersion ?? "a newer version";
  throw new ExpectedCommandDispatchError(
    "provider_cli_unsupported_version",
    `Provider "${command.providerId}"${currentVersion} is too old for this operation. Update it to ${requiredVersion} or newer.`,
  );
}

async function stageThreadCommandInput(
  args: StageThreadCommandInputArgs,
): Promise<StagedThreadCommandInput> {
  if (args.command.inputGroups !== undefined) {
    const stagedGroups = await stagePromptAttachmentGroups({
      fetchProjectAttachment: args.fetchProjectAttachment,
      inputGroups: args.command.inputGroups,
      projectId: args.projectId,
      requestId: args.command.requestId,
      threadStorageRootPath: args.threadStorageRootPath,
      threadId: args.command.threadId,
    });
    return {
      cleanup: stagedGroups.cleanup,
      input: flattenPromptInputGroups(stagedGroups.inputGroups),
    };
  }

  return stagePromptAttachments({
    fetchProjectAttachment: args.fetchProjectAttachment,
    input: args.command.input,
    projectId: args.projectId,
    requestId: args.command.requestId,
    threadStorageRootPath: args.threadStorageRootPath,
    threadId: args.command.threadId,
  });
}

async function resolveThreadStartRuntime(
  command: ThreadStartRuntimeCommand,
  options: CommandDispatchOptions,
): Promise<ThreadStartRuntime> {
  const bridgeLaunch = await resolveRuntimeBridgeLaunch(
    command.bridgeLaunch,
    options,
  );
  const entry = await requireResolvedWorkspaceForCommand({
    environmentId: command.environmentId,
    injectedSkillSources: command.injectedSkillSources,
    runtimeManager: options.runtimeManager,
    targetThreadId: command.threadId,
    workspaceContext: command.workspaceContext,
  });
  return { bridgeLaunch, entry };
}

async function resumeThreadRuntimeIfMissing(
  args: ResumeThreadRuntimeIfMissingArgs,
): Promise<void> {
  const { command, entry, options } = args;
  const { resumeContext } = command;
  if (entry.runtime.hasThread(command.threadId)) {
    return;
  }
  if (!resumeContext.providerThreadId) {
    throw new CommandDispatchError(
      "unknown_thread_runtime",
      `No provider thread id available for thread ${command.threadId}`,
    );
  }
  const bridgeLaunch = await resolveRuntimeBridgeLaunch(
    command.resumeContext.bridgeLaunch ?? command.bridgeLaunch,
    options,
  );
  const workspaceRoots =
    await options.runtimeManager.resolveThreadWorkspaceRoots({
      additionalWorkspaceFolders: resumeContext.additionalWorkspaceFolders,
      entry,
      threadId: command.threadId,
    });
  await entry.runtime.resumeThread({
    ...workspaceRoots,
    bridgeLaunch,
    skillRoots: entry.skillRoots,
    environmentId: command.environmentId,
    threadId: command.threadId,
    projectId: resumeContext.projectId,
    providerThreadId: resumeContext.providerThreadId,
    providerThreadPrompted: resumeContext.providerThreadPrompted,
    providerId: resumeContext.providerId,
    contributedEnv: resolveThreadContributedEnv(
      resumeContext.contributedEnv,
      options,
    ),
    options: command.options,
    instructions: resumeContext.instructions,
    dynamicTools: resumeContext.dynamicTools,
    mcpServers: resumeContext.mcpServers,
    instructionMode: resumeContext.instructionMode,
  });
}

export async function startThread(
  command: CommandOf<"thread.start">,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<"thread.start">> {
  await requireSupportedProviderCliForThreadStart({ command, options });
  if (command.threadStoragePath) {
    const confined = requireContainedPath(
      options.threadStorageRootPath,
      command.threadStoragePath,
      "Thread storage path escapes the storage root",
    );
    await fs.mkdir(confined, { recursive: true });
  }
  const staged = await stageThreadCommandInput({
    command,
    fetchProjectAttachment: options.fetchProjectAttachment,
    projectId: command.projectId,
    threadStorageRootPath: options.threadStorageRootPath,
  });
  try {
    const { bridgeLaunch, entry } = await resolveThreadStartRuntime(
      command,
      options,
    );
    const workspaceRoots =
      await options.runtimeManager.resolveThreadWorkspaceRoots({
        additionalWorkspaceFolders: command.additionalWorkspaceFolders,
        entry,
        threadId: command.threadId,
      });
    const result = await entry.runtime.startThread({
      ...workspaceRoots,
      bridgeLaunch,
      skillRoots: entry.skillRoots,
      environmentId: command.environmentId,
      threadId: command.threadId,
      projectId: command.projectId,
      providerId: command.providerId,
      contributedEnv: resolveThreadContributedEnv(
        command.contributedEnv,
        options,
      ),
      clientRequestId: command.requestId,
      input: staged.input,
      options: command.options,
      instructions: command.instructions,
      dynamicTools: command.dynamicTools,
      mcpServers: command.mcpServers,
      instructionMode: command.instructionMode,
      ...(command.fork ? { fork: command.fork } : {}),
    });
    return result;
  } catch (error) {
    await cleanupAfterPostStagingFailure(staged.cleanup);
    throw error;
  }
}

export async function prepareThreadRewind(
  command: CommandOf<"thread.rewind.prepare">,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<"thread.rewind.prepare">> {
  await requireSupportedProviderCliForThreadStart({ command, options });
  const { bridgeLaunch, entry } = await resolveThreadStartRuntime(
    command,
    options,
  );
  const workspaceRoots =
    await options.runtimeManager.resolveThreadWorkspaceRoots({
      additionalWorkspaceFolders: command.additionalWorkspaceFolders,
      entry,
      threadId: command.threadId,
    });
  return entry.runtime.prepareThreadRewind({
    ...workspaceRoots,
    bridgeLaunch,
    skillRoots: entry.skillRoots,
    environmentId: command.environmentId,
    threadId: command.threadId,
    leaseId: command.leaseId,
    projectId: command.projectId,
    providerId: command.providerId,
    contributedEnv: resolveThreadContributedEnv(
      command.contributedEnv,
      options,
    ),
    sourceProviderThreadId: command.sourceProviderThreadId,
    retainThroughProviderCheckpoint: command.retainThroughProviderCheckpoint,
    options: command.options,
    instructions: command.instructions,
    dynamicTools: command.dynamicTools,
    mcpServers: command.mcpServers,
    instructionMode: command.instructionMode,
  });
}

export async function discardThreadRewind(
  command: CommandOf<"thread.rewind.discard">,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<"thread.rewind.discard">> {
  const entry = await options.runtimeManager.getOrAwait(command.environmentId);
  if (!entry) {
    return {};
  }
  await entry.runtime.discardThreadRewind({ leaseId: command.leaseId });
  return {};
}

export async function ensureThreadRuntime(
  command: ExistingThreadRuntimeCommand,
  options: CommandDispatchOptions,
): Promise<RuntimeEntry> {
  const { resumeContext } = command;
  const entry = await requireResolvedWorkspaceForCommand({
    environmentId: command.environmentId,
    injectedSkillSources: resumeContext.injectedSkillSources,
    runtimeManager: options.runtimeManager,
    targetThreadId: command.threadId,
    workspaceContext: resumeContext.workspaceContext,
  });
  markTurnSubmitTraceSpan("skills.staged");

  const released =
    await options.runtimeManager.releaseThreadFromOtherEnvironments({
      activeTurn: command.type === "turn.submit" ? "interrupt" : "keep",
      environmentId: command.environmentId,
      threadId: command.threadId,
    });
  const [busyEnvironmentId] = released.activeTurnEnvironmentIds;
  if (busyEnvironmentId !== undefined) {
    throw new ExpectedCommandDispatchError(
      "thread_busy_in_other_environment",
      `Thread ${command.threadId} still runs a turn in environment ${busyEnvironmentId}`,
    );
  }
  await resumeThreadRuntimeIfMissing({ command, entry, options });
  markTurnSubmitTraceSpan("runtime.ready");
  return entry;
}

async function runSubmittedTurn(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
  options: CommandDispatchOptions,
  workspaceRoots: {
    additionalWorkspaceWriteRoots: readonly string[];
    additionalDirectories: readonly string[];
  },
): Promise<void> {
  const result = await entry.runtime.runTurn({
    ...workspaceRoots,
    threadId: command.threadId,
    input: command.input,
    clientRequestId: command.requestId,
    options: command.options,
    contributedEnv: resolveThreadContributedEnv(
      command.resumeContext.contributedEnv,
      options,
    ),
    instructions: command.resumeContext.instructions,
  });
  if (result.status === "unconfirmed") {
    throw new CommandDispatchError(
      TURN_START_UNCONFIRMED_ERROR_CODE,
      `The agent did not confirm the turn start for thread ${command.threadId} before the request timed out`,
    );
  }
}

async function steerSubmittedTurn(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
  options: CommandDispatchOptions,
  expectedTurnId: string,
  interrupt: boolean,
  workspaceRoots: {
    additionalWorkspaceWriteRoots: readonly string[];
    additionalDirectories: readonly string[];
  },
): Promise<void> {
  let targetTurnId = expectedTurnId;
  let activeTurnId: string | null = null;
  for (let attempt = 0; attempt < TURN_SUBMIT_STEER_ATTEMPTS; attempt += 1) {
    const result = await entry.runtime.steerTurn({
      ...workspaceRoots,
      threadId: command.threadId,
      expectedTurnId: targetTurnId,
      input: command.input,
      clientRequestId: command.requestId,
      options: command.options,
      interrupt,
      contributedEnv: resolveThreadContributedEnv(
        command.resumeContext.contributedEnv,
        options,
      ),
      instructions: command.resumeContext.instructions,
    });

    if (result.status === "steered") {
      return;
    }
    if (result.status === "unconfirmed") {
      throw new CommandDispatchError(
        STEER_UNCONFIRMED_ERROR_CODE,
        `The agent did not confirm the steer for turn ${targetTurnId} before the request timed out`,
      );
    }
    activeTurnId = result.activeTurnId;
    if (attempt === TURN_SUBMIT_STEER_ATTEMPTS - 1) {
      break;
    }
    const liveTurnId = await resolveLiveSubmittedTurnTarget(command, entry);
    if (liveTurnId === null) {
      return runSubmittedTurn(command, entry, options, workspaceRoots);
    }
    if (liveTurnId === targetTurnId) {
      break;
    }
    targetTurnId = liveTurnId;
  }

  throw new CommandDispatchError(
    STALE_TURN_ERROR_CODE,
    `Expected active turn ${targetTurnId} for thread ${command.threadId}, but active turn is ${activeTurnId ?? "none"}`,
  );
}

async function resolveLiveSubmittedTurnTarget(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
): Promise<string | null> {
  const activeTurnId = entry.runtime.getActiveTurnId(command.threadId);
  if (activeTurnId !== null) {
    return activeTurnId;
  }
  if (!entry.runtime.getLiveThreadIds().includes(command.threadId)) {
    return null;
  }
  const awaitedTurnId = await entry.runtime.waitForActiveTurn(
    command.threadId,
    {
      timeoutMs: TURN_SUBMIT_ACTIVE_TURN_WAIT_MS,
    },
  );
  if (awaitedTurnId !== null) {
    return awaitedTurnId;
  }
  const refreshedTurnId = entry.runtime.getActiveTurnId(command.threadId);
  if (refreshedTurnId !== null) {
    return refreshedTurnId;
  }
  if (entry.runtime.getLiveThreadIds().includes(command.threadId)) {
    throw new CommandDispatchError(
      COMPETING_TURN_ERROR_CODE,
      `Refusing to start a competing turn while ${command.threadId} is still starting`,
    );
  }
  return null;
}

async function resolveSubmittedTurnTarget(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
): Promise<string | null> {
  if (command.target.mode === "start") {
    return null;
  }
  if (
    command.target.mode === "steer" &&
    command.target.expectedTurnId !== null
  ) {
    return command.target.expectedTurnId;
  }
  return (
    (await resolveLiveSubmittedTurnTarget(command, entry)) ??
    command.target.expectedTurnId
  );
}

async function deliverSubmittedTurn(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
  options: CommandDispatchOptions,
): Promise<void> {
  const workspaceRoots =
    await options.runtimeManager.resolveThreadWorkspaceRoots({
      additionalWorkspaceFolders:
        command.resumeContext.additionalWorkspaceFolders,
      entry,
      threadId: command.threadId,
    });
  const resolvedTurnId = await resolveSubmittedTurnTarget(command, entry);
  if (command.target.mode === "start" || resolvedTurnId === null) {
    return runSubmittedTurn(command, entry, options, workspaceRoots);
  }
  return steerSubmittedTurn(
    command,
    entry,
    options,
    resolvedTurnId,
    command.target.interrupt,
    workspaceRoots,
  );
}

export async function submitTurn(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<"turn.submit">> {
  const staged = await stageThreadCommandInput({
    command,
    fetchProjectAttachment: options.fetchProjectAttachment,
    projectId: command.resumeContext.projectId,
    threadStorageRootPath: options.threadStorageRootPath,
  });
  markTurnSubmitTraceSpan("input.staged");
  const stagedCommand = {
    ...command,
    input: staged.input,
  };
  try {
    await resumeThreadRuntimeIfMissing({
      command: stagedCommand,
      entry,
      options,
    });
    await deliverSubmittedTurn(stagedCommand, entry, options);
  } catch (error) {
    if (!isUnconfirmedSubmitError(error)) {
      await cleanupAfterPostStagingFailure(staged.cleanup);
    }
    throw error;
  }
  markTurnSubmitTraceSpan("bridge.turnStarted");
  return { trace: currentTurnSubmitTrace() };
}
