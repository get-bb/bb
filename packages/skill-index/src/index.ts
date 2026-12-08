import { createHash } from "node:crypto";
import type { Dirent, Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { mapFilesConcurrently } from "@bb/file-transfer";

export const SKILL_FILE_NAME = "SKILL.md";

const MAX_SCAN_DEPTH = 24;
const MAX_SCAN_ENTRY_COUNT = 1_000;
const MAX_SKILL_FILE_BYTES = 25 * 1024 * 1024;

export interface SkillScanRoot {
  path: string;
  shape:
    | "skill"
    | "skill-recursive"
    | "skill-directory"
    | "skill-file"
    | "command"
    | "command-file";
  boundaryPath: string | null;
  skipIfManifest?: string;
  fallbackName?: string;
}

export interface SkillFile {
  filePath: string;
  realPath: string;
  name: string;
  linked: boolean;
}

export interface IndexedSkillFile extends SkillFile {
  contentSha256: string;
  content: string;
}

export function skillRegistrationId(
  identitySeed: string,
  logicalPath: string,
): string {
  return `skill_${createHash("sha256").update(`${identitySeed}\0${logicalPath}`).digest("hex")}`;
}

export function firstPerIdentity<T>(
  items: readonly T[],
  identity: (item: T) => string,
): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = identity(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function isWithinSkillBoundary(
  boundary: string,
  candidate: string,
): boolean {
  const relative = path.relative(boundary, candidate);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
}

export async function resolveSkillPath(
  filePath: string,
  boundaryPath: string | null,
): Promise<string | null> {
  return resolveWithin(directFs, filePath, boundaryPath);
}

interface ScanFs {
  realpath(filePath: string): Promise<string | null>;
  stat(filePath: string): Promise<Stats | null>;
  lstat(filePath: string): Promise<Stats | null>;
  readdir(directory: string): Promise<Dirent[] | null>;
}

const directFs: ScanFs = {
  realpath: (filePath) => fs.realpath(filePath).catch(() => null),
  stat: (filePath) => fs.stat(filePath).catch(() => null),
  lstat: (filePath) => fs.lstat(filePath).catch(() => null),
  readdir: (directory) =>
    fs.readdir(directory, { withFileTypes: true }).catch(() => null),
};

function createScanFs(): ScanFs {
  const lookups = new Map<string, Promise<unknown>>();
  function remember<T>(
    kind: keyof ScanFs,
    filePath: string,
    lookup: (filePath: string) => Promise<T>,
  ): Promise<T> {
    const key = `${kind}\0${filePath}`;
    const existing = lookups.get(key);
    if (existing !== undefined) return existing as Promise<T>;
    const started = lookup(filePath);
    lookups.set(key, started);
    return started;
  }
  return {
    realpath: (filePath) => remember("realpath", filePath, directFs.realpath),
    stat: (filePath) => remember("stat", filePath, directFs.stat),
    lstat: (filePath) => remember("lstat", filePath, directFs.lstat),
    readdir: (directory) => remember("readdir", directory, directFs.readdir),
  };
}

async function resolveWithin(
  scanFs: ScanFs,
  filePath: string,
  boundaryPath: string | null,
): Promise<string | null> {
  const realPath = await scanFs.realpath(filePath);
  if (realPath === null || boundaryPath === null) return realPath;
  const boundary = await scanFs.realpath(boundaryPath);
  return boundary !== null && isWithinSkillBoundary(boundary, realPath)
    ? realPath
    : null;
}

export async function findSkillFiles(
  root: SkillScanRoot,
): Promise<SkillFile[]> {
  const scanFs = createScanFs();
  const files: SkillFile[] = [];
  const visited = new Set<string>();
  let remainingEntries = MAX_SCAN_ENTRY_COUNT;
  const charged = (entry: Dirent): boolean =>
    root.shape === "command" ||
    (root.shape === "skill-recursive" &&
      (entry.isDirectory() || entry.isSymbolicLink()));
  const isLeaf = (depth: number): boolean =>
    root.shape === "skill-directory" || (root.shape === "skill" && depth === 1);
  if ((await resolveWithin(scanFs, root.path, root.boundaryPath)) === null) {
    return files;
  }
  const rootLinked = (await scanFs.lstat(root.path))?.isSymbolicLink() ?? false;
  async function resolveFile(filePath: string): Promise<string | null> {
    const realPath = await resolveWithin(scanFs, filePath, root.boundaryPath);
    if (realPath === null) return null;
    return (await scanFs.stat(realPath))?.isFile() ? realPath : null;
  }
  async function add(
    filePath: string,
    name: string,
    linked: boolean,
  ): Promise<void> {
    const realPath = await resolveFile(filePath);
    if (realPath === null) return;
    files.push({
      filePath,
      realPath,
      name,
      linked:
        linked || ((await scanFs.lstat(filePath))?.isSymbolicLink() ?? false),
    });
  }
  async function prefetchEntry(
    entryPath: string,
    depth: number,
  ): Promise<void> {
    const target = await resolveWithin(scanFs, entryPath, root.boundaryPath);
    if (target === null) return;
    const stat = await scanFs.stat(target);
    if (stat?.isFile()) {
      if (root.shape === "command") void scanFs.lstat(entryPath);
      return;
    }
    if (!stat?.isDirectory() || depth > MAX_SCAN_DEPTH) return;
    if (depth > 0 && root.skipIfManifest !== undefined) {
      void scanFs.stat(path.join(entryPath, root.skipIfManifest));
    }
    const entries = await scanFs.readdir(entryPath);
    if (entries?.some((entry) => entry.name === SKILL_FILE_NAME)) {
      const skillFile = path.join(entryPath, SKILL_FILE_NAME);
      void resolveFile(skillFile);
      void scanFs.lstat(skillFile);
    }
  }
  async function walk(
    directory: string,
    depth: number,
    linked: boolean,
  ): Promise<void> {
    if (depth > MAX_SCAN_DEPTH) return;
    const leaf = isLeaf(depth);
    const realPath = await resolveWithin(scanFs, directory, root.boundaryPath);
    if (realPath === null || (!leaf && visited.has(realPath))) return;
    if (!(await scanFs.stat(realPath))?.isDirectory()) return;
    if (!leaf) visited.add(realPath);
    if (
      depth > 0 &&
      root.skipIfManifest !== undefined &&
      (await scanFs.stat(path.join(directory, root.skipIfManifest)))?.isFile()
    ) {
      return;
    }
    const listed = await scanFs.readdir(directory);
    if (listed === null) return;
    const entries = [];
    for (const entry of listed) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      if (charged(entry)) {
        if (remainingEntries === 0) continue;
        remainingEntries -= 1;
      }
      entries.push(entry);
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const walked = entries.filter(
      (entry) => root.shape === "command" || !entry.isFile(),
    );
    if (!leaf) {
      for (const entry of walked) {
        void prefetchEntry(path.join(directory, entry.name), depth + 1);
      }
    }
    if (
      (leaf || root.shape === "skill-recursive") &&
      entries.some((entry) => entry.name === SKILL_FILE_NAME)
    ) {
      await add(
        path.join(directory, SKILL_FILE_NAME),
        path.basename(directory),
        linked,
      );
    }
    if (leaf) return;
    for (const entry of walked) {
      const entryPath = path.join(directory, entry.name);
      const target = await resolveWithin(scanFs, entryPath, root.boundaryPath);
      if (target === null) continue;
      const entryStat = await scanFs.stat(target);
      const entryLinked = linked || entry.isSymbolicLink();
      if (entryStat?.isDirectory()) {
        await walk(entryPath, depth + 1, entryLinked);
      } else if (root.shape === "command" && entry.name.endsWith(".md")) {
        await add(
          entryPath,
          path
            .relative(root.path, entryPath)
            .slice(0, -3)
            .split(path.sep)
            .join(":"),
          entryLinked,
        );
      }
    }
  }
  if (root.shape === "skill-file" || root.shape === "command-file") {
    await add(
      root.path,
      root.fallbackName ?? path.basename(root.path, ".md"),
      rootLinked,
    );
  } else {
    await walk(root.path, 0, rootLinked);
  }
  return files;
}

export async function scanSkillFiles(
  root: SkillScanRoot,
): Promise<IndexedSkillFile[]> {
  const indexed = await mapFilesConcurrently(
    await findSkillFiles(root),
    async (file): Promise<IndexedSkillFile | null> => {
      const stat = await fs.stat(file.realPath).catch(() => null);
      if (stat === null || stat.size > MAX_SKILL_FILE_BYTES) return null;
      const bytes = await fs.readFile(file.realPath).catch(() => null);
      if (bytes === null || bytes.length > MAX_SKILL_FILE_BYTES) return null;
      return {
        ...file,
        content: bytes.toString("utf8"),
        contentSha256: createHash("sha256").update(bytes).digest("hex"),
      };
    },
  );
  return indexed.filter((file) => file !== null);
}

interface SkillMentionCandidate {
  start: number;
  end: number;
  resource: {
    kind: string;
    source?: unknown;
    trigger?: unknown;
    name?: unknown;
  };
}

interface SelectedSkillMention extends SkillMentionCandidate {
  resource: {
    kind: "command";
    source: "skill";
    trigger: "/" | "$";
    name: string;
  };
}

export function selectedSkillMentions(input: {
  text: string;
  mentions: readonly SkillMentionCandidate[];
}): SelectedSkillMention[] {
  return input.mentions.filter((mention): mention is SelectedSkillMention => {
    const { start, end, resource } = mention;
    return (
      resource.kind === "command" &&
      resource.source === "skill" &&
      typeof resource.name === "string" &&
      (resource.trigger === "/" || resource.trigger === "$") &&
      Number.isInteger(start) &&
      Number.isInteger(end) &&
      start >= 0 &&
      start < end &&
      end <= input.text.length &&
      input.text.slice(start, end) === `${resource.trigger}${resource.name}`
    );
  });
}
