import { constants } from "node:fs";
import { isPathWithinDirectory } from "@bb/process-utils";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  HostDaemonOnlineRpcResult,
  WorkspaceFolderStatus,
  WorkspaceProjectSkillFile,
} from "@bb/host-daemon-contract";
import {
  CommandDispatchError,
  type CommandOf,
} from "../command-dispatch-support.js";
import { SKILL_FILE_NAME } from "../command-discovery.js";
import { isFsErrorWithCode } from "../fs-errors.js";
import { readFileForTransport } from "./file-read.js";
import { listSharedSkills } from "./list-skills.js";
import { findSkillFiles, resolveSkillPath } from "@bb/skill-index";
import { skillFrontmatterBlock } from "@bb/skill-index/metadata";
import { provisionWorkspace } from "@bb/host-workspace";
import { WorkspaceError } from "bb-environment-provider-host/workspace-git";

const PROJECT_SKILLS_RELATIVE_SEGMENTS = [".bb", "skills"] as const;
const BB_INSTRUCTIONS = ".bb/AGENTS.md";
type SkillReadPolicy =
  CommandOf<"host.read_workspace_agent_context">["projectSkillRead"];

interface ProjectSkillFiles {
  skills: WorkspaceProjectSkillFile[];
  truncated: boolean;
}

function isMissingPathError(error: unknown): boolean {
  return (
    isFsErrorWithCode(error, "ENOENT") ||
    (error instanceof CommandDispatchError && error.code === "ENOENT")
  );
}

async function readAgentInstructions(
  rootPath: string,
  relativePath: string,
  seen: Set<string>,
): Promise<string | null> {
  const filePath = path.join(rootPath, relativePath);
  try {
    const realPath = await fs.realpath(filePath);
    if (seen.has(realPath)) return null;
    seen.add(realPath);
    const file = await readFileForTransport({
      followRootSymlink: false,
      resolvedPath: filePath,
      resultPath: filePath,
      rootPath,
    });
    if (!("content" in file)) {
      return null;
    }
    const content =
      file.contentEncoding === "utf8"
        ? file.content
        : Buffer.from(file.content, "base64").toString("utf8");
    return content.trim() || null;
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }
    throw error;
  }
}

async function readProjectSkillFile(args: {
  directoryName: string;
  rootPath: string;
  skillsRootPath: string;
  maxFileBytes: number;
  remainingBytes: number;
}): Promise<WorkspaceProjectSkillFile | null> {
  const directoryPath = path.join(args.skillsRootPath, args.directoryName);
  try {
    const filePath = path.join(directoryPath, SKILL_FILE_NAME);
    const realPath = await resolveSkillPath(filePath, args.rootPath);
    if (realPath === null) return null;
    const stat = await fs.stat(realPath);
    if (!stat.isFile()) return null;
    if (!isPathWithinDirectory(await fs.realpath(args.rootPath), realPath)) {
      throw new CommandDispatchError(
        "invalid_path",
        "Skill file escapes read root",
      );
    }
    const oversized = {
      kind: "oversized" as const,
      directoryName: args.directoryName,
      sizeBytes: stat.size,
    };
    const budgetExceeded = {
      kind: "budget-exceeded" as const,
      directoryName: args.directoryName,
    };
    const limit = args.maxFileBytes;
    if (stat.size > limit) return oversized;
    const file = await fs.open(
      realPath,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    let content: string;
    try {
      let bytes = Buffer.allocUnsafe(Math.min(stat.size + 1, limit + 1));
      let length = 0;
      while (length <= limit) {
        if (length === bytes.length) {
          const grown = Buffer.allocUnsafe(
            Math.min(bytes.length * 2, limit + 1),
          );
          bytes.copy(grown);
          bytes = grown;
        }
        const result = await file.read(
          bytes,
          length,
          bytes.length - length,
          null,
        );
        if (result.bytesRead === 0) break;
        length += result.bytesRead;
      }
      if (length > limit) return { ...oversized, sizeBytes: length };
      content = bytes.subarray(0, length).toString("utf8");
    } finally {
      await file.close();
    }
    const frontmatter = skillFrontmatterBlock(content);
    if (Buffer.byteLength(JSON.stringify(frontmatter)) > args.remainingBytes)
      return budgetExceeded;
    return { kind: "file", directoryName: args.directoryName, frontmatter };
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw error;
  }
}

async function readProjectSkillFiles(
  rootPath: string,
  policy: SkillReadPolicy,
): Promise<ProjectSkillFiles> {
  const skillsRootPath = path.join(
    rootPath,
    ...PROJECT_SKILLS_RELATIVE_SEGMENTS,
  );
  if (
    (await fs.realpath(skillsRootPath).catch(() => null)) !== null &&
    (await resolveSkillPath(skillsRootPath, rootPath)) === null
  ) {
    throw new CommandDispatchError(
      "invalid_path",
      "Skills path escapes read root",
    );
  }
  const directoryNames = (
    await findSkillFiles({
      path: skillsRootPath,
      shape: "skill",
      boundaryPath: rootPath,
    })
  )
    .map((file) => file.name)
    .filter(
      (name) => !name.startsWith(".") && !policy.excludeNames.includes(name),
    );
  const skills: WorkspaceProjectSkillFile[] = [];
  let remainingBytes = policy.maxFrontmatterBytes;
  for (const directoryName of directoryNames.slice(0, policy.limit)) {
    const file = await readProjectSkillFile({
      directoryName,
      rootPath,
      skillsRootPath,
      maxFileBytes: policy.maxFileBytes,
      remainingBytes,
    });
    if (file === null) continue;
    if (file.kind === "file")
      remainingBytes -= Buffer.byteLength(JSON.stringify(file.frontmatter));
    skills.push(file);
  }
  return { skills, truncated: directoryNames.length > policy.limit };
}

async function inspectWorkspaceFolder(
  folderPath: string,
): Promise<WorkspaceFolderStatus> {
  if (!path.isAbsolute(folderPath)) {
    throw new CommandDispatchError(
      "invalid_path",
      "Folder paths must be absolute",
    );
  }
  try {
    const folder = await provisionWorkspace({ path: folderPath });
    return { path: folderPath, exists: true, isGitRepo: folder.isGitRepo };
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === "path_not_found") {
      return { path: folderPath, exists: false, isGitRepo: false };
    }
    throw error;
  }
}

async function readWorkspaceInstructions(
  command: CommandOf<"host.read_workspace_agent_context">,
) {
  const seenFiles = new Set<string>();
  const [agentInstructions, folders] = await Promise.all([
    command.includeAgentInstructions
      ? readAgentInstructions(command.rootPath, BB_INSTRUCTIONS, seenFiles)
      : null,
    Promise.all(
      command.folders.map((folder) => inspectWorkspaceFolder(folder.path)),
    ),
  ]);
  if (!command.folders.some((folder) => folder.instructionFiles.length > 0))
    return { agentInstructions, folders };

  const seenRoots = new Set<string>();
  for (const [index, folder] of folders.entries()) {
    if (!folder.exists) continue;
    const rootPath = await fs.realpath(folder.path);
    if (seenRoots.has(rootPath)) continue;
    seenRoots.add(rootPath);
    const files = command.folders[index]!.instructionFiles;
    if (files.length === 0) continue;

    folder.instructionFiles = [];
    for (const relativePath of files) {
      const content = await readAgentInstructions(
        rootPath,
        relativePath,
        seenFiles,
      );
      if (content) folder.instructionFiles.push({ relativePath, content });
    }
  }
  return { agentInstructions, folders };
}

export async function readWorkspaceAgentContext(
  command: CommandOf<"host.read_workspace_agent_context">,
): Promise<HostDaemonOnlineRpcResult<"host.read_workspace_agent_context">> {
  if (!path.isAbsolute(command.rootPath)) {
    throw new CommandDispatchError("invalid_path", "rootPath must be absolute");
  }
  const [projectSkills, sharedSkills, instructions] = await Promise.all([
    readProjectSkillFiles(command.rootPath, command.projectSkillRead),
    listSharedSkills({
      cwd: command.rootPath,
      roots: command.sharedSkillRoots,
      additionalSkillRoots: command.additionalSkillRoots,
    }),
    readWorkspaceInstructions(command),
  ]);
  return {
    ...instructions,
    projectSkills: projectSkills.skills,
    projectSkillsTruncated: projectSkills.truncated,
    sharedSkills,
  };
}
