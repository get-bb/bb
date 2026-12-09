import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { experimental_scanSkillFiles as scanSkillFiles } from "@get-bb/plugin-sdk/provider-bridge";
import { access } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export interface ClaudeSkillPluginRoot {
  id: string;
  path: string;
}

interface ClaudePluginManifest {
  $schema: string;
  name: string;
  version: string;
  description: string;
  author: { name: string };
  skills: string;
}

const MANIFEST_SCHEMA = "https://anthropic.com/claude-code/plugin.schema.json";
const DEFAULT_PROFILE = "default";
const SKILL_PLUGINS_DIR = "skill-plugins-v1";
const VOLATILE_GLOBAL_SKILLS_RE =
  /(?:^|[\\/])global-skills[\\/]([^\\/]+)[\\/]skills$/;
const STALE_TEMP_ENTRY_RE =
  /^(?:\..+\.[0-9a-f-]{36}\.tmp|\.stage-[0-9a-f-]{36})$/;
const STALE_TEMP_MAX_AGE_MS = 60_000;

function stripTrailingSeparators(path: string): string {
  const stripped = path.replace(/[\\/]+$/, "");
  return stripped || path;
}

export function isVolatileGlobalSkillsRoot(
  root: Pick<ClaudeSkillPluginRoot, "id" | "path">,
): boolean {
  if (root.id.startsWith("global-skills:")) {
    return true;
  }
  const match = VOLATILE_GLOBAL_SKILLS_RE.exec(
    stripTrailingSeparators(root.path),
  );
  return match !== null && match[1] !== "." && match[1] !== "..";
}

function resolveProfileDirName(claudeDir?: string): string {
  if (!claudeDir) {
    return DEFAULT_PROFILE;
  }
  const normalized = resolve(claudeDir);
  if (normalized === resolve(join(homedir(), ".claude"))) {
    return DEFAULT_PROFILE;
  }
  return `profile-${createHash("sha256").update(normalized).digest("hex").slice(0, 16)}`;
}

function atomicSymlink(target: string, linkPath: string): void {
  try {
    const stat = lstatSync(linkPath);
    if (stat.isSymbolicLink() && readlinkSync(linkPath) === target) {
      return;
    }
  } catch {}
  const tmpLink = join(
    dirname(linkPath),
    `.${basename(linkPath)}.${randomUUID()}.tmp`,
  );
  symlinkSync(target, tmpLink, "junction");
  try {
    renameSync(tmpLink, linkPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      process.platform === "win32" &&
      (code === "EEXIST" || code === "EPERM" || code === "EISDIR")
    ) {
      rmSync(linkPath, { recursive: true, force: true });
      try {
        renameSync(tmpLink, linkPath);
        return;
      } catch (retryError) {
        rmSync(tmpLink, { force: true });
        throw retryError;
      }
    }
    rmSync(tmpLink, { force: true });
    throw error;
  }
}

function atomicWriteFile(
  filePath: string,
  contents: string,
  mode = 0o600,
): void {
  try {
    if (
      lstatSync(filePath).isFile() &&
      readFileSync(filePath, "utf8") === contents
    ) {
      return;
    }
  } catch {}
  const tmpFile = join(
    dirname(filePath),
    `.${basename(filePath)}.${randomUUID()}.tmp`,
  );
  writeFileSync(tmpFile, contents, { encoding: "utf8", mode });
  try {
    renameSync(tmpFile, filePath);
  } catch (error) {
    rmSync(tmpFile, { force: true });
    throw error;
  }
}

function pathExistsNoFollow(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function pruneStaleTempEntries(
  dir: string,
  nowMs = Date.now(),
  maxAgeMs = STALE_TEMP_MAX_AGE_MS,
): void {
  try {
    for (const name of readdirSync(dir)) {
      if (!STALE_TEMP_ENTRY_RE.test(name)) continue;
      const entry = join(dir, name);
      try {
        if (nowMs - lstatSync(entry).mtimeMs > maxAgeMs) {
          rmSync(entry, { recursive: true, force: true });
        }
      } catch {}
    }
  } catch {}
}

function pluginDirectoryName(root: ClaudeSkillPluginRoot): string {
  return createHash("sha256")
    .update(`${root.id}\0${root.path}`)
    .digest("hex")
    .slice(0, 16);
}

export const CLAUDE_SKILL_PLUGIN_NAME = "bb-global-skills";

const SUFFIXED_SKILL_PLUGIN_NAME = new RegExp(
  `^${CLAUDE_SKILL_PLUGIN_NAME}-[0-9a-f]{8}$`,
);

export function isClaudeSkillPluginName(name: string): boolean {
  return (
    name === CLAUDE_SKILL_PLUGIN_NAME || SUFFIXED_SKILL_PLUGIN_NAME.test(name)
  );
}

function pluginNameFor(
  directory: string,
  takenBy: ReadonlyMap<string, string>,
): string {
  const owner = takenBy.get(CLAUDE_SKILL_PLUGIN_NAME);
  if (owner === undefined || owner === directory) {
    return CLAUDE_SKILL_PLUGIN_NAME;
  }
  return `${CLAUDE_SKILL_PLUGIN_NAME}-${directory.slice(0, 8)}`;
}

export function ensureClaudeSkillPlugin(args: {
  pluginsRoot: string;
  root: ClaudeSkillPluginRoot;
  takenNames?: Map<string, string>;
}): string {
  mkdirSync(args.pluginsRoot, { recursive: true, mode: 0o700 });
  const takenNames = args.takenNames ?? new Map<string, string>();
  const rootKey = pluginDirectoryName(args.root);
  const volatile = isVolatileGlobalSkillsRoot(args.root);
  const primaryOwner = takenNames.get(CLAUDE_SKILL_PLUGIN_NAME);
  const usePrimaryVolatileSlot =
    volatile && (primaryOwner === undefined || primaryOwner === rootKey);

  const directory = usePrimaryVolatileSlot ? "global-skills" : rootKey;
  const name = usePrimaryVolatileSlot
    ? CLAUDE_SKILL_PLUGIN_NAME
    : pluginNameFor(rootKey, takenNames);
  takenNames.set(name, rootKey);

  let skillsTarget = args.root.path;
  if (volatile) {
    const linkName = usePrimaryVolatileSlot
      ? "global-skills-current"
      : `global-skills-current-${rootKey.slice(0, 8)}`;
    const stableLink = join(args.pluginsRoot, linkName);
    const resolvedTarget = resolve(args.root.path);
    if (existsSync(resolvedTarget) || !pathExistsNoFollow(stableLink)) {
      atomicSymlink(resolvedTarget, stableLink);
    }
    skillsTarget = stableLink;
  }

  const pluginPath = join(args.pluginsRoot, directory);
  const manifest: ClaudePluginManifest = {
    $schema: MANIFEST_SCHEMA,
    name,
    version: "0.1.0",
    description: volatile
      ? "Skills injected by bb."
      : `Skills injected by bb (${args.root.id}).`,
    author: { name: "bb" },
    skills: "./skills",
  };
  const manifestContents = `${JSON.stringify(manifest, null, 2)}\n`;

  let publishedFresh = false;
  if (!existsSync(pluginPath)) {
    const staging = join(args.pluginsRoot, `.stage-${randomUUID()}`);
    mkdirSync(join(staging, ".claude-plugin"), {
      recursive: true,
      mode: 0o700,
    });
    try {
      writeFileSync(
        join(staging, ".claude-plugin", "plugin.json"),
        manifestContents,
        { encoding: "utf8", mode: 0o600 },
      );
      symlinkSync(skillsTarget, join(staging, "skills"), "junction");
      try {
        renameSync(staging, pluginPath);
        publishedFresh = true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EEXIST" && code !== "ENOTEMPTY") {
          throw error;
        }
      }
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  if (!publishedFresh) {
    mkdirSync(join(pluginPath, ".claude-plugin"), {
      recursive: true,
      mode: 0o700,
    });
    atomicWriteFile(
      join(pluginPath, ".claude-plugin", "plugin.json"),
      manifestContents,
    );
    atomicSymlink(skillsTarget, join(pluginPath, "skills"));
  }

  pruneStaleTempEntries(args.pluginsRoot);
  pruneStaleTempEntries(join(pluginPath, ".claude-plugin"));
  return pluginPath;
}

export function createClaudeSkillPluginsRoot(
  baseDir = join(tmpdir(), "bb-claude-skill-plugins"),
  claudeDir?: string,
): string {
  const pluginsRoot = join(
    baseDir,
    SKILL_PLUGINS_DIR,
    resolveProfileDirName(claudeDir),
  );
  mkdirSync(pluginsRoot, { recursive: true, mode: 0o700 });
  return pluginsRoot;
}

export async function filterClaudeSkillRoots(args: {
  roots: readonly ClaudeSkillPluginRoot[];
  cwd: string;
  pluginsRoot: string;
  claudeDir: string;
}): Promise<ClaudeSkillPluginRoot[]> {
  const nativeRoots = [join(args.claudeDir, "skills")];
  let directory = args.cwd;
  while (true) {
    nativeRoots.push(join(directory, ".claude", "skills"));
    if (
      await access(join(directory, ".git")).then(
        () => true,
        () => false,
      )
    )
      break;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  const native = (
    await Promise.all(
      nativeRoots.map((root) =>
        scanSkillFiles({
          path: root,
          shape: "skill",
          boundaryPath: null,
          skipIfManifest: ".claude-plugin/plugin.json",
        }),
      ),
    )
  ).flat();
  const identity = (file: { name: string; contentSha256: string }) =>
    `${file.name}\0${file.contentSha256}`;
  const seen = new Set(native.map(identity));
  const filtered: ClaudeSkillPluginRoot[] = [];
  for (const root of args.roots) {
    const files = await scanSkillFiles({
      path: root.path,
      shape: "skill",
      boundaryPath: null,
    });
    const retained = files.filter((file) => {
      if (seen.has(identity(file))) return false;
      seen.add(identity(file));
      return true;
    });
    if (retained.length === 0) continue;
    if (retained.length === files.length) {
      filtered.push(root);
      continue;
    }
    const hash = createHash("sha256")
      .update(
        JSON.stringify(
          retained.map((file) => [
            file.name,
            file.realPath,
            file.contentSha256,
          ]),
        ),
      )
      .digest("hex");
    const filteredRoot = join(args.pluginsRoot, "filtered");
    const filteredPath = join(filteredRoot, hash);
    if (!existsSync(filteredPath)) {
      mkdirSync(filteredRoot, { recursive: true, mode: 0o700 });
      const staging = join(filteredRoot, `.stage-${randomUUID()}`);
      mkdirSync(staging, { mode: 0o700 });
      try {
        for (const file of retained) {
          symlinkSync(
            dirname(file.realPath),
            join(staging, file.name),
            "junction",
          );
        }
        try {
          renameSync(staging, filteredPath);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "EEXIST" && code !== "ENOTEMPTY") {
            throw error;
          }
        }
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
      pruneStaleTempEntries(filteredRoot);
    }
    filtered.push({ id: root.id, path: filteredPath });
  }
  return filtered;
}

export function claudeSkillsConfigDirectory(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR
    ? resolve(env.CLAUDE_CONFIG_DIR)
    : join(homedir(), ".claude");
}
