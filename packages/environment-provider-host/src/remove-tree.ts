import fs from "node:fs/promises";
import path from "node:path";

function isPermissionError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "EACCES" || error.code === "EPERM")
  );
}

async function makeDirectoriesOwnerWritable(directory: string): Promise<void> {
  const stats = await fs.lstat(directory);
  if (!stats.isDirectory()) return;
  await fs.chmod(directory, stats.mode | 0o700);
  for (const entry of await fs.readdir(directory, { withFileTypes: true }))
    if (entry.isDirectory())
      await makeDirectoriesOwnerWritable(path.join(directory, entry.name));
}

export async function removeTree(target: string): Promise<void> {
  const options = {
    recursive: true,
    force: true,
    maxRetries: process.platform === "win32" ? 5 : 0,
  };
  try {
    await fs.rm(target, options);
  } catch (error) {
    if (!isPermissionError(error)) throw error;
    await makeDirectoriesOwnerWritable(target);
    await fs.rm(target, options);
  }
}
