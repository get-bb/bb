import { readFile, realpath } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isPathWithinDirectory } from "@bb/process-utils";
import {
  isPluginSdkImportProvided,
  type PluginEntryKind,
} from "./plugin-sdk-runtime.js";
import { sourceImports } from "./source-imports.js";
import { isRecord, readPluginPackageJsonFile } from "./plugin-manifest.js";

export interface PluginSdkInstallImport {
  entry: PluginEntryKind;
  file: string;
  specifier: string;
  nextHelpers?: string[];
}

const SOURCE_FILE_PATTERN = /\.[cm]?[jt]sx?$/u;
const SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

async function readEntries(rootDir: string) {
  const manifest = await readPluginPackageJsonFile(
    join(rootDir, "package.json"),
  );
  return isRecord(manifest) && isRecord(manifest.bb) ? manifest.bb : {};
}

export async function findPluginSdkInstallImports(
  rootDir: string,
  entries?: Partial<Record<PluginEntryKind, string | undefined>>,
): Promise<PluginSdkInstallImport[]> {
  const bb = entries ?? (await readEntries(rootDir));
  const pluginRoot = await realpath(rootDir);
  const found: PluginSdkInstallImport[] = [];
  for (const entry of ["server", "host", "app"] as const) {
    const entryPath = bb[entry];
    if (typeof entryPath !== "string") continue;
    const pending = [resolve(pluginRoot, entryPath)];
    const visited = new Set<string>();
    for (const path of pending) {
      const file = await readPluginSourceFile(pluginRoot, path);
      if (file === null || visited.has(file.path)) continue;
      visited.add(file.path);
      const relativeFile = relative(pluginRoot, file.path).split(sep).join("/");
      const reported = new Map<string, PluginSdkInstallImport>();
      for (const { specifier, names } of sourceImports(file.source)) {
        if (names.length === 0) continue;
        if (specifier.startsWith("./") || specifier.startsWith("../")) {
          pending.push(resolve(dirname(file.path), specifier));
          continue;
        }
        if (!/^@(?:get-)?bb\/plugin-sdk(?:\/|$)/u.test(specifier)) continue;
        const sdkSpecifier = specifier.replace(/^@bb\//u, "@get-bb/");
        if (isPluginSdkImportProvided(entry, sdkSpecifier, names)) continue;
        let item = reported.get(specifier);
        if (!item) {
          item = { entry, file: relativeFile, specifier };
          reported.set(specifier, item);
          found.push(item);
        }
        if (
          sdkSpecifier === "@get-bb/plugin-sdk/next" ||
          sdkSpecifier === "@get-bb/plugin-sdk/next/app" ||
          sdkSpecifier === "@get-bb/plugin-sdk/next/realtime" ||
          sdkSpecifier === "@get-bb/plugin-sdk/next/system"
        ) {
          item.nextHelpers = [
            ...new Set([...(item.nextHelpers ?? []), ...names]),
          ].sort();
        }
      }
    }
  }
  return found;
}

export async function readPluginSourceFile(
  rootDir: string,
  path: string,
): Promise<{ path: string; source: string } | null> {
  for (const candidate of [
    path,
    path.replace(/\.([cm]?)jsx?$/u, ".$1ts"),
    path.replace(/\.jsx?$/u, ".tsx"),
    ...SOURCE_EXTENSIONS.map((extension) => `${path}${extension}`),
    ...SOURCE_EXTENSIONS.map((extension) => join(path, `index${extension}`)),
  ]) {
    if (
      !SOURCE_FILE_PATTERN.test(candidate) ||
      !isPathWithinDirectory(rootDir, candidate)
    ) {
      continue;
    }
    const sourcePath = await realpath(candidate).catch(() => null);
    if (sourcePath === null || !isPathWithinDirectory(rootDir, sourcePath)) {
      continue;
    }
    const source = await readFile(sourcePath, "utf8").catch(() => null);
    if (source !== null) return { path: sourcePath, source };
  }
  return null;
}
