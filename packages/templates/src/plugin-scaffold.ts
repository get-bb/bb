import { randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import semverCompare from "semver/functions/compare.js";
import minVersion from "semver/ranges/min-version.js";
import {
  derivePluginId,
  PLUGIN_API_MINIMUM_SDK,
  PLUGIN_API_VERSION,
} from "@bb/domain";
import {
  PLUGIN_PREVIEW_COMPONENTS,
  PLUGIN_SHIMMED_TYPE_DEPENDENCIES,
  PLUGIN_STARTER_DEPENDENCIES,
  PLUGIN_STARTER_FILES,
} from "./generated/plugin-starter-files.generated.js";
import { type PluginStarter, v1Starter } from "./plugin-starter-v1.js";

interface ScaffoldPluginArgs {
  targetDir: string;
  packageName: string;
  bbVersion: string;
  previewApi?: boolean;
}

interface PluginSdkLayout {
  kind: "vendored" | "package";
  pin: string | null;
}

export async function resolvePluginSdkLayout(
  rootDir: string,
): Promise<PluginSdkLayout> {
  const pin = await readDeclaredSdkPin(rootDir);
  const hasVendoredTypes =
    (await pathExists(join(rootDir, "types", "bb-plugin-sdk.d.ts"))) ||
    (await pathExists(join(rootDir, "types", "bb-plugin-sdk-app.d.ts")));
  const hasPathMap = await tsconfigMapsSdk(rootDir);
  return {
    kind: hasVendoredTypes || hasPathMap ? "vendored" : "package",
    pin,
  };
}

const SDK_PATH_MAP_PREFIXES = ["@get-bb/plugin-sdk", "@bb/plugin-sdk"] as const;

const VENDORED_DECLARATIONS = [
  "bb-plugin-sdk.d.ts",
  "bb-plugin-sdk-app.d.ts",
] as const;

const LEGACY_SDK_SPECIFIER_PATTERN =
  /(["'])@bb\/plugin-sdk((?:\/[^"'\n]*)?)\1/g;

const PLUGIN_SOURCE_EXTENSIONS = [".ts", ".tsx"] as const;
const UNSCANNED_DIRECTORIES = new Set([
  "dist",
  "node_modules",
  ".git",
  "types",
]);
const MAX_SOURCE_SCAN_DEPTH = 12;

type PluginSdkField = "dependencies" | "devDependencies";
type PluginSdkRelocation = "none" | "moved" | "deduplicated";

interface MigratePluginArgs {
  rootDir: string;
  sdkVersion: string;
  sdkInDependencies: boolean;
  dryRun?: boolean;
}

export interface PluginPackageLayoutMigration {
  changed: boolean;
  pin: { from: string | null; to: string } | null;
  sdkField: PluginSdkField;
  sdkRelocation: PluginSdkRelocation;
  enginesFloor: { from: string | null; to: string } | null;
  removedPathMaps: string[];
  removedIncludes: string[];
  deletedFiles: string[];
  removedTypesDir: boolean;
  rewrittenImports: RewrittenSdkImportFile[];
}

interface RewrittenSdkImportFile {
  path: string;
  imports: number;
}

export async function migratePluginToPackageLayout(
  args: MigratePluginArgs,
): Promise<PluginPackageLayoutMigration> {
  const { rootDir, sdkVersion, sdkInDependencies, dryRun = false } = args;
  const manifestPlan = await planManifest(rootDir, sdkVersion, {
    sdkInDependencies,
    minimumSdk: sdkVersion,
    shimmedTypePins: "none",
  });
  const typesPlan = await planVendoredDeletions(rootDir);
  const tsconfigPlan = await planTsconfig(rootDir, {
    removeTypesIncludes: typesPlan.removedTypesDir,
  });
  const importPlan = await planSdkImportRewrites(rootDir);
  const result: PluginPackageLayoutMigration = {
    changed:
      manifestPlan.text !== null ||
      tsconfigPlan.text !== null ||
      typesPlan.deletedFiles.length > 0 ||
      typesPlan.removedTypesDir ||
      importPlan.length > 0,
    pin: manifestPlan.pin,
    sdkField: manifestPlan.sdkField,
    sdkRelocation: manifestPlan.sdkRelocation,
    enginesFloor: manifestPlan.enginesFloor,
    removedPathMaps: tsconfigPlan.removedPathMaps,
    removedIncludes: tsconfigPlan.removedIncludes,
    deletedFiles: typesPlan.deletedFiles,
    removedTypesDir: typesPlan.removedTypesDir,
    rewrittenImports: importPlan,
  };
  if (dryRun) return result;
  if (manifestPlan.text !== null) {
    await writeJsonFileAtomically(rootDir, "package.json", manifestPlan.text);
  }
  const typesDir = join(rootDir, "types");
  for (const relativePath of typesPlan.deletedFiles) {
    await assertWritableTypesDir(rootDir, typesDir);
    const filePath = join(rootDir, relativePath);
    const stats = await statNoFollow(filePath, relativePath);
    if (stats === null) continue;
    if (!stats.isFile()) {
      throw new Error(`${relativePath} is not a regular file`);
    }
    await rm(filePath, { force: true });
  }
  if (typesPlan.removedTypesDir) {
    await assertWritableTypesDir(rootDir, typesDir);
    await rmdir(typesDir).catch(() => undefined);
    result.removedTypesDir = (await statNoFollow(typesDir, "types")) === null;
  }
  const appliedTsconfigPlan =
    typesPlan.removedTypesDir && !result.removedTypesDir
      ? await planTsconfig(rootDir, { removeTypesIncludes: false })
      : tsconfigPlan;
  result.removedIncludes = appliedTsconfigPlan.removedIncludes;
  if (appliedTsconfigPlan.text !== null) {
    await writeJsonFileAtomically(
      rootDir,
      "tsconfig.json",
      appliedTsconfigPlan.text,
    );
  }
  for (const file of importPlan) {
    await rewriteSdkImportsInFile(rootDir, file.path);
  }
  return result;
}

async function rewriteSdkImportsInFile(
  rootDir: string,
  relativePath: string,
): Promise<void> {
  const filePath = join(rootDir, ...relativePath.split("/"));
  await assertInsidePlugin(rootDir, dirname(filePath), relativePath);
  const stats = await statNoFollow(filePath, relativePath);
  if (stats === null || !stats.isFile()) return;
  const current = await readFile(filePath, "utf8");
  const rewritten = rewriteLegacySdkSpecifiers(current);
  if (rewritten.imports === 0) return;
  await writeFileAtomically(filePath, relativePath, rewritten.text);
}

function rewriteLegacySdkSpecifiers(content: string): {
  text: string;
  imports: number;
} {
  let imports = 0;
  const text = content.replace(
    LEGACY_SDK_SPECIFIER_PATTERN,
    (_match, quote: string, subpath: string) => {
      imports += 1;
      return `${quote}@get-bb/plugin-sdk${subpath}${quote}`;
    },
  );
  return { text, imports };
}

interface PluginSourceFile {
  path: string;
  content: string;
}

export async function readPluginSourceFiles(
  rootDir: string,
): Promise<PluginSourceFile[]> {
  const found: PluginSourceFile[] = [];
  const walk = async (
    dir: string,
    prefix: string,
    depth: number,
  ): Promise<void> => {
    if (depth > MAX_SOURCE_SCAN_DEPTH) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(
      () => null,
    );
    if (entries === null) return;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        if (UNSCANNED_DIRECTORIES.has(entry.name)) continue;
        if (entry.name.startsWith(".")) continue;
        await walk(join(dir, entry.name), path, depth + 1);
        continue;
      }
      if (
        !entry.isFile() ||
        !PLUGIN_SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))
      )
        continue;
      const content = await readFile(join(dir, entry.name), "utf8").catch(
        () => null,
      );
      if (content !== null) found.push({ path, content });
    }
  };
  await walk(rootDir, "", 0);
  return found.sort((a, b) => (a.path < b.path ? -1 : 1));
}

async function planSdkImportRewrites(
  rootDir: string,
): Promise<RewrittenSdkImportFile[]> {
  const found: RewrittenSdkImportFile[] = [];
  for (const { path, content } of await readPluginSourceFiles(rootDir)) {
    const { imports } = rewriteLegacySdkSpecifiers(content);
    if (imports > 0) found.push({ path, imports });
  }
  return found;
}

async function assertInsidePlugin(
  rootDir: string,
  path: string,
  label: string,
): Promise<void> {
  const [realRoot, realPath] = await Promise.all([
    realpath(rootDir),
    realpath(path),
  ]);
  const rel = relative(realRoot, realPath);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`${label} resolves outside the plugin (${realPath})`);
  }
}

interface SetPluginSdkPinArgs {
  minimumSdk?: string;
  addPluginPackage?: boolean;
  rootDir: string;
  sdkVersion: string;
  sdkInDependencies: boolean;
  dryRun?: boolean;
}

export interface ShimmedTypePinChange {
  name: string;
  from: string | null;
  to: string;
  movedFromDependencies: boolean;
}

const PLUGIN_PACKAGE = "@get-bb/plugin";

interface PluginSdkPinChange {
  pluginPin: { from: string | null; to: string } | null;
  enginesFloor: ManifestPlan["enginesFloor"];
  pin: { from: string | null; to: string } | null;
  sdkField: PluginSdkField;
  sdkRelocation: PluginSdkRelocation;
  shimmedTypePins: ShimmedTypePinChange[];
}

export async function setPluginSdkPin(
  args: SetPluginSdkPinArgs,
): Promise<PluginSdkPinChange | null> {
  const { rootDir, sdkVersion, sdkInDependencies, dryRun = false } = args;
  const plan = await planManifest(rootDir, sdkVersion, {
    sdkInDependencies,
    minimumSdk: args.minimumSdk,
    addPluginPackage: args.addPluginPackage ?? false,
    shimmedTypePins: "declared",
  });
  if (plan.text === null) return null;
  if (!dryRun) {
    await writeJsonFileAtomically(rootDir, "package.json", plan.text);
  }
  return {
    pluginPin: plan.pluginPin,
    pin: plan.pin,
    sdkField: plan.sdkField,
    sdkRelocation: plan.sdkRelocation,
    shimmedTypePins: plan.shimmedTypePins,
    enginesFloor: plan.enginesFloor,
  };
}

interface ManifestPlan {
  pluginPin: { from: string | null; to: string } | null;
  pin: { from: string | null; to: string } | null;
  sdkField: PluginSdkField;
  sdkRelocation: PluginSdkRelocation;
  shimmedTypePins: ShimmedTypePinChange[];
  enginesFloor: { from: string | null; to: string } | null;
  text: string | null;
}

type ShimmedTypePinPolicy = "none" | "declared";

async function planManifest(
  rootDir: string,
  sdkVersion: string,
  options: {
    sdkInDependencies: boolean;
    minimumSdk: string | undefined;
    addPluginPackage?: boolean;
    shimmedTypePins: ShimmedTypePinPolicy;
  },
): Promise<ManifestPlan> {
  const path = join(rootDir, "package.json");
  await statNoFollow(path, "package.json");
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    throw new Error("package.json could not be read");
  }
  let manifest: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error("not an object");
    }
    manifest = parsed as Record<string, unknown>;
  } catch {
    throw new Error("package.json is not valid JSON");
  }

  const sdkField: PluginSdkField = options.sdkInDependencies
    ? "dependencies"
    : "devDependencies";
  const otherField: PluginSdkField = options.sdkInDependencies
    ? "devDependencies"
    : "dependencies";
  const declared = asRecord(manifest[sdkField])["@get-bb/plugin-sdk"];
  const otherDeclared = asRecord(manifest[otherField])["@get-bb/plugin-sdk"];
  const sdkRelocation: PluginSdkRelocation =
    typeof otherDeclared !== "string"
      ? "none"
      : typeof declared === "string"
        ? "deduplicated"
        : "moved";
  const declaredVersion =
    typeof declared === "string"
      ? declared
      : typeof otherDeclared === "string"
        ? otherDeclared
        : null;
  const pluginPin = planPluginPackagePin(
    manifest,
    options.addPluginPackage ?? false,
  );
  const pin =
    declaredVersion === sdkVersion ||
    (declaredVersion === null && pluginPin !== undefined)
      ? null
      : { from: declaredVersion, to: sdkVersion };
  if (pin !== null || sdkRelocation !== "none") {
    if (sdkRelocation !== "none") {
      const deps = asRecord(manifest[otherField]);
      delete deps["@get-bb/plugin-sdk"];
      if (Object.keys(deps).length === 0) {
        delete manifest[otherField];
      } else {
        manifest[otherField] = deps;
      }
    }
    manifest[sdkField] = insertDependency(
      asRecord(manifest[sdkField]),
      "@get-bb/plugin-sdk",
      sdkVersion,
    );
  }

  const shimmedTypePins = applyShimmedTypePins(
    manifest,
    options.shimmedTypePins,
  );

  let enginesFloor: ManifestPlan["enginesFloor"] = null;
  const minimumSdk = maximumFloor(
    options.minimumSdk,
    pluginPin === undefined ? undefined : PLUGIN_API_MINIMUM_SDK,
  );
  if (minimumSdk) {
    const engines = asRecord(manifest.engines);
    const current = engines.bbPluginSdk;
    const from = typeof current === "string" ? current : null;
    if (isFloorBelow(from, minimumSdk)) {
      enginesFloor = { from, to: `>=${minimumSdk}` };
      manifest.engines = { ...engines, bbPluginSdk: enginesFloor.to };
    }
  }

  if (
    !pluginPin &&
    pin === null &&
    sdkRelocation === "none" &&
    shimmedTypePins.length === 0 &&
    enginesFloor === null
  ) {
    return {
      pluginPin: null,
      pin: null,
      sdkField,
      sdkRelocation: "none",
      shimmedTypePins: [],
      enginesFloor: null,
      text: null,
    };
  }
  return {
    pluginPin: pluginPin ?? null,
    pin,
    sdkField,
    sdkRelocation,
    shimmedTypePins,
    enginesFloor,
    text: reserialize(raw, manifest),
  };
}

function planPluginPackagePin(
  manifest: Record<string, unknown>,
  add: boolean,
): ManifestPlan["pluginPin"] | undefined {
  const dependencies = asRecord(manifest.dependencies);
  const devDependencies = asRecord(manifest.devDependencies);
  const declared =
    dependencies[PLUGIN_PACKAGE] ?? devDependencies[PLUGIN_PACKAGE];
  const to = `^${PLUGIN_API_VERSION}`;
  if (typeof declared !== "string") {
    if (!add) return undefined;
    manifest.dependencies = insertDependency(dependencies, PLUGIN_PACKAGE, to);
    return { from: null, to };
  }
  const linked = /^(?:workspace|file|link):/u.test(declared);
  if (
    typeof dependencies[PLUGIN_PACKAGE] === "string" &&
    devDependencies[PLUGIN_PACKAGE] === undefined &&
    (linked || !isFloorBelow(declared, PLUGIN_API_VERSION))
  )
    return null;
  if (devDependencies[PLUGIN_PACKAGE] !== undefined) {
    delete devDependencies[PLUGIN_PACKAGE];
    if (Object.keys(devDependencies).length === 0)
      delete manifest.devDependencies;
    else manifest.devDependencies = devDependencies;
  }
  const next = linked ? declared : to;
  manifest.dependencies = insertDependency(dependencies, PLUGIN_PACKAGE, next);
  return { from: declared, to: next };
}

function maximumFloor(
  left: string | undefined,
  right: string | undefined,
): string | undefined {
  if (left === undefined || right === undefined) return left ?? right;
  return semverCompare(left, right) >= 0 ? left : right;
}

function applyShimmedTypePins(
  manifest: Record<string, unknown>,
  policy: ShimmedTypePinPolicy,
): ShimmedTypePinChange[] {
  if (policy === "none") return [];
  const changes: ShimmedTypePinChange[] = [];
  const deps = asRecord(manifest.dependencies);
  let devDeps = asRecord(manifest.devDependencies);
  let depsChanged = false;
  for (const [name, hostVersion] of Object.entries(
    PLUGIN_SHIMMED_TYPE_DEPENDENCIES,
  )) {
    const runtimeDeclared = deps[name];
    const devDeclared = devDeps[name];
    const inDependencies = typeof runtimeDeclared === "string";
    const declared =
      typeof devDeclared === "string"
        ? devDeclared
        : inDependencies
          ? runtimeDeclared
          : null;
    if (declared === null) continue;
    if (declared === hostVersion && !inDependencies) continue;
    changes.push({
      name,
      from: declared,
      to: hostVersion,
      movedFromDependencies: inDependencies,
    });
    if (inDependencies) {
      delete deps[name];
      depsChanged = true;
    }
    devDeps = insertDependency(devDeps, name, hostVersion);
  }
  if (changes.length === 0) return [];
  if (depsChanged) {
    if (Object.keys(deps).length === 0) {
      delete manifest.dependencies;
    } else {
      manifest.dependencies = deps;
    }
  }
  manifest.devDependencies = devDeps;
  return changes;
}

function readSdkPinFrom(manifest: Record<string, unknown>): string | null {
  for (const field of ["devDependencies", "dependencies"] as const) {
    const declared = asRecord(manifest[field])["@get-bb/plugin-sdk"];
    if (typeof declared === "string") return declared;
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function insertDependency(
  deps: Record<string, unknown>,
  name: string,
  version: string,
): Record<string, unknown> {
  if (name in deps) return { ...deps, [name]: version };
  const keys = Object.keys(deps);
  const sorted = keys.every(
    (key, index) => index === 0 || keys[index - 1]! < key,
  );
  if (!sorted) return { ...deps, [name]: version };
  const next: Record<string, unknown> = {};
  let inserted = false;
  for (const key of keys) {
    if (!inserted && name < key) {
      next[name] = version;
      inserted = true;
    }
    next[key] = deps[key];
  }
  if (!inserted) next[name] = version;
  return next;
}

function compareSdkFloor(range: string, version: string) {
  try {
    const floor = minVersion(range);
    return floor === null ? undefined : semverCompare(floor, version);
  } catch {
    return undefined;
  }
}

export function pluginSdkFloorAtLeast(range: string, version: string): boolean {
  return (compareSdkFloor(range, version) ?? -1) >= 0;
}

function isFloorBelow(range: string | null, version: string): boolean {
  if (!range?.trim()) return true;
  return (compareSdkFloor(range, version) ?? 0) < 0;
}

interface TsconfigPlan {
  removedPathMaps: string[];
  removedIncludes: string[];
  text: string | null;
}

function isSdkPathMapKey(key: string): boolean {
  return SDK_PATH_MAP_PREFIXES.some(
    (name) => key === name || key.startsWith(`${name}/`),
  );
}

async function planTsconfig(
  rootDir: string,
  options: { removeTypesIncludes: boolean },
): Promise<TsconfigPlan> {
  const empty: TsconfigPlan = {
    removedPathMaps: [],
    removedIncludes: [],
    text: null,
  };
  const path = join(rootDir, "tsconfig.json");
  if ((await statNoFollow(path, "tsconfig.json")) === null) return empty;
  const raw = await readFile(path, "utf8");
  let tsconfig: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error("not an object");
    }
    tsconfig = parsed as Record<string, unknown>;
  } catch {
    throw new Error(
      "tsconfig.json is not valid JSON — remove the @get-bb/plugin-sdk paths entry by hand",
    );
  }

  const compilerOptions = asRecord(tsconfig.compilerOptions);
  const paths = asRecord(compilerOptions.paths);
  const removedPathMaps = Object.keys(paths).filter(isSdkPathMapKey);
  const include = Array.isArray(tsconfig.include) ? tsconfig.include : null;
  const removedIncludes =
    include === null || !options.removeTypesIncludes
      ? []
      : include.filter(
          (entry): entry is string =>
            typeof entry === "string" &&
            (entry === "types" || entry.startsWith("types/")),
        );
  if (removedPathMaps.length === 0 && removedIncludes.length === 0) {
    return empty;
  }

  if (removedPathMaps.length > 0) {
    const nextPaths = Object.fromEntries(
      Object.entries(paths).filter(([key]) => !removedPathMaps.includes(key)),
    );
    if (Object.keys(nextPaths).length === 0) {
      delete compilerOptions.paths;
    } else {
      compilerOptions.paths = nextPaths;
    }
    tsconfig.compilerOptions = compilerOptions;
  }
  if (removedIncludes.length > 0 && include !== null) {
    tsconfig.include = include.filter(
      (entry) => typeof entry !== "string" || !removedIncludes.includes(entry),
    );
  }
  return {
    removedPathMaps,
    removedIncludes,
    text: reserialize(raw, tsconfig),
  };
}

async function planVendoredDeletions(
  rootDir: string,
): Promise<{ deletedFiles: string[]; removedTypesDir: boolean }> {
  const typesDir = join(rootDir, "types");
  await assertWritableTypesDir(rootDir, typesDir);
  if ((await statNoFollow(typesDir, "types")) === null) {
    return { deletedFiles: [], removedTypesDir: false };
  }
  const deletedFiles: string[] = [];
  for (const name of VENDORED_DECLARATIONS) {
    const stats = await statNoFollow(join(typesDir, name), `types/${name}`);
    if (stats === null) continue;
    if (!stats.isFile()) throw new Error(`types/${name} is not a regular file`);
    deletedFiles.push(`types/${name}`);
  }
  const remaining = (await readdir(typesDir)).filter(
    (name) => !deletedFiles.includes(`types/${name}`),
  );
  return { deletedFiles, removedTypesDir: remaining.length === 0 };
}

function reserialize(raw: string, value: Record<string, unknown>): string {
  const indentMatch = /\n([ \t]+)"/.exec(raw);
  const indent = indentMatch === null ? 2 : indentMatch[1]!;
  const serialized = JSON.stringify(value, null, indent);
  return raw.endsWith("\n") ? `${serialized}\n` : serialized;
}

async function writeJsonFileAtomically(
  rootDir: string,
  name: string,
  text: string,
): Promise<void> {
  await writeFileAtomically(join(rootDir, name), name, text);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function readDeclaredSdkPin(rootDir: string): Promise<string | null> {
  const manifest = await readJsonFile(join(rootDir, "package.json"));
  return manifest === null ? null : readSdkPinFrom(manifest);
}

async function tsconfigMapsSdk(rootDir: string): Promise<boolean> {
  const tsconfigPath = join(rootDir, "tsconfig.json");
  const tsconfig = await readJsonFile(tsconfigPath);
  if (tsconfig === null) {
    let raw: string;
    try {
      raw = await readFile(tsconfigPath, "utf8");
    } catch {
      return false;
    }
    return (
      raw.includes('"@get-bb/plugin-sdk') || raw.includes('"@bb/plugin-sdk')
    );
  }
  const compilerOptions = tsconfig.compilerOptions;
  if (typeof compilerOptions !== "object" || compilerOptions === null) {
    return false;
  }
  const paths = (compilerOptions as Record<string, unknown>).paths;
  if (typeof paths !== "object" || paths === null) return false;
  return Object.keys(paths).some(isSdkPathMapKey);
}

async function readJsonFile(
  path: string,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function statNoFollow(
  path: string,
  label: string,
): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (stats.isSymbolicLink()) {
    throw new Error(`refusing to write through the symbolic link ${label}`);
  }
  return stats;
}

async function assertWritableTypesDir(
  rootDir: string,
  typesDir: string,
): Promise<void> {
  const stats = await statNoFollow(typesDir, "types");
  if (stats === null) return;
  if (!stats.isDirectory())
    throw new Error("types exists but is not a directory");
  const [realRoot, realTypes] = await Promise.all([
    realpath(rootDir),
    realpath(typesDir),
  ]);
  const rel = relative(realRoot, realTypes);
  if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`types resolves outside the plugin (${realTypes})`);
  }
}

async function writeFileAtomically(
  filePath: string,
  label: string,
  content: string,
): Promise<void> {
  const suffix = `${process.pid}-${randomBytes(6).toString("hex")}.bb-tmp`;
  const tempPath = `${filePath}.${suffix}`;
  if (await pathExists(tempPath)) {
    throw new Error(
      `refusing to overwrite the temporary file ${label}.${suffix}`,
    );
  }
  await writeFile(tempPath, content, { flag: "wx" });
  try {
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

function pluginNameOf(packageName: string): string {
  return derivePluginId(packageName)
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function enginesRange(bbVersion: string): string {
  const match = /^(\d+)\.(\d+)/.exec(bbVersion);
  return match ? `>=${match[1]}.${match[2]}` : ">=0.0";
}

function registryRef(bbVersion: string): string {
  return bbVersion === "0.0.0" ? "main" : `desktop-v${bbVersion}`;
}

function componentsJsonSource(bbVersion: string): string {
  return `${JSON.stringify(
    {
      $schema: "https://ui.shadcn.com/schema.json",
      style: "new-york",
      tsx: true,
      tailwind: {
        config: "",
        css: "app.css",
        baseColor: "neutral",
        cssVariables: true,
      },
      aliases: {
        components: "@/components",
        ui: "@/components/ui",
        lib: "@/lib",
        utils: "@/lib/utils",
        hooks: "@/hooks",
      },
      registries: {
        "@bb": `https://raw.githubusercontent.com/get-bb/bb/${registryRef(bbVersion)}/packages/plugin-registry/r/{name}.json`,
      },
    },
    null,
    2,
  )}\n`;
}

function previewStarter(packageName: string): PluginStarter {
  const id = derivePluginId(packageName);
  return {
    sdkFloor: PLUGIN_API_MINIMUM_SDK,
    manifest: {
      exports: { "./contract": "./contract.ts" },
      scripts: { test: "vitest run" },
    },
    dependencies: { [PLUGIN_PACKAGE]: `^${PLUGIN_API_VERSION}` },
    devDependencies: {
      "@testing-library/react": "^16.3.2",
      jsdom: "^29.1.1",
      react: "^19.2.0",
      "react-dom": "^19.2.0",
      vitest: "^5.1.2",
    },
    files: {
      "contract.ts": contractSource(id),
      "server.ts": serverEntrySource(packageName),
      "server.test.ts": serverTestSource(),
      "app.tsx": appEntrySource(packageName),
      "app.test.tsx": appTestSource(),
      "vitest.config.ts": vitestConfigSource(),
      ...PLUGIN_PREVIEW_COMPONENTS,
    },
    readme: {
      files: `- \`contract.ts\` — what the plugin offers: a \`Todos\` service. The page uses it,
  and so can any other plugin.
- \`server.ts\` — the server entry: the list in \`ctx.storage.kv\`, the \`Todos\`
  service, a \`bb ${id}\` command and a setting.
- \`app.tsx\` — the app entry: an **Example todos** page in the left sidebar
  (\`shell.navPanel.add\`) built from the vendored components.
- \`server.test.ts\` — a test that runs the server entry against a fake bb.
- \`app.test.tsx\` — a test that uses the page with that same server entry.
  \`vitest.config.ts\` lets tests import from \`@/\`, as the page does.
`,
      usage: `## Let other plugins use it

Everything in \`contract.ts\` is an API. Another plugin adds \`Todos\` to
\`inject\` and calls \`ctx.${serviceKey(id)}\`; its page uses \`useService(Todos)\`.
People can call it too: \`bb plugin services\` lists it and
\`bb plugin call ${id} list\` runs it. Add an \`event\` for things that happen, a
\`hook\` to let others decide something, or a \`slot\` to let them add to your page.
\`package.json\` exports the contract, so plugins can import it from this package.

`,
      runtime: "@get-bb/plugin-sdk/app",
      types: `The plugin API is the npm package \`@get-bb/plugin\` (\`^${PLUGIN_API_VERSION}\` in
\`dependencies\`, because \`bb plugin build\` bundles part of it). After
\`npm install\`, its declarations are in \`node_modules/@get-bb/plugin/dist/\`:
\`core.d.ts\` lists bb's services, and \`shell.d.ts\` the places in the UI.

\`\`\`
bb plugin types          # move this plugin to the running BB's API version
bb plugin types --check  # CI: fail when it is behind
\`\`\`

`,
    },
  };
}

function contractSource(id: string): string {
  return `// What this plugin offers: to its own page, to the CLI, and to other plugins.
// Another plugin adds Todos to \`inject\` and calls ctx.${serviceKey(id)}.
import { defineService, method, state } from "@get-bb/plugin";
import { z } from "zod";

const todoSchema = z.object({
  id: z.string(),
  title: z.string(),
  done: z.boolean(),
  createdAt: z.string(),
});
export type Todo = z.infer<typeof todoSchema>;

export const Todos = defineService("${id}", {
  /** A \`state\` can be followed: a page that shows it updates by itself. */
  list: state({ output: z.array(todoSchema) }),
  add: method({
    input: z.object({ title: z.string().trim().min(1).max(200) }),
    output: todoSchema,
  }),
  /** With an \`id\`, callers write todos.setDone(id, { done: true }). */
  setDone: method({
    id: z.string(),
    input: z.object({ done: z.boolean() }),
    output: todoSchema,
  }),
  remove: method({ id: z.string() }),
}, {
  // Raise this when you change Todos: "1.1" to add something, "2.0" if a plugin
  // that uses the old one would break.
  version: "1.0",
});
`;
}

function serverEntrySource(packageName: string): string {
  const id = derivePluginId(packageName);
  const name = pluginNameOf(packageName);
  return `// ${packageName} — the server entry: storage, rules and commands.
//
// The example is a todo list. One store serves the Example todos page
// (app.tsx), the \`bb ${id}\` command below, and any plugin that injects Todos.
import { randomUUID } from "node:crypto";
import { Cli, Storage } from "@get-bb/plugin";
import {
  Refusal,
  cliCommand,
  defineCli,
  definePlugin,
} from "@get-bb/plugin/server";
import { Todos, type Todo } from "./contract";

const json = { type: "boolean", description: "Print JSON" } as const;
const todoId = [
  { name: "todo-id", description: "An id from the list", required: true },
] as const;

export default definePlugin({
  // The services this plugin uses. Each one is then on \`ctx\`, and bb waits
  // until all of them are available.
  inject: [Cli, Storage],
  provides: [Todos],
  // Shown in bb's settings and in \`bb plugin config ${id}\`. When one changes,
  // bb applies the plugin again with the new value.
  settings: {
    showDone: {
      type: "boolean",
      label: "Show completed todos",
      default: true,
    },
  },
  apply(ctx) {
    // JSON values up to 256 KB each. For more data use ctx.storage.sqlite().
    const read = async () => (await ctx.storage.kv.get<Todo[]>("todos")) ?? [];
    async function write(next: Todo[]) {
      await ctx.storage.kv.set("todos", next);
      todos.refresh("list");
    }
    function find(items: Todo[], id: string) {
      const todo = items.find((item) => item.id === id);
      if (todo === undefined)
        throw new Refusal({ code: "not_found", message: \`No todo with id \${id}\` });
      return todo;
    }

    async function list() {
      const items = await read();
      return ctx.settings.showDone ? items : items.filter((todo) => !todo.done);
    }
    async function add(title: string) {
      const todo: Todo = {
        id: randomUUID().slice(0, 8),
        title,
        done: false,
        createdAt: new Date().toISOString(),
      };
      await write([...(await read()), todo]);
      return todo;
    }
    async function setDone(id: string, done: boolean) {
      const items = await read();
      const todo = find(items, id);
      todo.done = done;
      await write(items);
      return todo;
    }
    async function remove(id: string) {
      const items = await read();
      find(items, id);
      await write(items.filter((todo) => todo.id !== id));
    }

    const todos = ctx.provide(Todos, {
      list,
      add: ({ title }) => add(title),
      setDone: (id, { done }) => setDone(id, done),
      remove,
    });

    const show = (todo: Todo) =>
      \`[\${todo.done ? "x" : " "}] \${todo.id}  \${todo.title}\`;
    const reply = (asJson: boolean, value: unknown, text: string) => ({
      exitCode: 0,
      stdout: asJson ? JSON.stringify(value) : text,
    });
    // bb builds the help text and the agents' command list from this.
    ctx.cli.register(
      defineCli({
        name: "${id}",
        summary: "Manage the ${name} plugin's example todo list",
        commands: {
          list: cliCommand({
            summary: "List todos",
            options: { json },
            async run({ options }) {
              const items = await list();
              return reply(
                options.json,
                items,
                items.length === 0 ? "No todos." : items.map(show).join("\\n"),
              );
            },
          }),
          add: cliCommand({
            summary: "Add a todo",
            positionals: [
              { name: "title", description: "What to do", required: true },
            ],
            options: { json },
            async run({ positionals, options }) {
              const title = positionals.title.trim();
              if (title === "")
                return { exitCode: 1, stderr: "A todo needs a title." };
              const todo = await add(title);
              return reply(options.json, todo, \`Added \${show(todo)}\`);
            },
          }),
          done: cliCommand({
            summary: "Mark a todo done",
            positionals: todoId,
            options: { json },
            async run({ positionals, options }) {
              const todo = await setDone(positionals["todo-id"], true);
              return reply(options.json, todo, show(todo));
            },
          }),
          undo: cliCommand({
            summary: "Mark a todo not done",
            positionals: todoId,
            options: { json },
            async run({ positionals, options }) {
              const todo = await setDone(positionals["todo-id"], false);
              return reply(options.json, todo, show(todo));
            },
          }),
          remove: cliCommand({
            summary: "Remove a todo",
            positionals: todoId,
            options: { json },
            async run({ positionals, options }) {
              const id = positionals["todo-id"];
              await remove(id);
              return reply(options.json, { removed: true, id }, \`Removed \${id}\`);
            },
          }),
        },
      }),
    );

    // Everything above is removed when the plugin stops. For timers and
    // connections of your own, start them in ctx.effect and return the cleanup.
    // For a long-running worker, inject Background.
  },
});
`;
}

function appEntrySource(packageName: string): string {
  const id = derivePluginId(packageName);
  return `// ${packageName} — the app entry: what the user sees.
//
// The components under components/ui/ are yours: edit them freely, and add more
// from the BB registry with \`npx shadcn add @bb/<name>\` (see components.json).
import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Shell } from "@get-bb/plugin";
import {
  definePlugin,
  useMutation,
  useObserve,
  useService,
} from "@get-bb/plugin/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Todos, type Todo } from "./contract";

function TodoRow({
  todo,
  onToggle,
  onRemove,
}: {
  todo: Todo;
  onToggle: (done: boolean) => void;
  onRemove: () => void;
}) {
  return (
    <li className="flex items-center gap-3 py-2.5 text-sm">
      <Checkbox
        checked={todo.done}
        onCheckedChange={(checked) => onToggle(checked === true)}
        aria-label={\`Mark "\${todo.title}" \${todo.done ? "not done" : "done"}\`}
      />
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          todo.done && "text-muted-foreground line-through",
        )}
      >
        {todo.title}
      </span>
      <span className="hidden font-mono text-xs text-muted-foreground sm:inline">
        {todo.id}
      </span>
      <Button
        variant="ghost"
        size="icon"
        className="size-7 text-muted-foreground hover:text-foreground"
        aria-label={\`Remove "\${todo.title}"\`}
        onClick={onRemove}
      >
        <Icon name="Trash2" className="size-4" />
      </Button>
    </li>
  );
}

/** The dashed box BB's own list pages use for loading and empty states. */
function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground"
    >
      {children}
    </div>
  );
}

// Colors come from the theme's tokens (text-muted-foreground, border-border),
// never from fixed grays. The frame matches BB's own pages.
function TodosPage() {
  const todos = useService(Todos);
  // Follows the list: a change from this page, another window or an agent's
  // \`bb ${id} add\` shows up here at once.
  const list = useObserve(todos.list());
  const add = useMutation(todos.add);
  const setDone = useMutation(todos.setDone, {
    optimistic: (predict, id, { done }) =>
      predict(todos.list(), (items) =>
        items.map((todo) => (todo.id === id ? { ...todo, done } : todo)),
      ),
  });
  const remove = useMutation(todos.remove);
  const [title, setTitle] = useState("");
  const items = list.data;
  const error =
    add.error ??
    setDone.error ??
    remove.error ??
    (list.status === "error" ? list.error : null);
  const busy = add.pending.length > 0;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (title.trim() === "" || busy) return;
    add.run({ title }).then(
      () => setTitle(""),
      () => {},
    );
  };
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-3xl px-4 pb-4 pt-3 md:px-5 md:pt-4">
        <p className="text-sm text-muted-foreground">
          Agents keep this list with <code>bb ${id}</code>; the skill in{" "}
          <code>skills/example-todos</code> tells them how.
        </p>
        <form onSubmit={submit} className="mt-4 flex items-center gap-2">
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="What needs doing?"
            aria-label="New todo"
          />
          <Button type="submit" disabled={busy || title.trim() === ""}>
            <Icon name="Plus" className="size-4" />
            Add
          </Button>
        </form>
        {error === null ? null : (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error.message}
          </p>
        )}
        <div className="mt-4">
          {items === undefined ? (
            error === null && <EmptyState>Loading todos…</EmptyState>
          ) : items.length === 0 ? (
            <EmptyState>
              Nothing to do. Add one above, or run{" "}
              <code>bb ${id} add "Ship it"</code>.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card px-4">
              {items.map((todo) => (
                <TodoRow
                  key={todo.id}
                  todo={todo}
                  onToggle={(done) =>
                    void setDone.run(todo.id, { done }).catch(() => {})
                  }
                  onRemove={() => void remove.run(todo.id).catch(() => {})}
                />
              ))}
            </ul>
          )}
        </div>
        {items !== undefined && items.length > 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {items.filter((todo) => todo.done).length} of {items.length} done
          </p>
        ) : null}
      </div>
    </div>
  );
}

export default definePlugin({
  inject: [Shell, Todos],
  apply({ shell }) {
    // A page with an entry in the left sidebar, at /plugins/${id}/example-todos.
    // Shell has the other places: tabs, commands, settings and more.
    shell.navPanel.add({
      id: "example-todos",
      title: "Example todos",
      icon: "ListTodo",
      path: "example-todos",
      component: TodosPage,
    });
  },
});
`;
}

function serverTestSource(): string {
  return `import { startPlugin } from "@get-bb/plugin/testing";
import { expect, it } from "vitest";
import { Todos } from "./contract";
import plugin from "./server";

it("adds, completes and removes todos", async () => {
  const bb = await startPlugin(plugin);
  const todos = bb.service(Todos);
  const todo = await todos.add({ title: "  Ship it  " });
  expect(todo).toMatchObject({ title: "Ship it", done: false });
  await todos.setDone(todo.id, { done: true });
  expect(await todos.list()).toMatchObject([{ id: todo.id, done: true }]);
  await todos.remove(todo.id);
  expect(await todos.list()).toEqual([]);
  await expect(todos.remove(todo.id)).rejects.toThrow("No todo with id");
  await bb.stop();
});
`;
}

function appTestSource(): string {
  return `// @vitest-environment jsdom
import { Shell } from "@get-bb/plugin";
import { startPlugin } from "@get-bb/plugin/testing";
import { addedTo, loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { fireEvent } from "@testing-library/react";
import { expect, it } from "vitest";
import app from "./app";
import server from "./server";

it("shows a todo once it is added", async () => {
  const bb = await startPlugin(server);
  const loaded = await loadPluginApp(app);
  const page = renderSlot(
    addedTo(loaded, Shell, "navPanel")[0]!,
    { subPath: "" },
    { services: bb.services },
  );
  fireEvent.change(page.getByLabelText("New todo"), {
    target: { value: "Ship it" },
  });
  fireEvent.click(page.getByText("Add"));
  expect(await page.findByText("Ship it")).toBeTruthy();
  await bb.stop();
});
`;
}

function vitestConfigSource(): string {
  return `import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
});
`;
}

function serviceKey(id: string): string {
  return id.replace(/[-/]+(.)/gu, (_match, letter: string) =>
    letter.toUpperCase(),
  );
}

function tsconfigSource(starter: PluginStarter): string {
  return `${JSON.stringify(
    {
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        lib: ["ES2022", "DOM"],
        types: ["node"],
        paths: { "@/*": ["./*"] },
        noEmit: true,
        skipLibCheck: false,
      },
      include: [
        ...Object.keys(starter.files).filter((file) => !file.includes("/")),
        "components",
        "lib",
        "hooks",
      ],
    },
    null,
    2,
  )}\n`;
}

function skillSource(packageName: string): string {
  const id = derivePluginId(packageName);
  const name = pluginNameOf(packageName);
  return `---
name: example-todos
description: Read and update the ${name} plugin's example todo list with the \`bb ${id}\` CLI. Use when the user asks to add, complete, reopen, remove, or review todos, or when the steps of a task should be tracked as todos.
---

# Example todos

The ${name} plugin keeps one todo list. The Example todos page in the BB sidebar and
the \`bb ${id}\` command read and write the same list, so a change from either
side shows in the other at once.

## Commands

| Command | Effect |
| --- | --- |
| \`bb ${id} list\` | Show every todo with its id. \`[x]\` marks a done todo. |
| \`bb ${id} add <title>\` | Add a todo. Quote a title that has spaces. |
| \`bb ${id} done <todo-id>\` | Mark a todo done. |
| \`bb ${id} undo <todo-id>\` | Mark a todo not done. |
| \`bb ${id} remove <todo-id>\` | Delete a todo. |

Add \`--json\` to any command when the output drives code.

## Procedure

1. Run \`bb ${id} list\` before you change the list. Use the ids it prints;
   never guess an id.
2. Add todos one at a time with a short title that starts with a verb:
   \`bb ${id} add "Write the release notes"\`.
3. When you finish a todo, mark it done: \`bb ${id} done <todo-id>\`. Do not
   remove a todo to mark it done.
4. Remove a todo only when the user asks for it or when it duplicates
   another todo.
5. End with a short summary of what you added, completed, or removed.

## Rules

- Change the list only through \`bb ${id}\`. Do not edit bb.db or the plugin's
  storage directly.
- A non-zero exit with "No todo with id" means the id is stale: run
  \`bb ${id} list\` again.
`;
}

function pluginOverviewSource(packageName: string): string {
  const id = derivePluginId(packageName);
  return `Keep a todo list beside the work it belongs to, in the sidebar and in
your agent threads.

## What you get

- An **Example todos** page in the left sidebar that adds, completes, and
  removes todos.
- A \`bb ${id}\` command that does the same from a terminal.
- Live updates, so a change made in one place reaches every open page at once.

## How it works

The todos live in this plugin's own storage on the BB server, one list per
installation. Nothing leaves the machine, and the plugin needs no account, API
key, or external service.

## For agents

The bundled skill tells an agent to read the list with \`bb ${id} list\`, add
one todo at a time with \`bb ${id} add\`, and close finished work with
\`bb ${id} done\`.
`;
}

function readmeSource(packageName: string, starter: PluginStarter): string {
  const id = derivePluginId(packageName);
  return `# ${packageName}

A BB plugin that keeps a todo list. It shows every surface a plugin can own:

${starter.readme.files}- \`skills/example-todos/SKILL.md\` — a skill that tells agents how to keep the list
  with \`bb ${id}\`. BB imports it into agent threads automatically.
- \`PLUGIN_OVERVIEW.md\` — the store listing text: a longer version of
  \`bb.description\` that the plugin detail page shows under it. See
  [Store listing](#store-listing).

Try it: install the plugin, open **Example todos** in the sidebar, then run
\`bb ${id} add "Ship it"\` in a terminal. The page updates at once.

${starter.readme.usage}## UI components

\`components/ui/\` is vendored source you own (the shadcn model): edit the
files freely — they never update out from under you. Add more from the BB
component registry (the full shadcn set, version-matched to your BB install
via the pinned ref in \`components.json\`):

\`\`\`
npx shadcn add @bb/select @bb/table
\`\`\`

Run \`npm install\` once before \`bb plugin build\` — the vendored components'
npm deps bundle into your dist. React, and BB-shimmed packages like the
radix portal primitives and \`sonner\` (\`import { toast } from "sonner"\`
reaches BB's own toaster), are provided by the BB app at runtime and never
bundled. Every shimmed package is declared in \`devDependencies\` at the
host's version so those imports typecheck; keep them there (never in
\`dependencies\`, which would bundle a second copy), and \`bb plugin types\`
repins declared packages alongside the SDK; unused packages may be removed. Ship \`dist/\` (npm tarball or committed for
git installs) so people installing your plugin never need npm.

## Manifest

\`package.json\` is the plugin manifest. Notable fields:

- \`bb.server\` — backend entry (required).
- \`bb.app\` — frontend entry. Delete it, \`app.tsx\`, \`components/\`,
  \`hooks/\`, and \`lib/\` for a headless plugin.
- \`bb.skills\` — skill roots; omitted here, so BB reads \`skills/\`. Each
  directory with a \`SKILL.md\` is one skill, named after the directory.
- \`bb.name\` and \`bb.description\` — required human-facing identity.
- \`keywords\` and \`bbMarketplace\` — the public marketplace listing; see
  [Publish](#publish). BB ignores both when it loads the plugin.
- \`bb.branding\` — required; declare \`icon\` as a BB icon name or a
  plugin-relative compact SVG, or declare \`logo.light\` (with optional
  \`logo.dark\`). Logo assets must be relative \`.svg\`, \`.png\`, or
  \`.webp\` files.
- \`engines.bb\` — supported bb app version range.
- \`engines.bbPluginSdk\` — the lowest plugin SDK you need (scaffold:
  \`>=${starter.sdkFloor}\`). BB reads this as a floor, not a ceiling: a later
  SDK in the same major still loads your plugin.
- \`dependencies\` — every package your source imports that BB does not provide.
  \`bb plugin build\` inlines them into \`dist/\`, and git installs resolve this
  list alone, so a build-required package here rather than in
  \`devDependencies\` is what keeps your plugin installable. \`devDependencies\`
  is for types and tooling only (BB shims React, the portal primitives, and
  \`${starter.readme.runtime}\` at runtime — never bundle them).

Run \`bb plugin build\` before publishing git/npm installs. It writes
\`dist/server.js\` + \`server.meta.json\` and \`app.js\` / \`app.css\` /
\`app.meta.json\`. Each \`*.meta.json\` stamps SDK major/version,
\`artifactFormatVersion\`, \`pluginId\`, \`pluginVersion\`, and
\`builtWith\` so managed installs can verify the artifacts. \`app.meta.json\`
also lists \`runtimeSlots\`, the shimmed host modules the bundle imports.

## Store listing

Two texts describe the plugin in the store. \`bb.description\` in package.json
is the one-sentence hook on every browse card and the lead paragraph on the
detail page; keep it under about 140 characters. \`PLUGIN_OVERVIEW.md\` is the
same claim at length, shown in an Overview section under that paragraph.
Rewrite the scaffold's copy for your plugin, and update it whenever
\`bb.description\` changes, so the two never disagree.

The public marketplace reads this file from your release. Keep it under 4000
characters (aim for 700 to 1800) and use headings, paragraphs, emphasis, code,
blockquotes, lists, thematic breaks, and absolute https links only — raw HTML,
images, tables, footnotes, and task lists are rejected. Do not open with a
\`#\` title or repeat \`bb.description\` verbatim; the page shows both
directly above.

## Publish

Listing on the public marketplace is self-service, and listings are not
reviewed by BB:

1. Set \`bbMarketplace.category\` in package.json to a marketplace category
   (\`bb plugin publish --check\` lists them). It is optional but
   recommended: without one, people browsing by category miss the plugin.
   Optionally add
   \`secondaryCategories\` (up to 3) and \`screenshots\` (up to 6 relative
   PNG, JPEG, or WebP paths, at least 1200 px wide and at most 2 MiB each).
   Other \`keywords\` become search tags.
2. Run \`bb plugin publish --check\`. It checks everything the marketplace
   checks and prints the exact next steps. It never pushes or publishes.
3. GitHub: give the public repository the \`bb-plugin\` topic, then push a
   release tag such as \`v0.1.0\` (the \`v\` is required). npm: keep
   \`bb-plugin\` in \`keywords\` and run \`npm publish\`.

The listing appears within about 30 minutes. To update it, release a new
version the same way.

## Install

From this directory (\`bb plugin new\` already ran the install; a fresh clone
needs it):

\`\`\`
npm install
bb plugin install .
\`\`\`

After editing sources, reload:

\`\`\`
bb plugin reload ${id}
\`\`\`

Or let \`bb plugin dev\` rebuild and reload on every save.

## Configure

\`\`\`
bb plugin config ${id}
bb plugin config ${id} set showDone false
bb plugin reload ${id}
\`\`\`

## Types & API reference

${starter.readme.types}Ask BB to write plugins for you: the \`bb-plugin-authoring\` skill documents
the whole surface with examples.

Confused by the API, or need something the types don't explain? Clone the BB
repo and read the source: <https://github.com/get-bb/bb>.
`;
}

export async function scaffoldPlugin(args: ScaffoldPluginArgs): Promise<void> {
  const { targetDir, packageName, bbVersion } = args;
  const name = pluginNameOf(packageName);
  const starter = args.previewApi
    ? previewStarter(packageName)
    : v1Starter(packageName, name);
  try {
    await mkdir(targetDir, { recursive: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`directory already exists: ${targetDir}`);
    }
    throw error;
  }
  await writeFile(
    join(targetDir, "package.json"),
    JSON.stringify(
      {
        name: packageName,
        version: "0.1.0",
        type: "module",
        keywords: ["bb-plugin"],
        engines: {
          bb: enginesRange(bbVersion),
          bbPluginSdk: `>=${starter.sdkFloor}`,
        },
        bb: {
          name,
          description: "A BB plugin with an example todo list.",
          branding: { icon: "ListTodo" },
          server: "./server.ts",
          app: "./app.tsx",
        },
        bbMarketplace: {},
        ...starter.manifest,
        dependencies: {
          ...starter.dependencies,
          ...PLUGIN_STARTER_DEPENDENCIES,
          zod: "^4.6.5",
        },
        devDependencies: {
          ...starter.devDependencies,
          "@types/better-sqlite3": "^9.6.0",
          "@types/node": "^22.0.0",
          "@types/react": "^19.0.0",
          "@types/react-dom": "^19.0.0",
          "better-sqlite3": "^13.0.3",
          "cron-parser": "^5.5.0",
          hono: "^4.11.9",
          typescript: "^5.7.0",
          ...PLUGIN_SHIMMED_TYPE_DEPENDENCIES,
        },
      },
      null,
      2,
    ) + "\n",
  );
  await writeFile(join(targetDir, "tsconfig.json"), tsconfigSource(starter));
  const files = {
    ...Object.fromEntries(
      PLUGIN_STARTER_FILES.map(({ target, content }) => [target, content]),
    ),
    ...starter.files,
  };
  for (const [target, content] of Object.entries(files)) {
    const filePath = join(targetDir, target);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content);
  }
  await writeFile(
    join(targetDir, "components.json"),
    componentsJsonSource(bbVersion),
  );
  const skillDir = join(targetDir, "skills", "example-todos");
  await mkdir(skillDir, { recursive: true });
  await writeFile(join(skillDir, "SKILL.md"), skillSource(packageName));
  await writeFile(join(targetDir, ".gitignore"), "dist/\nnode_modules/\n");
  await writeFile(
    join(targetDir, "README.md"),
    readmeSource(packageName, starter),
  );
  await writeFile(
    join(targetDir, "PLUGIN_OVERVIEW.md"),
    pluginOverviewSource(packageName),
  );
}
