import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveDataDirSkillsRootPath } from "@bb/config/skill-storage-paths";
import {
  EMPTY_PROVIDER_NATIVE_ROOTS,
  EMPTY_PROVIDER_RESOLVED_NATIVE_ROOTS,
  providerNativeRootsAreEmpty,
  type ProviderNativeRoots,
} from "@bb/domain";
import type {
  AdditionalSkillRoot,
  DiscoveredSkill,
  HostDaemonOnlineRpcResult,
} from "@bb/host-daemon-contract";
import { firstPerIdentity, resolveSkillPath } from "@bb/skill-index";
import {
  CommandDispatchError,
  type CommandDispatchOptions,
  type CommandOf,
  ExpectedCommandDispatchError,
} from "../command-dispatch-support.js";
import {
  type CommandScanRoot,
  discoverSkills,
  SKILL_FILE_NAME,
  type SkillScanRoot,
} from "../command-discovery.js";
import {
  type DeclaredScanRootResolution,
  resolveDeclaredScanRoots,
} from "./list-commands.js";
import { writeHostFile } from "./file-write.js";
import { resolveNativeRootSet } from "./native-root-resolution.js";

type SkillRootResolution = DeclaredScanRootResolution;

const SHARED_SKILLS_PROVIDER_ID = "bb-shared";
const PROJECT_SKILLS_PATH = ".bb/skills";

function projectSkillRoot(
  boundaryPath: string,
  relativePath: string,
  rootKind: "bb-project" | "shared-project",
) {
  const rootPath = path.join(boundaryPath, relativePath);
  return {
    rootPath,
    boundaryPath,
    shape: "skill",
    namePrefix: "",
    source: "skill",
    origin: "project",
    identitySeed:
      rootKind === "bb-project" ? rootKind : `shared-project:${rootPath}`,
    rootKind,
  } satisfies SkillScanRoot;
}

function classifySkillRoot(
  root: CommandScanRoot,
  resolution: SkillRootResolution,
): Pick<SkillScanRoot, "identitySeed" | "rootKind"> | null {
  if (root.source !== "skill") {
    return null;
  }
  if (root.namePrefix !== "") {
    const rootPath = "rootPath" in root ? root.rootPath : root.filePath;
    return {
      identitySeed: `plugin:${resolution.providerId}:${root.namePrefix}:${rootPath}`,
      rootKind: "plugin",
    };
  }
  if (root.skillIdentitySeed === undefined) {
    return null;
  }
  const shared = resolution.providerId === SHARED_SKILLS_PROVIDER_ID;
  return {
    identitySeed: root.skillIdentitySeed,
    rootKind: shared
      ? root.origin === "project"
        ? "shared-project"
        : "shared-user"
      : root.origin === "project"
        ? "provider-project"
        : "provider-user",
  };
}

export async function resolveSkillScanRoots(
  resolution: SkillRootResolution,
): Promise<SkillScanRoot[]> {
  const skillRoots: SkillScanRoot[] = [];
  const providerRoots = await resolveDeclaredScanRoots(resolution);
  for (const root of providerRoots) {
    const classification = classifySkillRoot(root, resolution);
    if (classification === null) {
      continue;
    }
    skillRoots.push({ ...root, ...classification });
  }
  return skillRoots;
}

async function listWorkspaceSkills(
  cwd: string | null,
): Promise<DiscoveredSkill[]> {
  if (cwd === null) {
    return [];
  }
  return discoverSkills({
    roots: [projectSkillRoot(cwd, PROJECT_SKILLS_PATH, "bb-project")],
  });
}

async function projectScanKey(rootPath: string, boundaryPath: string) {
  const [root, boundary] = await Promise.all([
    resolveSkillPath(rootPath, null),
    resolveSkillPath(boundaryPath, null),
  ]);
  return root && boundary ? `${boundary}\0${root}` : null;
}

export async function listSharedSkills(args: {
  cwd: string | null;
  roots: ProviderNativeRoots;
  additionalSkillRoots: readonly AdditionalSkillRoot[];
}): Promise<DiscoveredSkill[]> {
  if (
    providerNativeRootsAreEmpty(args.roots) &&
    args.additionalSkillRoots.length === 0
  ) {
    return [];
  }
  const roots = await resolveSkillScanRoots({
    cwd: args.cwd,
    homeDir: os.homedir(),
    providerId: SHARED_SKILLS_PROVIDER_ID,
    nativeRoots: {
      skills: args.roots,
      commands: EMPTY_PROVIDER_NATIVE_ROOTS,
      resolved: EMPTY_PROVIDER_RESOLVED_NATIVE_ROOTS,
    },
  });
  if (args.additionalSkillRoots.length > 0) {
    const seenProjectRoots = new Set<string | null>();
    if (args.cwd !== null) {
      seenProjectRoots.add(
        await projectScanKey(
          path.join(args.cwd, PROJECT_SKILLS_PATH),
          args.cwd,
        ),
      );
    }
    for (const root of roots) {
      if (root.rootKind === "shared-project" && "rootPath" in root) {
        seenProjectRoots.add(
          await projectScanKey(
            root.rootPath,
            root.boundaryPath ?? root.rootPath,
          ),
        );
      }
    }
    for (const { folderPath, relativePath } of args.additionalSkillRoots) {
      if (!path.isAbsolute(folderPath)) {
        throw new CommandDispatchError(
          "invalid_path",
          "Skill folder must be absolute",
        );
      }
      const root = projectSkillRoot(folderPath, relativePath, "shared-project");
      const key = await projectScanKey(root.rootPath, folderPath);
      if (key === null || seenProjectRoots.has(key)) continue;
      seenProjectRoots.add(key);
      roots.push({ ...root, workspaceFolder: folderPath });
    }
    return firstPerIdentity(
      await discoverSkills({ roots }),
      (skill) => `${skill.rootKind}\0${skill.name}\0${skill.realPath}`,
    );
  }
  return discoverSkills({ roots });
}

export async function listHostSkills(
  command: CommandOf<"host.list_skills">,
  options: Pick<CommandDispatchOptions, "logger" | "pluginHost">,
  signal: AbortSignal,
): Promise<HostDaemonOnlineRpcResult<"host.list_skills">> {
  const { cwd } = command;
  if (cwd !== null && !path.isAbsolute(cwd)) {
    throw new CommandDispatchError("invalid_path", "cwd must be absolute");
  }
  const homeDir = os.homedir();
  const [workspaceSkills, sharedSkills, providers] = await Promise.all([
    listWorkspaceSkills(cwd),
    listSharedSkills({
      cwd,
      roots: command.sharedRoots,
      additionalSkillRoots: command.additionalSkillRoots ?? [],
    }),
    Promise.all(
      command.providers.map(async (provider) => ({
        providerId: provider.providerId,
        skills: await discoverSkills({
          roots: await resolveSkillScanRoots({
            cwd,
            homeDir,
            providerId: provider.providerId,
            nativeRoots: await resolveNativeRootSet(provider, {
              cwd,
              resolution: command.resolution,
              options,
              signal,
            }),
          }),
        }),
      })),
    ),
  ]);
  return { workspaceSkills, sharedSkills, providers };
}

function isSafeSkillName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== "." &&
    name !== ".." &&
    name === path.basename(name) &&
    !name.includes("/") &&
    !name.includes("\\")
  );
}

function resolveDeletableSkillRoot(
  args: {
    scope: CommandOf<"host.delete_skill">["scope"];
    cwd: string | null;
    rootPath: string | null;
  },
  dataDir: string,
): string {
  if (args.scope === "bb-user") {
    return resolveDataDirSkillsRootPath(dataDir);
  }
  if (args.scope === "bb-project") {
    const cwd = args.cwd;
    if (cwd === null) {
      throw new CommandDispatchError(
        "invalid_path",
        "cwd is required for a bb-project skill",
      );
    }
    if (!path.isAbsolute(cwd)) {
      throw new CommandDispatchError("invalid_path", "cwd must be absolute");
    }
    return path.join(cwd, ".bb", "skills");
  }
  if (args.rootPath === null || !path.isAbsolute(args.rootPath)) {
    throw new CommandDispatchError(
      "invalid_path",
      "rootPath must be absolute for a provider skill",
    );
  }
  return args.rootPath;
}

async function realpathOrNull(targetPath: string): Promise<string | null> {
  try {
    return await fs.realpath(targetPath);
  } catch {
    return null;
  }
}

export async function deleteHostSkill(
  command: CommandOf<"host.delete_skill">,
  options: { dataDir: string },
): Promise<HostDaemonOnlineRpcResult<"host.delete_skill">> {
  if (!isSafeSkillName(command.name)) {
    throw new CommandDispatchError(
      "invalid_skill_name",
      "Skill name must be a single path segment",
    );
  }
  const root = resolveDeletableSkillRoot(
    {
      scope: command.scope,
      cwd: command.cwd,
      rootPath: command.rootPath,
    },
    options.dataDir,
  );
  const skillDirPath = path.join(root, command.name);

  const realRoot = await realpathOrNull(root);
  const realTarget = await realpathOrNull(skillDirPath);
  if (realRoot === null || realTarget === null) {
    throw new ExpectedCommandDispatchError(
      "skill_not_found",
      `Skill "${command.name}" not found`,
    );
  }
  if (realTarget !== path.join(realRoot, command.name)) {
    throw new CommandDispatchError(
      "skill_outside_root",
      "Refusing to delete a skill that resolves outside its skill root",
    );
  }

  const targetStat = await fs.stat(realTarget).catch(() => null);
  if (targetStat === null || !targetStat.isDirectory()) {
    throw new ExpectedCommandDispatchError(
      "skill_not_found",
      `Skill "${command.name}" not found`,
    );
  }
  const skillFileStat = await fs
    .stat(path.join(realTarget, SKILL_FILE_NAME))
    .catch(() => null);
  if (skillFileStat === null || !skillFileStat.isFile()) {
    throw new CommandDispatchError(
      "not_a_skill",
      `"${command.name}" is not a skill directory`,
    );
  }

  await fs.rm(realTarget, { recursive: true, force: false });
  return { deletedPath: realTarget };
}

export async function writeHostSkill(
  command: CommandOf<"host.write_skill">,
  options: { dataDir: string },
): Promise<HostDaemonOnlineRpcResult<"host.write_skill">> {
  if (!isSafeSkillName(command.name)) {
    throw new CommandDispatchError(
      "invalid_skill_name",
      "Skill name must be a single path segment",
    );
  }
  const root = resolveDeletableSkillRoot(
    { scope: command.scope, cwd: command.cwd, rootPath: null },
    options.dataDir,
  );
  const realRoot = await realpathOrNull(root);
  const realTarget = await realpathOrNull(path.join(root, command.name));
  if (realRoot === null || realTarget === null) {
    throw new ExpectedCommandDispatchError(
      "skill_not_found",
      `Skill "${command.name}" not found`,
    );
  }
  if (realTarget !== path.join(realRoot, command.name)) {
    throw new CommandDispatchError(
      "skill_outside_root",
      "Refusing to edit a skill that resolves outside its bb root",
    );
  }
  const skillFilePath = path.join(realTarget, SKILL_FILE_NAME);
  const skillFileStat = await fs.stat(skillFilePath).catch(() => null);
  if (skillFileStat === null || !skillFileStat.isFile()) {
    throw new ExpectedCommandDispatchError(
      "skill_not_found",
      `Skill "${command.name}" not found`,
    );
  }
  const result = await writeHostFile({
    type: "host.write_file",
    path: skillFilePath,
    rootPath: realTarget,
    content: command.content,
    contentEncoding: "utf8",
    createParents: false,
    expectedSha256: command.expectedSha256,
  });
  if (result.outcome === "conflict") {
    return result;
  }
  return {
    outcome: "written",
    filePath: skillFilePath,
    sha256: result.sha256,
  };
}
