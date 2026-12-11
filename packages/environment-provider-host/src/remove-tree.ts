import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const MAX_TREE_RETRIES = 5;
const TRANSIENT_RETRY_ERRORS = new Set(
  process.platform === "win32"
    ? ["EBUSY", "ENOTEMPTY", "EMFILE", "ENFILE", "EPERM"]
    : ["EBUSY", "ENOTEMPTY", "EMFILE", "ENFILE"],
);

function getErrorCode(error: unknown): string | null {
  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return null;
}

async function makeDirectoriesOwnerWritable(directory: string): Promise<void> {
  let stats;
  try {
    stats = await fs.lstat(directory);
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") return;
    throw error;
  }
  if (!stats.isDirectory()) return;
  try {
    await fs.chmod(directory, stats.mode | 0o700);
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") return;
    throw error;
  }
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await makeDirectoriesOwnerWritable(path.join(directory, entry.name));
    }
  }
}

export async function removeTree(target: string): Promise<void> {
  let repairedPermissions = false;
  let retries = 0;
  for (;;) {
    try {
      await fs.rm(target, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = getErrorCode(error);
      if (code === null) throw error;
      if (TRANSIENT_RETRY_ERRORS.has(code) && retries < MAX_TREE_RETRIES) {
        retries += 1;
        await sleep(retries * 100);
        continue;
      }
      if (!repairedPermissions && (code === "EACCES" || code === "EPERM")) {
        await makeDirectoriesOwnerWritable(target);
        repairedPermissions = true;
        retries = 0;
        continue;
      }
      throw error;
    }
  }
}
