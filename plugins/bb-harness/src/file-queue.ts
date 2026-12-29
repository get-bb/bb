import { randomBytes } from "node:crypto";
import { readlinkSync, realpathSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export interface FileQueue {
  run<T>(path: string, work: () => Promise<T>): Promise<T>;
}

const MAX_LINKS = 40;

export function fileBehind(path: string, links = MAX_LINKS): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  const directory = dirname(full);
  if (directory === full) {
    return full;
  }
  const place = join(fileBehind(directory, links), basename(full));
  let target: string;
  try {
    target = readlinkSync(place);
  } catch {
    return place;
  }
  if (links === 0) {
    throw new Error(`${path} goes through too many symbolic links`);
  }
  return fileBehind(resolve(dirname(place), target), links - 1);
}

function queueKey(path: string): string {
  try {
    return fileBehind(path);
  } catch {
    return resolve(path);
  }
}

export function createFileQueue(): FileQueue {
  const last = new Map<string, Promise<void>>();
  return {
    run(path, work) {
      const key = queueKey(path);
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
  const target = fileBehind(path);
  const temporary = `${target}.bb-${process.pid}-${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fill(temporary);
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
