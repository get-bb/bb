import { spawn } from "node:child_process";
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";

const day = 24 * 60 * 60 * 1000;
export const compilerCacheMaxAge = 30 * day;
const pruneInterval = day;

const indexEntry = z.object({
  integrity: z.string().nullable(),
  time: z.number(),
});

async function unlessMissing<T>(read: Promise<T>) {
  try {
    return await read;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

async function isFileExpired(file: string, cutoff: number) {
  const stored = await unlessMissing(stat(file));
  return stored !== null && stored.mtimeMs < cutoff;
}

async function listFiles(directory: string) {
  const entries = await unlessMissing(
    readdir(directory, { recursive: true, withFileTypes: true }),
  );
  return (entries ?? [])
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

function bucketEntries(contents: string) {
  return contents.split("\n").flatMap((line) => {
    const tab = line.indexOf("\t");
    if (tab === -1) return [];
    try {
      const parsed = indexEntry.safeParse(JSON.parse(line.slice(tab + 1)));
      return parsed.success ? [parsed.data] : [];
    } catch {
      return [];
    }
  });
}

export async function pruneCompilerCache(directory: string, now: number) {
  const cutoff = now - compilerCacheMaxAge;
  const live = new Set<string>();
  let removedEntries = 0;
  for (const bucket of await listFiles(join(directory, "index-v5"))) {
    const contents = await unlessMissing(readFile(bucket, "utf8"));
    if (contents === null) continue;
    const entries = bucketEntries(contents);
    const expired =
      entries.length === 0
        ? await isFileExpired(bucket, cutoff)
        : entries.every((entry) => entry.time < cutoff);
    if (expired) {
      await rm(bucket, { force: true });
      removedEntries++;
      continue;
    }
    for (const entry of entries)
      for (const integrity of entry.integrity?.split(/\s+/) ?? [])
        if (integrity) live.add(integrity);
  }
  const contentDirectory = join(directory, "content-v2");
  let removedContent = 0;
  for (const file of await listFiles(contentDirectory)) {
    const [algorithm, ...digest] = relative(contentDirectory, file).split(sep);
    const integrity = `${algorithm}-${Buffer.from(digest.join(""), "hex").toString("base64")}`;
    if (live.has(integrity)) continue;
    if (!(await isFileExpired(file, cutoff))) continue;
    await rm(file, { force: true });
    removedContent++;
  }
  return { removedEntries, removedContent };
}

const pruneScript = fileURLToPath(import.meta.url);

export async function schedulePrune(directory: string, now: number) {
  const marker = join(directory, "pruned-at");
  const last = await stat(marker).then(
    (marked) => marked.mtimeMs,
    () => 0,
  );
  if (now - last < pruneInterval) return false;
  await mkdir(directory, { recursive: true });
  await writeFile(marker, "");
  await utimes(marker, now / 1000, now / 1000);
  spawn(process.execPath, [pruneScript, directory], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })
    .on("error", () => {})
    .unref();
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await pruneCompilerCache(process.argv[2]!, Date.now());
