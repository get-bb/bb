import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { withVcsProcessPriority } from "@bb/process-utils";
import { operationEnvironment } from "./operation-environment.js";
import {
  runEnvironmentHook,
  cancelEnvironmentHook,
  inspectEnvironmentCleanup,
} from "./command-handlers/environment-hook.js";
import {
  providerCliInstallEventSchema,
  type DesktopBrowserCommand,
  type DesktopBrowserResult,
  type HostDaemonCommand,
  type HostDaemonCommandResult,
  type HostDaemonContributedEnvEntry,
  type HostDaemonOnlineRpcCommand,
  type HostDaemonOnlineRpcCommandType,
  type HostDaemonOnlineRpcResult,
  type HostDaemonSettledCommandType,
  type ProviderCliInstallEvent,
  type ThreadStopAim,
} from "@bb/host-daemon-contract";
import type { AgentRuntime, AgentRuntimeBridgeLaunch } from "@bb/agent-runtime";
import semver from "semver";
import {
  ExpectedCommandDispatchError,
  getErrorCode,
  resolveRuntimeBridgeLaunch,
  type CommandOf,
  type CommandDispatchOptions,
} from "./command-dispatch-support.js";
import {
  cancelEnvironmentProvision,
  provisionEnvironment,
} from "./command-handlers/environment.js";
import {
  inspectHostGitCheckout,
  inspectHostGitSource,
  listHostBranchOptions,
} from "./command-handlers/host-branches.js";
import {
  installGlobalSkills,
  readGlobalSkillsStatus,
} from "./command-handlers/install-global-skills.js";
import { listHostCommands } from "./command-handlers/list-commands.js";
import {
  deleteHostSkill,
  listHostSkills,
  writeHostSkill,
} from "./command-handlers/list-skills.js";
import {
  browseHostDirectory,
  checkHostPathsExist,
  listHostFiles,
  listHostPaths,
  readHostFile,
  readHostFileChunk,
} from "./command-handlers/host-files.js";
import { writeHostFile } from "./command-handlers/file-write.js";
import { discoverRepos } from "./command-handlers/discover-repos.js";
import { findGitRepos } from "./command-handlers/find-git-repos.js";
import {
  mkdirHostPath,
  moveHostPath,
  removeHostPath,
} from "./command-handlers/path-mutations.js";
import { resolveInteractiveRequest } from "./command-handlers/interactive.js";
import { pickHostFolder } from "./command-handlers/native-folder-picker.js";
import {
  ProviderInstallationInProgressError,
  streamProviderInstallation,
} from "./provider-installation.js";
import type {
  ProviderInstallationStatus,
  ProviderInstallationVerification,
} from "@bb/provider-bridge-protocol";
import {
  discardThreadRewind,
  deleteThreadStorage,
  ensureThreadRuntime,
  prepareThreadRewind,
  startThread,
  submitTurn,
} from "./command-handlers/thread.js";
import {
  cloneProject,
  inspectProjectPath,
  resolveProjectCloneDefaultPath,
} from "./command-handlers/project.js";
import { requireResolvedWorkspaceForCommand } from "./workspace-resolution.js";
import { userExecutableProcessOptions } from "./user-executable-env.js";
import type { ServerMoveService } from "./server-move/service.js";
import { readWorkspaceAgentContext } from "./command-handlers/workspace-agent-context.js";
import { WorkspaceError } from "bb-environment-provider-host/workspace-git";

const THREAD_STOP_ACTIVE_TURN_WAIT_MS = 5_000;

type RuntimeStopCommand =
  | CommandOf<"thread.stop">
  | CommandOf<"thread.storage.delete">;

function isStopAimedAtActiveTurn(
  runtime: AgentRuntime,
  threadId: string,
  aim: ThreadStopAim,
): boolean {
  const activeTurnId = runtime.getActiveTurnId(threadId);
  if (activeTurnId === null) {
    return true;
  }
  return (
    activeTurnId === aim.turnId ||
    runtime
      .getActiveTurnRequestIds(threadId)
      .some((requestId) => aim.requestIds.includes(requestId))
  );
}

async function stopThreadRuntime(
  command: RuntimeStopCommand,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<"thread.stop">> {
  const released =
    await options.runtimeManager.releaseThreadFromOtherEnvironments({
      activeTurn: "interrupt",
      environmentId: command.environmentId,
      threadId: command.threadId,
    });
  const entry = await options.runtimeManager.getOrAwait(command.environmentId);
  if (!entry) {
    await options.eventSink.flush();
    return { providerCheckpointId: released.providerCheckpointId };
  }
  let providerCheckpointId = released.providerCheckpointId;
  if (entry.runtime.hasThread(command.threadId)) {
    if (
      command.type === "thread.stop" &&
      command.intent === "release" &&
      entry.runtime.getActiveTurnId(command.threadId) !== null
    ) {
      await options.eventSink.flush();
      return { providerCheckpointId, activeTurnRetained: true };
    }
    if (command.type !== "thread.stop" || command.intent !== "release") {
      await entry.runtime.waitForActiveTurn(command.threadId, {
        timeoutMs: THREAD_STOP_ACTIVE_TURN_WAIT_MS,
      });
    }
    if (
      command.type === "thread.stop" &&
      command.aimedAt !== null &&
      !isStopAimedAtActiveTurn(entry.runtime, command.threadId, command.aimedAt)
    ) {
      await options.eventSink.flush();
      return { providerCheckpointId, activeTurnRetained: true };
    }
    const result = await entry.runtime.stopThread({
      threadId: command.threadId,
    });
    providerCheckpointId = result.providerCheckpointId ?? providerCheckpointId;
  }
  await options.eventSink.flush();
  return { providerCheckpointId };
}

export {
  getErrorCode,
  type CommandDispatchOptions,
} from "./command-dispatch-support.js";

type CommandHandlerMap = {
  [TType in HostDaemonSettledCommandType]: (
    command: Extract<HostDaemonCommand, { type: TType }>,
    options: CommandDispatchOptions,
  ) => Promise<HostDaemonCommandResult<TType>>;
};

type OnlineRpcHandlerMap = {
  [TType in HostDaemonOnlineRpcCommandType]: (
    command: Extract<HostDaemonOnlineRpcCommand, { type: TType }>,
    options: CommandDispatchOptions,
    signal: AbortSignal,
  ) => Promise<HostDaemonOnlineRpcResult<TType>>;
};

function throwExpectedWorkspacePathNotFoundOrRethrow(error: unknown): never {
  if (error instanceof WorkspaceError && error.code === "path_not_found") {
    throw new ExpectedCommandDispatchError(error.code, error.message);
  }
  throw error;
}

async function isMissingWorkspaceError(
  error: unknown,
  workspacePath: string,
): Promise<boolean> {
  const code = getErrorCode(error);
  if (code !== "missing_executable" && code !== "path_not_found") {
    return false;
  }
  try {
    return !(await stat(workspacePath)).isDirectory();
  } catch (error) {
    return (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    );
  }
}

function providerCliEnvFromShellEnv(
  shellEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return shellEnv.PATH ? { ...process.env, PATH: shellEnv.PATH } : process.env;
}

function handleProviderCliInstallEventLine(
  line: string,
  events: ProviderCliInstallEvent[],
): void {
  const trimmedLine = line.trim();
  if (trimmedLine.length === 0) {
    return;
  }
  events.push(providerCliInstallEventSchema.parse(JSON.parse(trimmedLine)));
}

function collectProviderCliInstallEventLines(
  buffer: string,
  events: ProviderCliInstallEvent[],
): string {
  const lines = buffer.split(/\r?\n/u);
  const lastLine = lines.pop();
  for (const line of lines) {
    handleProviderCliInstallEventLine(line, events);
  }
  return lastLine ?? "";
}

async function readProviderCliInstallEvents(
  stream: ReadableStream<Uint8Array>,
): Promise<ProviderCliInstallEvent[]> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const events: ProviderCliInstallEvent[] = [];
  let buffer = "";

  while (true) {
    const result = await reader.read();
    if (result.done) {
      break;
    }
    const text = decoder.decode(result.value, { stream: true });
    buffer += text;
    if (text.includes("\n")) {
      buffer = collectProviderCliInstallEventLines(buffer, events);
    }
  }

  buffer += decoder.decode();
  handleProviderCliInstallEventLine(buffer, events);
  return events;
}

function failProviderInstallationVerification(args: {
  providerId: string;
  events: ProviderCliInstallEvent[];
  message: string;
}): ProviderCliInstallEvent[] {
  const verifiedEvents = [...args.events];
  const completedIndex = verifiedEvents.findIndex(
    (event) => event.type === "completed" && event.success,
  );
  const completedEvent = verifiedEvents[completedIndex];
  if (completedEvent?.type !== "completed") {
    return args.events;
  }
  verifiedEvents[completedIndex] = { ...completedEvent, success: false };
  verifiedEvents.splice(completedIndex, 0, {
    type: "error",
    provider: args.providerId,
    message: args.message,
  });
  return verifiedEvents;
}

function installationVerificationPassed(
  verification: ProviderInstallationVerification,
  status: ProviderInstallationStatus,
): boolean {
  switch (verification.kind) {
    case "installed":
      return status.installed;
    case "version_at_least": {
      const actual =
        status.currentVersion === null
          ? null
          : semver.valid(status.currentVersion);
      const expected = semver.valid(verification.version);
      return (
        actual !== null && expected !== null && semver.gte(actual, expected)
      );
    }
    case "version_changed": {
      const actual = status.currentVersion;
      if (actual === null) return false;
      const parsedActual = semver.valid(actual);
      const parsedPrevious = semver.valid(verification.previousVersion);
      return parsedActual !== null && parsedPrevious !== null
        ? semver.gt(parsedActual, parsedPrevious)
        : actual !== verification.previousVersion;
    }
  }
  return false;
}

function expectedInstallationResult(
  verification: ProviderInstallationVerification,
): string {
  switch (verification.kind) {
    case "installed":
      return "an installed CLI";
    case "version_at_least":
      return `version ${verification.version} or newer`;
    case "version_changed":
      return `a version other than ${verification.previousVersion}`;
  }
}

function installationVerificationFailureMessage(args: {
  providerId: string;
  action: "install" | "update";
  verification: ProviderInstallationVerification;
  status: ProviderInstallationStatus;
}): string {
  const { status } = args;
  const executable = status.executablePath ?? status.executableName;
  const found = !status.installed
    ? `no ${status.executableName} executable was found`
    : status.currentVersion === null
      ? `${executable} did not report a version`
      : `${executable} reports ${status.currentVersion}`;
  const shadowed =
    status.installSource === "external" &&
    status.npmGlobalPackageVersion !== null &&
    status.npmGlobalPackageVersion !== status.currentVersion
      ? ` npm's global ${status.npmPackageName ?? args.providerId} is ${status.npmGlobalPackageVersion}, so a different installation earlier on PATH is still in use.`
      : "";
  return `${args.providerId} ${args.action} exited successfully, but the provider could not verify the installed result: expected ${expectedInstallationResult(args.verification)}, but ${found}.${shadowed}`;
}

async function runProviderInstallationOnHost(
  command: CommandOf<"provider.installation.run">,
  options: CommandDispatchOptions,
): Promise<HostDaemonOnlineRpcResult<"provider.installation.run">> {
  try {
    const env = providerCliEnvFromShellEnv(
      options.runtimeManager.getShellEnv(),
    );
    const bridgeLaunch = await resolveRuntimeBridgeLaunch(
      command.bridgeLaunch,
      options,
    );
    const maintenanceArgs = {
      providerId: command.providerId,
      bridgeLaunch,
      contributedEnv: command.contributedEnv,
    };
    const run = await options.providerInstallationRun({
      ...maintenanceArgs,
      action: command.action,
    });
    if (!run.available) {
      return {
        events: [
          {
            type: "error",
            provider: command.providerId,
            message: run.message,
          },
        ],
      };
    }
    const stream =
      options.streamProviderInstallation ?? streamProviderInstallation;
    let events = await readProviderCliInstallEvents(
      stream({
        providerId: command.providerId,
        plan: run.command,
        env,
      }),
    );
    if (events.some((event) => event.type === "completed" && event.success)) {
      try {
        const status =
          await options.providerInstallationStatus(maintenanceArgs);
        if (!installationVerificationPassed(run.verification, status)) {
          events = failProviderInstallationVerification({
            providerId: command.providerId,
            events,
            message: installationVerificationFailureMessage({
              providerId: command.providerId,
              action: command.action,
              verification: run.verification,
              status,
            }),
          });
        }
      } catch {
        events = failProviderInstallationVerification({
          providerId: command.providerId,
          events,
          message: `${command.providerId} ${command.action} exited successfully, but its installation status could not be verified.`,
        });
      }
    }
    if (events.some((event) => event.type === "completed" && event.success)) {
      await options.runtimeManager.invalidateProviderMaintenanceRuntime();
    }
    return { events };
  } catch (error) {
    if (error instanceof ProviderInstallationInProgressError) {
      return {
        events: [
          {
            type: "error",
            provider: command.providerId,
            message: error.message,
          },
        ],
      };
    }
    throw error;
  }
}

async function withRetainedThreadEnvironment<TResult>(
  command: CommandOf<
    | "thread.rewind.discard"
    | "thread.rewind.prepare"
    | "thread.start"
    | "turn.submit"
  >,
  options: CommandDispatchOptions,
  work: () => Promise<TResult>,
): Promise<TResult> {
  const release =
    await options.runtimeManager.retainEnvironmentForThreadCommand(
      command.environmentId,
      command.threadId,
    );
  try {
    return await work();
  } finally {
    release();
  }
}

function requireServerMove(options: CommandDispatchOptions): ServerMoveService {
  if (!options.serverMove) {
    throw new Error("Server move is unavailable on this daemon");
  }
  return options.serverMove;
}

async function forwardDesktopBrowserCommand<
  TCommand extends DesktopBrowserCommand,
>(
  command: TCommand,
  options: CommandDispatchOptions,
): Promise<DesktopBrowserResult<TCommand["type"]>> {
  if (!options.desktopBrowserBroker)
    throw new Error("Desktop browser broker unavailable");
  return options.desktopBrowserBroker.request(command);
}

async function withResolvedBridgeLaunch<TResult>(
  command: CommandOf<"provider.list_models" | "provider.health">,
  options: CommandDispatchOptions,
  call: (args: {
    providerId: string;
    bridgeLaunch: AgentRuntimeBridgeLaunch;
    cwd?: string;
    contributedEnv: readonly HostDaemonContributedEnvEntry[];
  }) => Promise<TResult>,
): Promise<TResult> {
  const bridgeLaunch = await resolveRuntimeBridgeLaunch(
    command.bridgeLaunch,
    options,
  );
  return call({
    providerId: command.providerId,
    ...(command.cwd !== undefined ? { cwd: command.cwd } : {}),
    bridgeLaunch,
    contributedEnv: command.contributedEnv,
  });
}

const commandHandlers: CommandHandlerMap = {
  "thread.rewind.discard": (command, options) =>
    withRetainedThreadEnvironment(command, options, () =>
      discardThreadRewind(command, options),
    ),
  "thread.rewind.prepare": (command, options) =>
    withRetainedThreadEnvironment(command, options, () =>
      prepareThreadRewind(command, options),
    ),
  "thread.start": (command, options) =>
    withRetainedThreadEnvironment(command, options, () =>
      startThread(command, options),
    ),
  "turn.submit": (command, options) =>
    withRetainedThreadEnvironment(command, options, async () => {
      const entry = await ensureThreadRuntime(command, options);
      return submitTurn(command, entry, options);
    }),
  "thread.stop": stopThreadRuntime,
  "thread.storage.delete": async (command, options) => {
    const result = await stopThreadRuntime(command, options);
    await deleteThreadStorage(command, options);
    return result;
  },
  "thread.goal.clear": async (command, options) => {
    const entry = await ensureThreadRuntime(command, options);
    const result = await entry.runtime.clearThreadGoal({
      threadId: command.threadId,
    });
    await options.eventSink.flush();
    return result;
  },
  "thread.plan.cancel": async (command, options) => {
    const owners = options.runtimeManager.listThreadOwnerEntries(
      command.threadId,
    );
    if (owners.length === 0) {
      throw new ExpectedCommandDispatchError(
        "unknown_thread_runtime",
        `No provider runtime available for thread ${command.threadId}`,
      );
    }
    const owner = owners.find(
      (entry) =>
        entry.runtime.getActiveTurnId(command.threadId) ===
        command.expectedTurnId,
    );
    if (!owner) {
      return { cancelled: false };
    }
    await owner.runtime.stopThread({ threadId: command.threadId });
    await options.eventSink.flush();
    return { cancelled: true };
  },
  "thread.background_task.stop": async (command, options) => {
    const owners = options.runtimeManager.listThreadOwnerEntries(
      command.threadId,
    );
    if (owners.length === 0) {
      throw new ExpectedCommandDispatchError(
        "unknown_thread_runtime",
        `No provider runtime available for thread ${command.threadId}`,
      );
    }
    for (const owner of owners) {
      const result = await owner.runtime.stopBackgroundTask({
        threadId: command.threadId,
        itemId: command.itemId,
      });
      if (result.stopped) {
        await options.eventSink.flush();
        return result;
      }
    }
    return { stopped: false };
  },
  "thread.rename": async (command, options) => {
    const entry = await options.runtimeManager.getOrAwait(
      command.environmentId,
    );
    if (!entry) {
      return {};
    }
    await entry.runtime.renameThread({
      threadId: command.threadId,
      title: command.title,
    });
    return {};
  },
  "thread.archive": async (command, options) => {
    const bridgeLaunch = await resolveRuntimeBridgeLaunch(
      command.bridgeLaunch,
      options,
    );
    const archiveThread = (runtime: AgentRuntime) =>
      runtime.archiveThread({
        threadId: command.threadId,
        providerId: command.providerId,
        providerThreadId: command.providerThreadId,
        bridgeLaunch,
      });
    try {
      const entry = await requireResolvedWorkspaceForCommand({
        environmentId: command.environmentId,
        runtimeManager: options.runtimeManager,
        workspaceContext: command.workspaceContext,
      });
      await archiveThread(entry.runtime);
    } catch (error) {
      if (
        !(await isMissingWorkspaceError(
          error,
          command.workspaceContext.workspacePath,
        ))
      ) {
        throw error;
      }
      await options.runtimeManager.withProviderMaintenanceRuntime(
        { dataDir: options.dataDir },
        archiveThread,
      );
    }
    return {};
  },
  "thread.unarchive": async (command, options) => {
    const bridgeLaunch = await resolveRuntimeBridgeLaunch(
      command.bridgeLaunch,
      options,
    );
    await options.runtimeManager.withProviderMaintenanceRuntime(
      { dataDir: options.dataDir },
      (runtime) =>
        runtime.unarchiveThread({
          threadId: command.threadId,
          providerId: command.providerId,
          providerThreadId: command.providerThreadId,
          bridgeLaunch,
        }),
    );
    return {};
  },
  "interactive.resolve": resolveInteractiveRequest,
  "environment.attach": provisionEnvironment,
  "project.clone": (command, options) =>
    cloneProject({
      dataDir: options.dataDir,
      projectSlug: command.projectSlug,
      env: operationEnvironment(
        command.contributedEnv,
        {
          ...process.env,
          ...options.runtimeManager.getShellEnv(),
        },
        true,
      ),
      remoteUrl: command.remoteUrl,
      onProgress: (text) =>
        options.emitEnvironmentHookProgress?.({
          type: "environment.hook.progress",
          operationId: command.operationId,
          entry: {
            type: "output",
            key: "clone-output",
            text,
            status: null,
            startedAt: null,
            metadata: null,
          },
        }),
      ...userExecutableProcessOptions(options.runtimeManager.getShellEnv()),
      ...(command.targetPath !== undefined
        ? { targetPath: command.targetPath }
        : {}),
    }),
  "environment.attach.cancel": cancelEnvironmentProvision,
  "workspace.commit": async (command, options) => {
    const entry = await requireResolvedWorkspaceForCommand({
      environmentId: command.environmentId,
      requireGit: true,
      runtimeManager: options.runtimeManager,
      workspaceContext: command.workspaceContext,
    });
    return entry.workspace.commit({
      message: command.message,
      noVerify: true,
    });
  },
};

const onlineRpcHandlers: OnlineRpcHandlerMap = {
  "desktop.broker.prove": async (command, options) => {
    if (!options.desktopBrowserBroker)
      throw new Error("Desktop browser broker unavailable");
    return options.desktopBrowserBroker.prove(command.challenge);
  },
  "environment.hook.run": runEnvironmentHook,
  "environment.hook.cancel": cancelEnvironmentHook,
  "environment.inspect_cleanup": inspectEnvironmentCleanup,
  "desktop.browser.list_instances": forwardDesktopBrowserCommand,
  "desktop.browser.list_tabs": forwardDesktopBrowserCommand,
  "desktop.browser.create_tab": forwardDesktopBrowserCommand,
  "desktop.browser.reveal_tab": forwardDesktopBrowserCommand,
  "desktop.browser.close_tab": forwardDesktopBrowserCommand,
  "desktop.browser.capture_tab": forwardDesktopBrowserCommand,
  "desktop.browser.acquire_control": forwardDesktopBrowserCommand,
  "desktop.browser.open_connection": forwardDesktopBrowserCommand,
  "desktop.browser.release_control": forwardDesktopBrowserCommand,
  "desktop.browser.list_import_sources": forwardDesktopBrowserCommand,
  "desktop.browser.import_cookies": forwardDesktopBrowserCommand,
  "connect-tunnel.ensure-identity": async (_command, options) => {
    if (!options.ensureConnectTunnelIdentity) {
      throw new Error("bb connect tunnel identity is unavailable");
    }
    return options.ensureConnectTunnelIdentity();
  },
  "host.list_files": (command, _options, signal) =>
    listHostFiles(command, signal),
  "host.list_paths": (command, _options, signal) =>
    listHostPaths(command, signal),
  "host.mkdir": mkdirHostPath,
  "host.move_path": moveHostPath,
  "host.remove_path": removeHostPath,
  "host.browse_directory": browseHostDirectory,
  "host.paths_exist": checkHostPathsExist,
  "host.find_git_repos": findGitRepos,
  "project.inspect": async (command, options) =>
    inspectProjectPath(
      command.path,
      userExecutableProcessOptions(options.runtimeManager.getShellEnv()),
    ),
  "project.clone_default_path": async (command, options) => ({
    path: resolveProjectCloneDefaultPath(options.dataDir, command.projectSlug),
  }),
  "host.pick_folder": pickHostFolder,
  "plugin.host.call": async () => {
    throw new Error("plugin.host.call must be routed by CommandRouter");
  },
  "plugin.host.cancel": async () => {
    throw new Error("plugin.host.cancel must be routed by CommandRouter");
  },
  "plugin.host.dispose": async () => {
    throw new Error("plugin.host.dispose must be routed by CommandRouter");
  },
  "host.list_commands": listHostCommands,
  "host.list_skills": listHostSkills,
  "host.read_workspace_agent_context": readWorkspaceAgentContext,
  "host.delete_skill": deleteHostSkill,
  "host.write_skill": writeHostSkill,
  "host.install_global_skills": installGlobalSkills,
  "host.global_skills_status": async (command) =>
    readGlobalSkillsStatus(command, {}),
  "host.inspect_git_checkout": inspectHostGitCheckout,
  "host.inspect_git_source": inspectHostGitSource,
  "host.list_branch_options": listHostBranchOptions,
  "host.read_file": readHostFile,
  "host.read_file_chunk": readHostFileChunk,
  "host.write_file": writeHostFile,
  "provider.list_models": (command, options) =>
    withResolvedBridgeLaunch(command, options, (args) =>
      options.listModels({
        ...args,
        contributedEnv: command.contributedEnv,
        ...(command.selectedModel === undefined
          ? {}
          : { selectedModel: command.selectedModel }),
      }),
    ),
  "provider.list_commands": async (command, options) => {
    const cwd =
      command.cwd ?? path.join(options.dataDir, "provider-command-catalog");
    if (command.cwd === null) {
      await mkdir(cwd, { recursive: true });
    }
    return options.listCommands({
      providerId: command.providerId,
      bridgeLaunch: await resolveRuntimeBridgeLaunch(
        command.bridgeLaunch,
        options,
      ),
      cwd,
      contributedEnv: command.contributedEnv,
    });
  },
  "provider.health": (command, options) =>
    withResolvedBridgeLaunch(command, options, (args) =>
      options.providerHealth(args),
    ),
  "provider.usage": async (command, options) =>
    options.providerUsage({
      providerId: command.providerId,
      bridgeLaunch: await resolveRuntimeBridgeLaunch(
        command.bridgeLaunch,
        options,
      ),
    }),
  "host.discover_repos": (command, _options, signal) =>
    discoverRepos({
      maxDepth: command.maxDepth,
      sinceDays: command.sinceDays,
      limit: command.limit,
      signal,
    }),
  "provider.installation.status": async (command, options) => {
    const bridgeLaunch = await resolveRuntimeBridgeLaunch(
      command.bridgeLaunch,
      options,
    );
    return options.providerInstallationStatus({
      providerId: command.providerId,
      bridgeLaunch,
      contributedEnv: command.contributedEnv,
    });
  },
  "provider.installation.run": runProviderInstallationOnHost,
  "server_move.inspect": (command, options) =>
    requireServerMove(options).inspect(command),
  "server_move.probe": (command, options) =>
    requireServerMove(options).probe(command),
  "server_move.prepare": (command, options) =>
    requireServerMove(options).prepare(command),
  "server_move.activate": (command, options) =>
    requireServerMove(options).activate(command),
  "server_move.abort": (command, options) =>
    requireServerMove(options).abort(command),
  "server_move.delete_old_copy": (_command, options) =>
    requireServerMove(options).deleteOldCopy(),
};

export async function dispatchCommand<
  TType extends HostDaemonSettledCommandType,
>(
  command: Extract<HostDaemonCommand, { type: TType }>,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<TType>> {
  try {
    return await withVcsProcessPriority("interactive", () =>
      commandHandlers[command.type](command, options),
    );
  } catch (error) {
    const workspaceContext =
      "workspaceContext" in command
        ? command.workspaceContext
        : "resumeContext" in command
          ? command.resumeContext.workspaceContext
          : null;
    if (
      command.type !== "thread.archive" &&
      workspaceContext !== null &&
      (await isMissingWorkspaceError(error, workspaceContext.workspacePath))
    ) {
      throw new ExpectedCommandDispatchError(
        "path_not_found",
        `Folder does not exist: ${workspaceContext.workspacePath}`,
      );
    }
    throwExpectedWorkspacePathNotFoundOrRethrow(error);
  }
}

export async function dispatchOnlineRpcCommand<
  TType extends HostDaemonOnlineRpcCommandType,
>(
  command: Extract<HostDaemonOnlineRpcCommand, { type: TType }>,
  options: CommandDispatchOptions,
  signal: AbortSignal,
): Promise<HostDaemonOnlineRpcResult<TType>> {
  try {
    return await withVcsProcessPriority("interactive", () =>
      onlineRpcHandlers[command.type](command, options, signal),
    );
  } catch (error) {
    throwExpectedWorkspacePathNotFoundOrRethrow(error);
  }
}
