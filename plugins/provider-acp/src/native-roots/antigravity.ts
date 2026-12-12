import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type {
  AcpNativeRootsResolver,
  AcpNativeRootsResolverArgs,
  AcpResolvedSkillRoot,
} from "./resolver.js";
import {
  childDirectoryPaths,
  isPathWithinDirectory,
  readJsonFile,
  resolveProjectAncestorDirectories,
  skillsRoot,
  type ResolvedRootOrigin,
} from "./shared.js";

const PLUGIN_MANIFEST_PATHS = [
  "plugin.json",
  path.join(".antigravity-plugin", "plugin.json"),
  path.join(".gemini-plugin", "plugin.json"),
];
const PROJECT_PLUGIN_DIRECTORIES = [".agents", ".agent"];

const pluginManifestSchema = z
  .object({
    disabled: z.boolean().optional(),
    skills: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();
type PluginManifest = z.infer<typeof pluginManifestSchema>;

const configSchema = z
  .object({
    plugins: z
      .record(
        z.string(),
        z.object({ enabled: z.boolean().optional() }).passthrough(),
      )
      .optional(),
  })
  .passthrough();
type AntigravityConfig = z.infer<typeof configSchema>;

async function readPluginManifest(
  pluginRootPath: string,
): Promise<PluginManifest | null> {
  for (const manifestPath of PLUGIN_MANIFEST_PATHS) {
    const manifest = await readJsonFile(
      path.join(pluginRootPath, manifestPath),
      pluginManifestSchema,
    );
    if (manifest !== null) {
      return manifest;
    }
  }
  return null;
}

function pluginEnabled(
  pluginRootPath: string,
  manifest: PluginManifest,
  config: AntigravityConfig | null,
): boolean {
  const choice = config?.plugins?.[path.basename(pluginRootPath)]?.enabled;
  return choice ?? manifest.disabled !== true;
}

async function isDirectory(directoryPath: string): Promise<boolean> {
  return (
    (await fs.stat(directoryPath).catch(() => null))?.isDirectory() ?? false
  );
}

async function isSkillDirectory(directoryPath: string): Promise<boolean> {
  try {
    return (await fs.stat(path.join(directoryPath, "SKILL.md"))).isFile();
  } catch {
    return false;
  }
}

async function declaredSkillRoots(
  pluginRootPath: string,
  manifest: PluginManifest,
  origin: ResolvedRootOrigin,
): Promise<AcpResolvedSkillRoot[]> {
  const entries =
    typeof manifest.skills === "string"
      ? [manifest.skills]
      : (manifest.skills ?? []);
  const defaultPath = path.join(pluginRootPath, "skills");
  const seen = new Set([defaultPath]);
  const roots: AcpResolvedSkillRoot[] = [];
  for (const entry of entries) {
    const entryPath = path.resolve(pluginRootPath, entry);
    if (
      seen.has(entryPath) ||
      !isPathWithinDirectory(pluginRootPath, entryPath) ||
      !(await isDirectory(entryPath))
    ) {
      continue;
    }
    seen.add(entryPath);
    roots.push(
      (await isSkillDirectory(entryPath))
        ? { path: entryPath, origin, shape: "skill" }
        : skillsRoot({ origin, path: entryPath, recursive: false }),
    );
  }
  return roots;
}

async function pluginSkillRoots(
  pluginsPath: string,
  origin: ResolvedRootOrigin,
  config: AntigravityConfig | null,
): Promise<AcpResolvedSkillRoot[]> {
  const roots: AcpResolvedSkillRoot[] = [];
  for (const pluginRootPath of await childDirectoryPaths(pluginsPath)) {
    const manifest = await readPluginManifest(pluginRootPath);
    if (manifest === null || !pluginEnabled(pluginRootPath, manifest, config)) {
      continue;
    }
    const plugin = path.basename(pluginRootPath);
    roots.push(
      ...[
        skillsRoot({
          origin,
          path: path.join(pluginRootPath, "skills"),
          recursive: false,
        }),
        ...(await declaredSkillRoots(pluginRootPath, manifest, origin)),
      ].map((root) => ({ ...root, plugin })),
    );
  }
  return roots;
}

async function projectPluginsPaths(
  args: AcpNativeRootsResolverArgs,
): Promise<string[]> {
  if (args.cwd === null) {
    return [];
  }
  const { directories } = await resolveProjectAncestorDirectories(args.cwd);
  return directories.flatMap((directoryPath) =>
    PROJECT_PLUGIN_DIRECTORIES.map((directoryName) =>
      path.join(directoryPath, directoryName, "plugins"),
    ),
  );
}

export const resolveAntigravityNativeRoots: AcpNativeRootsResolver = async (
  args,
) => {
  const geminiDir = path.join(args.homeDir, ".gemini");
  const config = await readJsonFile(
    path.join(geminiDir, "config", "config.json"),
    configSchema,
  );
  const skills: AcpResolvedSkillRoot[] = [];
  for (const pluginsPath of await projectPluginsPaths(args)) {
    skills.push(...(await pluginSkillRoots(pluginsPath, "project", config)));
  }
  for (const pluginsPath of [
    path.join(geminiDir, "config", "plugins"),
    path.join(geminiDir, "plugins"),
  ]) {
    skills.push(...(await pluginSkillRoots(pluginsPath, "user", config)));
  }
  return { skills };
};
