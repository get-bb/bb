import path from "node:path";
import type {
  AcpNativeRootsEnvironment,
  AcpNativeRootsResolver,
  AcpResolvedSkillRoot,
} from "./resolver.js";
import {
  isPathWithinDirectory,
  resolveConfiguredHomeDirectory,
  skillsRoot,
} from "./shared.js";

const USER_SKILL_DIRECTORIES = [
  ".agents/skills",
  ".claude/skills",
  ".claw/skills",
  ".codex/skills",
  ".config/opencode/skills",
];

const PROJECT_SKILL_DIRECTORIES = [
  ".fx/skills",
  "skills",
  ".agents/skills",
  ".claude/skills",
  ".claw/skills",
  ".codex/skills",
  ".opencode/skills",
];

export function resolveFxHome(
  homeDir: string,
  env: AcpNativeRootsEnvironment,
): string {
  return resolveConfiguredHomeDirectory(homeDir, env.FX_HOME, ".fx");
}

function workspaceDirectories(cwd: string, homeDir: string): string[] {
  const directories: string[] = [];
  const insideHome = cwd !== homeDir && isPathWithinDirectory(homeDir, cwd);
  let directoryPath = cwd;
  while (!(insideHome && directoryPath === homeDir)) {
    directories.push(directoryPath);
    const parentPath = path.dirname(directoryPath);
    if (parentPath === directoryPath) {
      break;
    }
    directoryPath = parentPath;
  }
  return directories.reverse();
}

export const resolveFxNativeRoots: AcpNativeRootsResolver = async (args) => {
  const user: AcpResolvedSkillRoot[] = [
    skillsRoot({
      origin: "user",
      path: path.join(resolveFxHome(args.homeDir, args.env), "skills"),
      recursive: false,
    }),
    ...USER_SKILL_DIRECTORIES.map((directory) =>
      skillsRoot({
        origin: "user",
        path: path.join(args.homeDir, directory),
        recursive: false,
      }),
    ),
  ];
  if (args.cwd === null || args.cwd === args.homeDir) {
    return { skills: user };
  }
  const project = workspaceDirectories(args.cwd, args.homeDir).flatMap(
    (directoryPath) =>
      PROJECT_SKILL_DIRECTORIES.map((directory) =>
        skillsRoot({
          origin: "project",
          path: path.join(directoryPath, directory),
          recursive: false,
        }),
      ),
  );
  return { skills: [...project, ...user] };
};
