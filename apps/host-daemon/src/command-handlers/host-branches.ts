import path from "node:path";
import type { HostDaemonOnlineRpcResult } from "@bb/host-daemon-contract";
import {
  CommandDispatchError,
  ExpectedCommandDispatchError,
  type CommandDispatchOptions,
  type CommandOf,
} from "../command-dispatch-support.js";
import { userExecutableProcessOptions } from "../user-executable-env.js";
import type { WorkspaceGitOperation } from "@bb/domain";
import {
  listBranchOptions,
  refreshRemoteBranches,
} from "bb-environment-provider-host/branch-options";
import {
  getWorkspaceGitOperation,
  hasUncommittedChanges,
  readCheckoutRef,
  readDefaultBranchRefs,
  readGitRepo,
} from "bb-environment-provider-host/workspace-git";

const NO_GIT_OPERATION: WorkspaceGitOperation = { kind: "none" };

function gitInspectionCancelledError(): ExpectedCommandDispatchError {
  return new ExpectedCommandDispatchError(
    "cancelled",
    "Git inspection was cancelled",
  );
}

async function stopWhenCancelled<T>(
  signal: AbortSignal | undefined,
  read: () => Promise<T>,
): Promise<T> {
  if (signal?.aborted) throw gitInspectionCancelledError();
  try {
    return await read();
  } catch (error) {
    if (signal?.aborted) throw gitInspectionCancelledError();
    throw error;
  }
}

export async function listHostBranchOptions(
  command: CommandOf<"host.list_branch_options">,
  options?: Pick<CommandDispatchOptions, "runtimeManager">,
  signal?: AbortSignal,
): Promise<HostDaemonOnlineRpcResult<"host.list_branch_options">> {
  if (!path.isAbsolute(command.path)) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }

  return stopWhenCancelled(signal, () =>
    listBranchOptions({
      ...command,
      ...userExecutableProcessOptions(
        options?.runtimeManager.getShellEnv() ?? {},
      ),
      ...(signal === undefined ? {} : { signal }),
    }),
  );
}

export async function inspectHostGitCheckout(
  command: CommandOf<"host.inspect_git_checkout">,
  options?: Pick<CommandDispatchOptions, "runtimeManager">,
): Promise<HostDaemonOnlineRpcResult<"host.inspect_git_checkout">> {
  if (!path.isAbsolute(command.path)) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }

  const gitProcessOptions = userExecutableProcessOptions(
    options?.runtimeManager.getShellEnv() ?? {},
  );
  const repo = await readGitRepo(command.path, gitProcessOptions);
  if (repo === null) {
    return {
      checkout: { kind: "unknown", reason: "Path is not a git repository" },
    };
  }
  return { checkout: await readCheckoutRef(repo, gitProcessOptions) };
}

export async function inspectHostGitSource(
  command: CommandOf<"host.inspect_git_source">,
  options?: Pick<CommandDispatchOptions, "runtimeManager">,
  signal?: AbortSignal,
): Promise<HostDaemonOnlineRpcResult<"host.inspect_git_source">> {
  if (!path.isAbsolute(command.path)) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }

  return stopWhenCancelled(signal, () =>
    readHostGitSource(command, options, signal),
  );
}

async function readHostGitSource(
  command: CommandOf<"host.inspect_git_source">,
  options: Pick<CommandDispatchOptions, "runtimeManager"> | undefined,
  signal: AbortSignal | undefined,
): Promise<HostDaemonOnlineRpcResult<"host.inspect_git_source">> {
  const detachedOptions = userExecutableProcessOptions(
    options?.runtimeManager.getShellEnv() ?? {},
  );
  const gitProcessOptions =
    signal === undefined ? detachedOptions : { ...detachedOptions, signal };
  const repo = await readGitRepo(command.path, gitProcessOptions);
  if (repo === null) {
    return {
      checkout: { kind: "unknown", reason: "Path is not a git repository" },
      defaultBranch: null,
      defaultBranchRelation: null,
      defaultWorktreeBaseBranch: null,
      isWorktree: false,
      hasUncommittedChanges: false,
      operation: { kind: "none" },
      originDefaultBranch: null,
    };
  }

  if (command.remoteRefresh === "blocking") {
    await refreshRemoteBranches(repo, gitProcessOptions, "blocking");
  } else {
    void refreshRemoteBranches(repo, detachedOptions, "background").catch(
      () => undefined,
    );
  }

  const isWorkTree = repo.kind === "work-tree";
  const [checkout, defaultRefs, dirty, operation] = await Promise.all([
    readCheckoutRef(repo, gitProcessOptions),
    readDefaultBranchRefs(repo, gitProcessOptions),
    isWorkTree ? hasUncommittedChanges(repo.path, gitProcessOptions) : false,
    isWorkTree
      ? getWorkspaceGitOperation(repo, gitProcessOptions)
      : NO_GIT_OPERATION,
  ]);
  const defaultBranch = defaultRefs.defaultBranch;
  const originDefaultBranch = defaultRefs.originDefaultBranch;
  return {
    checkout,
    defaultBranch: defaultBranch ?? null,
    defaultBranchRelation: defaultRefs.defaultBranchRelation ?? null,
    defaultWorktreeBaseBranch: defaultRefs.baseBranch?.ref ?? null,
    isWorktree: isWorkTree && repo.isLinkedWorktree,
    hasUncommittedChanges: dirty,
    operation,
    originDefaultBranch: originDefaultBranch ?? null,
  };
}
