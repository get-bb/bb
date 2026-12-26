import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mapFilesConcurrently } from "@bb/file-transfer";
import { resolveDataDirSkillsRootPath } from "@bb/config/skill-storage-paths";
import {
  isSkillTreeFilePath,
  MAX_SKILL_TREE_DEPTH,
  MAX_SKILL_TREE_FILES,
} from "@bb/host-daemon-contract/skill-tree";
import matter from "gray-matter";
import { ApiError } from "../../errors.js";
import { SKILL_NAME_PATTERN } from "./injected-skills.js";
import {
  REGISTRY_SKILL_PROVENANCE_FILE_NAME,
  writeRegistrySkillProvenance,
} from "./registry-skill-provenance.js";

const SKILL_FILE_NAME = "SKILL.md";
const MAX_SKILL_DIRECTORIES = 1_000;

async function validateSkillFile(
  skillFilePath: string,
  skillId: string,
): Promise<void> {
  const content = await fs.readFile(skillFilePath, "utf8").catch(() => null);
  if (content === null) {
    throw new ApiError(
      422,
      "registry_skill_invalid",
      "Skill is missing SKILL.md",
    );
  }
  let data: Record<string, unknown>;
  try {
    data = matter(content).data;
  } catch {
    throw new ApiError(
      422,
      "registry_skill_invalid",
      "Skill has invalid frontmatter",
    );
  }
  if (
    data.name !== skillId ||
    typeof data.description !== "string" ||
    data.description.trim().length === 0 ||
    data.description.length > 1_024
  ) {
    throw new ApiError(
      422,
      "registry_skill_invalid",
      "Skill metadata does not match the registry entry",
    );
  }
}

async function copyBoundedSkillTree(args: {
  destinationPath: string;
  sourcePath: string;
}): Promise<void> {
  const entries = await collectBoundedSkillTree(args.sourcePath);
  await fs.mkdir(args.destinationPath, { recursive: true });
  for (const entry of entries) {
    if (entry.kind === "directory") {
      await fs.mkdir(path.join(args.destinationPath, entry.path));
    }
  }
  await mapFilesConcurrently(
    entries.filter((entry) => entry.kind === "file"),
    async (entry) => {
      const destinationPath = path.join(args.destinationPath, entry.path);
      await fs.copyFile(
        path.join(args.sourcePath, entry.path),
        destinationPath,
      );
      await fs.chmod(destinationPath, entry.mode);
    },
  );
}

type SkillTreeEntry =
  | { kind: "directory"; path: string }
  | { kind: "file"; mode: number; path: string; size: number };

async function collectBoundedSkillTree(
  rootPath: string,
): Promise<SkillTreeEntry[]> {
  const rootStat = await fs.lstat(rootPath);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error("Skill root is not a directory");
  }
  const entries: SkillTreeEntry[] = [];
  let fileCount = 0;
  let directoryCount = 0;

  async function walk(currentPath: string, depth: number): Promise<void> {
    if (depth > MAX_SKILL_TREE_DEPTH) {
      throw new Error(`Skill tree exceeds max depth ${MAX_SKILL_TREE_DEPTH}`);
    }
    const children = await fs.readdir(currentPath, { withFileTypes: true });
    children.sort((left, right) => left.name.localeCompare(right.name));
    const childPaths = children.map((child) =>
      path.join(currentPath, child.name),
    );
    const stats = await mapFilesConcurrently(childPaths, (childPath) =>
      fs.lstat(childPath),
    );
    for (const [index, childPath] of childPaths.entries()) {
      const relativePath = path.relative(rootPath, childPath);
      const stat = stats[index]!;
      if (stat.isSymbolicLink()) {
        throw new Error("Skill tree contains a symlink");
      }
      if (stat.isDirectory()) {
        directoryCount += 1;
        if (directoryCount > MAX_SKILL_DIRECTORIES) {
          throw new Error("Skill tree exceeds installation limits");
        }
        entries.push({ kind: "directory", path: relativePath });
        await walk(childPath, depth + 1);
        continue;
      }
      if (!stat.isFile()) {
        throw new Error("Skill tree contains a special file");
      }
      if (!isSkillTreeFilePath(relativePath.split(path.sep).join("/"))) {
        throw new Error(`Skill tree entry has unsafe path: ${relativePath}`);
      }
      fileCount += 1;
      if (fileCount > MAX_SKILL_TREE_FILES) {
        throw new Error("Skill tree exceeds installation limits");
      }
      entries.push({
        kind: "file",
        mode: stat.mode & 0o777,
        path: relativePath,
        size: stat.size,
      });
    }
  }

  await walk(rootPath, 0);
  return entries;
}

async function boundedSkillTreesMatch(
  leftRootPath: string,
  rightRootPath: string,
): Promise<boolean> {
  try {
    const [leftEntries, rightEntries] = await Promise.all([
      collectBoundedSkillTree(leftRootPath),
      collectBoundedSkillTree(rightRootPath),
    ]);
    if (leftEntries.length !== rightEntries.length) return false;
    const files: string[] = [];
    for (const [index, left] of leftEntries.entries()) {
      const right = rightEntries[index];
      if (
        right === undefined ||
        left.kind !== right.kind ||
        left.path !== right.path
      ) {
        return false;
      }
      if (left.kind === "directory" || right.kind === "directory") continue;
      if (
        left.size !== right.size ||
        (process.platform !== "win32" && left.mode !== right.mode)
      ) {
        return false;
      }
      files.push(left.path);
    }
    await mapFilesConcurrently(files, async (filePath) => {
      const [leftBytes, rightBytes] = await Promise.all([
        fs.readFile(path.join(leftRootPath, filePath)),
        fs.readFile(path.join(rightRootPath, filePath)),
      ]);
      if (!leftBytes.equals(rightBytes)) {
        throw new Error(`Skill file differs: ${filePath}`);
      }
    });
    return true;
  } catch {
    return false;
  }
}

function installConflict(skillId: string): ApiError {
  return new ApiError(
    409,
    "skill_install_conflict",
    `Skill "${skillId}" already exists with different or unsafe contents; bb left it unchanged`,
  );
}

export async function installServerRegistrySkill(args: {
  dataDir: string;
  download(directory: string): Promise<{ directory: string }>;
  registrySkillId: string;
  skillId: string;
}): Promise<{ filePath: string }> {
  if (!SKILL_NAME_PATTERN.test(args.skillId)) {
    throw new ApiError(
      400,
      "invalid_registry_skill",
      "Registry skill id is invalid",
    );
  }
  const extractionRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "bb-registry-skill-"),
  );
  const skillsRootPath = resolveDataDirSkillsRootPath(args.dataDir);
  await fs.mkdir(skillsRootPath, { recursive: true });
  const finalSkillPath = path.join(skillsRootPath, args.skillId);
  const temporarySkillPath = path.join(
    skillsRootPath,
    `.tmp-import-${args.skillId}-${randomUUID()}`,
  );
  try {
    const existingTarget = await fs.lstat(finalSkillPath).catch(() => null);
    const existingProvenanceFile =
      existingTarget === null
        ? null
        : await fs
            .lstat(
              path.join(finalSkillPath, REGISTRY_SKILL_PROVENANCE_FILE_NAME),
            )
            .catch(() => null);
    if (
      existingTarget !== null &&
      (!existingTarget.isDirectory() ||
        existingTarget.isSymbolicLink() ||
        existingProvenanceFile !== null)
    ) {
      throw new ApiError(
        409,
        "skill_already_installed",
        `Skill "${args.skillId}" is already installed in bb`,
      );
    }
    const { directory: extractedSkillPath } =
      await args.download(extractionRoot);
    await validateSkillFile(
      path.join(extractedSkillPath, SKILL_FILE_NAME),
      args.skillId,
    );
    try {
      await copyBoundedSkillTree({
        sourcePath: extractedSkillPath,
        destinationPath: temporarySkillPath,
      });
    } catch (error) {
      throw new ApiError(
        422,
        "registry_skill_invalid",
        error instanceof Error ? error.message : "Downloaded skill is invalid",
      );
    }
    if (existingTarget !== null) {
      if (!(await boundedSkillTreesMatch(temporarySkillPath, finalSkillPath))) {
        throw installConflict(args.skillId);
      }
      try {
        await writeRegistrySkillProvenance({
          registrySkillId: args.registrySkillId,
          skillDirectoryPath: finalSkillPath,
        });
      } catch {
        throw installConflict(args.skillId);
      }
      return { filePath: path.join(finalSkillPath, SKILL_FILE_NAME) };
    }
    try {
      await writeRegistrySkillProvenance({
        registrySkillId: args.registrySkillId,
        skillDirectoryPath: temporarySkillPath,
      });
    } catch (error) {
      throw new ApiError(
        422,
        "registry_skill_invalid",
        error instanceof Error ? error.message : "Downloaded skill is invalid",
      );
    }
    try {
      await fs.rename(temporarySkillPath, finalSkillPath);
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        (error.code === "EEXIST" || error.code === "ENOTEMPTY")
      ) {
        throw new ApiError(
          409,
          "skill_already_installed",
          `Skill "${args.skillId}" is already installed in bb`,
        );
      }
      throw error;
    }
    return { filePath: path.join(finalSkillPath, SKILL_FILE_NAME) };
  } finally {
    await Promise.all([
      fs.rm(extractionRoot, { recursive: true, force: true }),
      fs.rm(temporarySkillPath, { recursive: true, force: true }),
    ]);
  }
}
