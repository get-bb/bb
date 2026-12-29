import type { HostDaemonOnlineRpcCommand } from "@bb/host-daemon-contract";
import { withVcsProcessPriority } from "@bb/process-utils";
import {
  getErrorCode,
  isExpectedCommandDispatchError,
} from "./command-dispatch-support.js";
import { discoverRepos } from "./command-handlers/discover-repos.js";
import { findGitRepos } from "./command-handlers/find-git-repos.js";
import { listHostFiles, listHostPaths } from "./command-handlers/host-files.js";
import {
  folderWalkRequestSchema,
  type FolderWalkReply,
} from "./folder-walk-messages.js";

const STUCK_READ_GRACE_MS = 1_000;

const walks = new Map<number, AbortController>();
let stuckCheck: NodeJS.Timeout | undefined;

function reply(message: FolderWalkReply): void {
  process.send?.(message);
}

function walk(
  command: HostDaemonOnlineRpcCommand,
  signal: AbortSignal,
): Promise<unknown> {
  switch (command.type) {
    case "host.discover_repos":
      return discoverRepos({
        maxDepth: command.maxDepth,
        sinceDays: command.sinceDays,
        limit: command.limit,
        signal,
      });
    case "host.find_git_repos":
      return findGitRepos(command, signal);
    case "host.list_files":
      return listHostFiles(command, signal);
    case "host.list_paths":
      return listHostPaths(command, signal);
    default:
      throw new Error(`${command.type} does not walk folders`);
  }
}

function hasUnfinishedReads(): boolean {
  return process
    .getActiveResourcesInfo()
    .some((resource) => resource.startsWith("FSReq"));
}

async function run(
  id: number,
  command: HostDaemonOnlineRpcCommand,
): Promise<void> {
  const controller = new AbortController();
  walks.set(id, controller);
  clearTimeout(stuckCheck);
  try {
    const result = await withVcsProcessPriority("interactive", () =>
      walk(command, controller.signal),
    );
    reply({ type: "done", id, result });
  } catch (error) {
    reply({
      type: "failed",
      id,
      code: getErrorCode(error),
      message: error instanceof Error ? error.message : String(error),
      expected: isExpectedCommandDispatchError(error),
    });
  } finally {
    walks.delete(id);
    if (walks.size === 0) {
      stuckCheck = setTimeout(() => {
        if (hasUnfinishedReads()) reply({ type: "stuck" });
      }, STUCK_READ_GRACE_MS);
    }
  }
}

process.on("message", (message) => {
  const request = folderWalkRequestSchema.parse(message);
  if (request.type === "cancel") {
    walks.get(request.id)?.abort();
    return;
  }
  void run(request.id, request.command);
});

process.on("disconnect", () => {
  process.kill(process.pid, "SIGKILL");
});
