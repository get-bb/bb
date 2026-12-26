import { randomBytes } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

export interface FileQueue {
  run<T>(path: string, work: () => Promise<T>): Promise<T>;
}

export function createFileQueue(): FileQueue {
  const last = new Map<string, Promise<void>>();
  return {
    run(path, work) {
      const key = resolve(path);
      const result = (last.get(key) ?? Promise.resolve()).then(work);
      const settled = result
        .then(
          () => undefined,
          () => undefined,
        )
        .then(() => {
          if (last.get(key) === settled) {
            last.delete(key);
          }
        });
      last.set(key, settled);
      return result;
    },
  };
}

export async function replaceFileWith(
  path: string,
  fill: (temporary: string) => Promise<void>,
): Promise<void> {
  const temporary = `${path}.bb-${process.pid}-${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fill(temporary);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
