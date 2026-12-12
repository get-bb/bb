import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { PluginProviderDeclaration } from "@get-bb/plugin-sdk";
import {
  experimental_filterResolvedNativeRoots,
  type ExperimentalNativeRootsResolveAnswer,
} from "@get-bb/plugin-sdk/host";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { resolveCodexHome } from "./codex-home.js";

export const CODEX_NATIVE_ROOTS_DECLARATION: Pick<
  PluginProviderDeclaration,
  "experimental_nativeSkillRoots" | "experimental_resolvesNativeRoots"
> = {
  experimental_nativeSkillRoots: {
    user: [".codex/skills", ".agents/skills"],
    project: [".codex/skills", { path: ".agents/skills", ancestors: true }],
  },
  experimental_resolvesNativeRoots: true,
};

export type CodexResolvedSkillRoot = NonNullable<
  ExperimentalNativeRootsResolveAnswer["skills"]
>[number];

export interface ResolveCodexNativeRootsArgs {
  homeDir: string;
  env: Readonly<Record<string, string | undefined>>;
}

const PLUGIN_MANIFEST_FILE_NAME = "plugin.json";
const PLUGIN_MANIFEST_DIRECTORIES = [".codex-plugin", ".claude-plugin"];
const AGENT_PLUGINS_SCHEMA_URL =
  "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const CODEX_CONFIG_FILE_NAME = "config.toml";

const pluginPathListSchema = z.union([z.string(), z.array(z.string())]);

const pluginManifestSchema = z
  .object({
    $schema: z.string().optional(),
    name: z.string().min(1).optional(),
    skills: pluginPathListSchema.optional(),
  })
  .passthrough();

const codexConfigSchema = z
  .object({
    plugins: z
      .record(
        z.string(),
        z.unknown().transform((value) => {
          const parsed = z
            .object({ enabled: z.boolean().optional() })
            .passthrough()
            .safeParse(value);
          return parsed.success ? parsed.data : null;
        }),
      )
      .optional(),
  })
  .passthrough();

interface CodexPluginManifest {
  name: string | undefined;
  skills: readonly string[] | null;
}

interface CodexPluginInstall {
  rootPath: string;
  modifiedAtMs: number;
  manifest: CodexPluginManifest;
}

export async function resolveCodexNativeRoots(
  args: ResolveCodexNativeRootsArgs,
): Promise<ExperimentalNativeRootsResolveAnswer> {
  const codexHome = resolveCodexHome(args.homeDir, args.env);
  const skillsRootPath = path.join(codexHome, "skills");
  const skills: CodexResolvedSkillRoot[] = [
    { path: skillsRootPath, origin: "user", shape: "skills" },
    {
      path: path.join(skillsRootPath, ".system"),
      origin: "user",
      shape: "skills",
    },
    ...(await resolveCodexPluginSkillRoots(codexHome)),
  ];
  return {
    skills: experimental_filterResolvedNativeRoots(
      { skills },
      { warn: console.warn },
    ).answer.skills,
  };
}

export function readCodexEnabledPluginIds(
  content: string,
): ReadonlySet<string> {
  let value: unknown;
  try {
    value = parseToml(content);
  } catch {
    return new Set();
  }
  const parsed = codexConfigSchema.safeParse(value);
  if (!parsed.success) {
    return new Set();
  }
  return new Set(
    Object.entries(parsed.data.plugins ?? {})
      .filter(([, table]) => table !== null && table.enabled !== false)
      .map(([pluginId]) => pluginId),
  );
}

async function readCodexEnabledPlugins(
  codexHome: string,
): Promise<ReadonlySet<string>> {
  try {
    return readCodexEnabledPluginIds(
      await fs.readFile(path.join(codexHome, CODEX_CONFIG_FILE_NAME), "utf8"),
    );
  } catch {
    return new Set();
  }
}

async function readPluginManifestFile(
  filePath: string,
): Promise<z.infer<typeof pluginManifestSchema> | null> {
  let content: string;
  try {
    content = await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(content);
  } catch {
    return null;
  }
  const parsed = pluginManifestSchema.safeParse(parsedJson);
  return parsed.success ? parsed.data : null;
}

async function readCodexPluginManifest(
  pluginRootPath: string,
): Promise<CodexPluginManifest | null> {
  const rootManifest = await readPluginManifestFile(
    path.join(pluginRootPath, PLUGIN_MANIFEST_FILE_NAME),
  );
  if (rootManifest?.$schema === AGENT_PLUGINS_SCHEMA_URL) {
    return { name: rootManifest.name, skills: null };
  }
  for (const directory of PLUGIN_MANIFEST_DIRECTORIES) {
    const manifest = await readPluginManifestFile(
      path.join(pluginRootPath, directory, PLUGIN_MANIFEST_FILE_NAME),
    );
    if (manifest !== null) {
      return {
        name: manifest.name,
        skills:
          manifest.skills === undefined
            ? null
            : typeof manifest.skills === "string"
              ? [manifest.skills]
              : manifest.skills,
      };
    }
  }
  return null;
}

async function readCodexPluginInstall(
  rootPath: string,
): Promise<CodexPluginInstall | null> {
  const manifest = await readCodexPluginManifest(rootPath);
  if (manifest === null) {
    return null;
  }
  try {
    const stat = await fs.stat(rootPath);
    return { rootPath, modifiedAtMs: stat.mtimeMs, manifest };
  } catch {
    return null;
  }
}

async function resolveLatestPluginInstall(
  pluginCacheRootPath: string,
): Promise<CodexPluginInstall | null> {
  let latest: CodexPluginInstall | null = null;
  for (const entry of await readDirectoryEntries(pluginCacheRootPath)) {
    const install = await readCodexPluginInstall(
      path.join(pluginCacheRootPath, entry.name),
    );
    if (
      install !== null &&
      (latest === null || install.modifiedAtMs > latest.modifiedAtMs)
    ) {
      latest = install;
    }
  }
  return latest;
}

async function readDirectoryEntries(directoryPath: string): Promise<Dirent[]> {
  try {
    const entries = await fs.readdir(directoryPath, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .sort((left, right) => left.name.localeCompare(right.name));
  } catch {
    return [];
  }
}

async function statOrNull(filePath: string) {
  return fs.stat(filePath).catch(() => null);
}

function manifestEntryPath(rootPath: string, entry: string): string | null {
  if (!entry.startsWith("./")) {
    return null;
  }
  const relative = entry.slice(2);
  if (relative === "" || relative.split(/[\\/]/u).includes("..")) {
    return null;
  }
  return path.resolve(rootPath, relative);
}

async function manifestEntryRoot(
  entryPath: string,
  namePrefix: string,
): Promise<CodexResolvedSkillRoot | null> {
  if (!(await statOrNull(entryPath))?.isDirectory()) {
    return null;
  }
  const skillFile = await statOrNull(path.join(entryPath, "SKILL.md"));
  return {
    path: entryPath,
    origin: "user",
    namePrefix,
    shape: skillFile?.isFile() ? "skill" : "skills",
  };
}

async function pluginSkillRoots(
  install: CodexPluginInstall,
  namePrefix: string,
): Promise<CodexResolvedSkillRoot[]> {
  const entryPaths = (install.manifest.skills ?? []).flatMap((entry) => {
    const entryPath = manifestEntryPath(install.rootPath, entry);
    return entryPath === null ? [] : [entryPath];
  });
  if (entryPaths.length === 0) {
    const skillsPath = path.join(install.rootPath, "skills");
    return (await statOrNull(skillsPath))?.isDirectory()
      ? [{ path: skillsPath, origin: "user", namePrefix, shape: "skills" }]
      : [];
  }
  const roots: CodexResolvedSkillRoot[] = [];
  for (const entryPath of entryPaths) {
    const root = await manifestEntryRoot(entryPath, namePrefix);
    if (root !== null && !roots.some((other) => other.path === root.path)) {
      roots.push(root);
    }
  }
  return roots;
}

async function resolveCodexPluginSkillRoots(
  codexHome: string,
): Promise<CodexResolvedSkillRoot[]> {
  const enabledPlugins = await readCodexEnabledPlugins(codexHome);
  const cacheRootPath = path.join(codexHome, "plugins", "cache");
  const roots: CodexResolvedSkillRoot[] = [];
  for (const marketplaceEntry of await readDirectoryEntries(cacheRootPath)) {
    const marketplacePath = path.join(cacheRootPath, marketplaceEntry.name);
    for (const pluginEntry of await readDirectoryEntries(marketplacePath)) {
      if (!enabledPlugins.has(`${pluginEntry.name}@${marketplaceEntry.name}`)) {
        continue;
      }
      const install = await resolveLatestPluginInstall(
        path.join(marketplacePath, pluginEntry.name),
      );
      if (install === null) {
        continue;
      }
      const name = install.manifest.name ?? pluginEntry.name;
      for (const root of await pluginSkillRoots(install, `${name}:`)) {
        if (!roots.some((other) => other.path === root.path)) {
          roots.push(root);
        }
      }
    }
  }
  return roots;
}
