import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";

const DIRECTORY_ENDING = sep === "/" ? /\/\.{0,2}$/u : /[/\\]\.{0,2}$/u;

const queues = new Map<string, Promise<void>>();

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function nullWhenMissing(error: unknown): null {
  if (missing(error)) {
    return null;
  }
  throw error;
}

export async function requireRegularFile(path: string): Promise<void> {
  if (!(await stat(path)).isFile()) {
    throw new Error(`${path} is not a regular file`);
  }
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!missing(error)) {
      throw error;
    }
  }
  const parent = dirname(path);
  if (parent === path) {
    return path;
  }
  const target = join(await canonicalPath(parent), basename(path));
  if ((await lstat(target).catch(nullWhenMissing))?.isSymbolicLink()) {
    throw new Error(`${path} is a link to a file that does not exist`);
  }
  return target;
}

export async function withFileMutationQueue<T>(
  path: string,
  change: (target: string) => Promise<T>,
): Promise<T> {
  if (DIRECTORY_ENDING.test(path)) {
    throw new Error(`${path} names a directory, not a file`);
  }
  const target = await canonicalPath(path);
  const changed = (queues.get(target) ?? Promise.resolve()).then(() =>
    change(target),
  );
  const settled = changed.then(
    () => undefined,
    () => undefined,
  );
  queues.set(target, settled);
  try {
    return await changed;
  } finally {
    if (queues.get(target) === settled) {
      queues.delete(target);
    }
  }
}

export async function replaceFile(
  target: string,
  content: string | Uint8Array,
): Promise<void> {
  const directory = dirname(target);
  await mkdir(directory, { recursive: true });
  const mode = (await stat(target).catch(nullWhenMissing))?.mode;
  const temporary = join(directory, `.bb-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { mode });
    if (mode !== undefined) {
      await chmod(temporary, mode);
    }
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
