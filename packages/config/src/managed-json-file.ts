import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { FileLockTimeoutError, withFileLock } from "./file-lock.js";

const LOCK_TIMEOUT_MS = 5_000;

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export async function mutateManagedJsonFile<T extends object>(args: {
  path: string;
  read: () => Promise<T>;
  mutate: (current: T) => T;
}): Promise<T> {
  return withManagedJsonFile(args.path, async (publish) => {
    const next = args.mutate(await args.read());
    await publish(next);
    return next;
  });
}

export async function withManagedJsonFile<T>(
  path: string,
  work: (publish: (next: object) => Promise<void>) => Promise<T>,
): Promise<T> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const lockPath = join(directory, `.${basename(path)}.lock`);
  try {
    return await withFileLock({
      path: lockPath,
      timeoutMs: LOCK_TIMEOUT_MS,
      work: () =>
        work(async (next) => {
          const tempPath = join(directory, `.${basename(path)}.tmp`);
          try {
            await unlink(tempPath);
          } catch (error) {
            if (!hasCode(error, "ENOENT")) {
              throw error;
            }
          }
          try {
            await writeFile(tempPath, `${JSON.stringify(next, null, 2)}\n`, {
              encoding: "utf8",
              flag: "wx",
              mode: 0o600,
            });
            await rename(tempPath, path);
          } finally {
            await unlink(tempPath).catch(() => undefined);
          }
        }),
    });
  } catch (error) {
    if (error instanceof FileLockTimeoutError) {
      throw new Error(
        `Timed out waiting to update ${path}; another bb command is updating it. Retry the command.`,
      );
    }
    throw error;
  }
}
