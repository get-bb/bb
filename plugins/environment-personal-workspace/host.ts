import { chmod, lstat, mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  experimental_defineHostEntry,
  experimental_killProcessesWithCwdUnder,
} from "@get-bb/plugin-sdk/host";
import { personalWorkspaceHostContract } from "./contract.js";
import {
  assertRemovableWorkspacePath,
  resolveWorkspacePath,
} from "./host/paths.js";

function isFsErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

async function makeOwnerWritable(target: string): Promise<void> {
  let stats;
  try {
    stats = await lstat(target);
  } catch (error) {
    if (isFsErrorCode(error, "ENOENT")) return;
    throw error;
  }
  if (stats.isSymbolicLink()) return;
  const isDirectory = stats.isDirectory();
  await chmod(target, stats.mode | (isDirectory ? 0o700 : 0o600));
  if (!isDirectory) return;
  for (const name of await readdir(target)) {
    await makeOwnerWritable(join(target, name));
  }
}

async function removeWorkspaceTree(target: string): Promise<void> {
  try {
    await rm(target, { recursive: true, force: true });
  } catch (error) {
    if (!isFsErrorCode(error, "EACCES") && !isFsErrorCode(error, "EPERM")) {
      throw error;
    }
    await makeOwnerWritable(target);
    await rm(target, { recursive: true, force: true });
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export function createPersonalWorkspaceHostEntry() {
  return experimental_defineHostEntry({
    contract: personalWorkspaceHostContract,
    handlers: {
      async createWorkspace(input, context) {
        const target = resolveWorkspacePath({
          dataDir: context.experimental_paths.dataDir,
          pathKey: input.pathKey,
        });
        await mkdir(target, { recursive: true });
        return { path: target };
      },

      async removeWorkspace(input, context) {
        const target =
          input.path === null
            ? resolveWorkspacePath({
                dataDir: context.experimental_paths.dataDir,
                pathKey: input.pathKey,
              })
            : assertRemovableWorkspacePath({
                dataDir: context.experimental_paths.dataDir,
                path: input.path,
              });
        const existed = await pathExists(target);
        if (existed) {
          await experimental_killProcessesWithCwdUnder({
            directories: [target],
          });
        }
        await removeWorkspaceTree(target);
        return { removed: existed };
      },
    },
  });
}

export default createPersonalWorkspaceHostEntry();
