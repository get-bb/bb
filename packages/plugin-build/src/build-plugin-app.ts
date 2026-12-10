import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { derivePluginId } from "@bb/domain";
import type { Metafile, Plugin } from "esbuild";
import {
  PLUGIN_THEME_CSS,
  TW_ANIMATE_CSS,
} from "./generated/plugin-theme.generated.js";
import { renameIntoPlace } from "./rename-into-place.js";
import {
  RUNTIME_EXPORT_MANIFEST,
  RUNTIME_PACKAGE_VERSIONS,
} from "./generated/runtime-export-manifest.generated.js";
import type { PluginBuildToolchain } from "./toolchain.js";
import { createPluginArtifactMeta } from "./plugin-artifact-meta.js";
import {
  isRecord,
  readPluginPackageJsonFile,
  resolveManifestEntryFile,
  validatePluginBuildManifest,
} from "./plugin-manifest.js";
import {
  HOST_LOADED_RUNTIME_SLOTS,
  LEGACY_PLUGIN_SDK_APP_SPECIFIER,
  PLUGIN_SDK_APP_SPECIFIER,
  RUNTIME_SLOT_BY_SPECIFIER,
  SHARED_UI_ICON_SPECIFIER,
  SHARED_UI_VOICE_INPUT_TEXTAREA_SPECIFIER,
  VERSIONED_RUNTIME_SLOT_BY_SPECIFIER,
} from "./runtime-shims.mjs";
import { retiredSdkMemberWarnings } from "./retired-sdk-members.js";
import {
  extractTailwindSourceExclusions,
  findUnnamedPluginRoots,
  pluginScopeRoots,
  scopePluginUtilities,
} from "./scope-plugin-utilities.js";
import {
  ZOD_LOCALE_STUB_NAMESPACE,
  zodLocaleStubPlugin,
} from "./zod-locale-stub.mjs";

export {
  RUNTIME_SLOT_BY_SPECIFIER,
  SHIMMED_TYPE_PACKAGES,
} from "./runtime-shims.mjs";

const SHARED_UI_SOURCE_IMPORTER = /[\\/]shared-ui[\\/]src[\\/]/;
const SHARED_UI_RUNTIME_MODULES: ReadonlyMap<string, string> = new Map([
  ["/shared-ui/src/components/ui/icon", SHARED_UI_ICON_SPECIFIER],
  [
    "/shared-ui/src/components/ui/voice-input-textarea",
    SHARED_UI_VOICE_INPUT_TEXTAREA_SPECIFIER,
  ],
]);

export function sharedUiRuntimeModuleFor(
  importPath: string,
  importer: string,
): string | null {
  if (!SHARED_UI_SOURCE_IMPORTER.test(importer)) return null;
  const resolved = resolve(dirname(importer), importPath)
    .replace(/\\/g, "/")
    .replace(/\.(?:tsx?|jsx?)$/, "");
  for (const [suffix, specifier] of SHARED_UI_RUNTIME_MODULES) {
    if (resolved.endsWith(suffix)) return specifier;
  }
  return null;
}

let freshFacadeImportSequence = 0;

async function freshModuleExports(moduleUrl: string): Promise<string[]> {
  const freshUrl = new URL(moduleUrl);
  freshUrl.searchParams.set(
    "bb-plugin-build",
    String(++freshFacadeImportSequence),
  );
  const moduleNamespace = await import(freshUrl.href);
  return Object.keys(moduleNamespace).sort();
}

async function pluginSdkAppExports(
  pluginSdkAppModuleUrl: string | undefined,
): Promise<readonly string[]> {
  if (pluginSdkAppModuleUrl !== undefined) {
    return freshModuleExports(pluginSdkAppModuleUrl);
  }
  let resolvedModuleUrl: string;
  try {
    resolvedModuleUrl = import.meta.resolve(PLUGIN_SDK_APP_SPECIFIER);
  } catch {
    const names = RUNTIME_EXPORT_MANIFEST[PLUGIN_SDK_APP_SPECIFIER];
    if (!names) {
      throw new Error(
        `no runtime export manifest entry for "${PLUGIN_SDK_APP_SPECIFIER}"`,
      );
    }
    return names;
  }
  return freshModuleExports(resolvedModuleUrl);
}

async function shimExportsOf(
  requestedSpecifier: string,
  pluginSdkAppModuleUrl: string | undefined,
): Promise<readonly string[]> {
  const specifier =
    requestedSpecifier === LEGACY_PLUGIN_SDK_APP_SPECIFIER
      ? PLUGIN_SDK_APP_SPECIFIER
      : requestedSpecifier;
  if (specifier === PLUGIN_SDK_APP_SPECIFIER) {
    return [
      ...new Set([
        ...(await pluginSdkAppExports(pluginSdkAppModuleUrl)),
        ...Object.keys(RETIRED_PLUGIN_SDK_APP_EXPORTS),
      ]),
    ];
  }
  const names = RUNTIME_EXPORT_MANIFEST[specifier];
  if (!names) {
    throw new Error(`no runtime export manifest entry for "${specifier}"`);
  }
  return names;
}

async function shimModuleSource(
  specifier: string,
  slot: string,
  pluginSdkAppModuleUrl: string | undefined,
): Promise<string> {
  const names = await shimExportsOf(specifier, pluginSdkAppModuleUrl);
  return [
    `const runtime = globalThis.__bbPluginRuntime;`,
    ...(HOST_LOADED_RUNTIME_SLOTS.includes(slot)
      ? [
          `if (runtime != null && runtime.${slot} == null && typeof runtime.loadRuntimeSlot === "function") {`,
          `  await runtime.loadRuntimeSlot(${JSON.stringify(slot)});`,
          `}`,
        ]
      : []),
    `if (runtime == null || runtime.${slot} == null) {`,
    `  throw new Error(${JSON.stringify(
      `Cannot load "${specifier}": this bundle must be loaded by the BB app, which provides the shared plugin runtime (globalThis.__bbPluginRuntime).`,
    )});`,
    `}`,
    `const mod = runtime.${slot};`,
    `export default ("default" in mod ? mod.default : mod);`,
    `export const {`,
    ...names.map((name) => `  ${name},`),
    `} = mod;`,
    ``,
  ].join("\n");
}

const SHIM_NAMESPACE = "bb-plugin-runtime-shim";

export const PLUGIN_APP_ENTRY_FILE = "app.js";
export const PLUGIN_APP_CHUNK_DIRECTORY = "chunks";

const RETIRED_PLUGIN_SDK_APP_EXPORTS: Readonly<Record<string, string>> = {
  experimental_useSidebarThreadPullRequest:
    'Render <experimental_ThreadRowMetadata thread={thread} /> in the row to draw bb\'s pull request badge, or read pull requests from the GitHub PR Status plugin: experimental_useRpcKeyedQuery({ pluginId: "bb--github-pr-status", contract, method: "pullRequests", keys: [thread.environment.id] }). See "Migrating from experimental_useSidebarThreadPullRequest" in the bb-plugin-authoring skill.',
  experimental_useThreadContextKind:
    "To keep a context segment out of the context row where the thread context card shows the same thing, register it with app.slots.experimental_threadContextItem({ id, title, group, banner: { summary, action, details, useVisible }, card: { row } }) instead of checking the kind in useVisible: bb then leaves the banner part out of panes that show the card. See frontend-thread-context-card.md in the bb-plugin-authoring skill.",
};

const NAMED_IMPORT_PATTERN =
  /import\s+(type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/gu;

async function retiredPluginSdkAppImports(
  importer: string,
  specifier: string,
): Promise<string[]> {
  const source = await readFile(importer, "utf8");
  const retired: string[] = [];
  for (const match of source.matchAll(NAMED_IMPORT_PATTERN)) {
    if (match[1] !== undefined || match[3] !== specifier) continue;
    for (const entry of (match[2] ?? "").split(",")) {
      const [name] = entry.trim().split(/\s+as\s+/u);
      if (
        name !== undefined &&
        !name.startsWith("type ") &&
        RETIRED_PLUGIN_SDK_APP_EXPORTS[name] !== undefined
      ) {
        retired.push(name);
      }
    }
  }
  return retired;
}
function exactSpecifierFilter(specifiers: readonly string[]): RegExp {
  return new RegExp(
    `^(${specifiers
      .map((specifier) => specifier.replace(/[/@.-]/g, "\\$&"))
      .join("|")})$`,
  );
}

const SHIM_FILTER = exactSpecifierFilter(
  Object.keys(RUNTIME_SLOT_BY_SPECIFIER),
);
const VERSIONED_SHIM_FILTER = exactSpecifierFilter(
  Object.keys(VERSIONED_RUNTIME_SLOT_BY_SPECIFIER),
);
const VERSIONED_RESOLVE_MARK = "bb-plugin-versioned-runtime-resolve";

function runtimeSlotOf(specifier: string): string | undefined {
  return (
    RUNTIME_SLOT_BY_SPECIFIER[specifier] ??
    VERSIONED_RUNTIME_SLOT_BY_SPECIFIER[specifier]
  );
}

function parseRelease(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function hostProvidesPackageVersion(
  hostVersion: string,
  pluginVersion: string,
): boolean {
  const host = parseRelease(hostVersion);
  const plugin = parseRelease(pluginVersion);
  if (host === null || plugin === null) return hostVersion === pluginVersion;
  const [hostMajor, hostMinor, hostPatch] = host;
  const [pluginMajor, pluginMinor, pluginPatch] = plugin;
  if (pluginMajor !== hostMajor) return false;
  if (pluginMinor !== hostMinor) return pluginMinor < hostMinor;
  return pluginPatch <= hostPatch;
}

async function installedPackageVersion(
  resolvedPath: string,
  packageName: string,
): Promise<string | null> {
  for (
    let dir = dirname(resolvedPath);
    dir !== dirname(dir);
    dir = dirname(dir)
  ) {
    const manifest = join(dir, "package.json");
    if (!existsSync(manifest)) continue;
    const parsed: unknown = JSON.parse(await readFile(manifest, "utf8"));
    if (
      isRecord(parsed) &&
      parsed.name === packageName &&
      typeof parsed.version === "string"
    ) {
      return parsed.version;
    }
  }
  return null;
}

export function runtimeShimPlugin(
  pluginSdkAppModuleUrl?: string,
  { hostProvidedZod }: { hostProvidedZod: boolean } = {
    hostProvidedZod: false,
  },
): Plugin {
  return {
    name: "bb-plugin-runtime-shims",
    setup(build) {
      build.onLoad(
        { filter: /\.[cm]?[jt]sx?$/, namespace: "file" },
        async (args) => {
          if (
            args.path.includes("/node_modules/") ||
            args.path.includes("\\node_modules\\")
          )
            return undefined;
          const source = await readFile(args.path, "utf8");
          const warnings = [];
          const migration =
            "See bb-plugin-authoring, frontend-registration.md#tab-api-migration.";
          if (/\.\s*threadPanelAction\s*\(/u.test(source)) {
            warnings.push({
              text: `threadPanelAction is retired from SDK typings. Use app.slots.experimental_tab({ context: { kind: "thread" }, availability: "action", id, title, icon, component, run }). Existing bundles remain supported. ${migration}`,
            });
          }
          if (
            /\bfixedTabs\s*:/u.test(source) &&
            /\.\s*navPanel\s*\(/u.test(source)
          ) {
            warnings.push({
              text: `navPanel.fixedTabs is retired from SDK typings. Register each tab with app.slots.experimental_tab({ context: { kind: "nav-panel", panelId }, availability: "fixed", id, title, icon, component }). Existing bundles remain supported. ${migration}`,
            });
          }
          if (/\.\s*experimental_threadHeaderAction\b/u.test(source)) {
            warnings.push({
              text: `experimental_threadHeaderAction is retired from SDK typings. Register a thread action with placement "header" instead: app.slots.experimental_threadAction({ id, title, icon, group, placement: "header", item }). Existing plugins remain supported. See bb-plugin-authoring, frontend-registration.md#a-button-in-the-thread-header.`,
            });
          }
          for (const text of retiredSdkMemberWarnings(source)) {
            warnings.push({ text });
          }
          if (warnings.length === 0) return undefined;
          return {
            contents: source,
            loader: args.path.endsWith("tsx")
              ? "tsx"
              : args.path.endsWith("ts")
                ? "ts"
                : args.path.endsWith("jsx")
                  ? "jsx"
                  : "js",
            warnings,
          };
        },
      );
      const versions = new Map<string, Promise<string | null>>();
      build.onResolve({ filter: VERSIONED_SHIM_FILTER }, async (args) => {
        if (!hostProvidedZod || args.pluginData === VERSIONED_RESOLVE_MARK) {
          return undefined;
        }
        const hostVersion = RUNTIME_PACKAGE_VERSIONS[args.path];
        if (hostVersion === undefined) return undefined;
        const resolved = await build.resolve(args.path, {
          importer: args.importer,
          kind: args.kind,
          resolveDir: args.resolveDir,
          pluginData: VERSIONED_RESOLVE_MARK,
        });
        if (resolved.errors.length > 0 || resolved.path === "") {
          return undefined;
        }
        let version = versions.get(resolved.path);
        if (version === undefined) {
          version = installedPackageVersion(resolved.path, args.path);
          versions.set(resolved.path, version);
        }
        const pluginVersion = await version;
        if (
          pluginVersion === null ||
          !hostProvidesPackageVersion(hostVersion, pluginVersion)
        ) {
          return undefined;
        }
        return { path: args.path, namespace: SHIM_NAMESPACE };
      });
      build.onResolve({ filter: SHIM_FILTER }, async (args) => {
        const retired =
          (args.path === PLUGIN_SDK_APP_SPECIFIER ||
            args.path === LEGACY_PLUGIN_SDK_APP_SPECIFIER) &&
          args.namespace === "file" &&
          args.importer !== ""
            ? await retiredPluginSdkAppImports(args.importer, args.path)
            : [];
        return {
          path: args.path,
          namespace: SHIM_NAMESPACE,
          warnings: retired.map((name) => ({
            text: `${name} is retired from ${args.path}. Existing plugins remain supported. ${RETIRED_PLUGIN_SDK_APP_EXPORTS[name]}`,
          })),
        };
      });
      build.onResolve(
        {
          filter: /(^|\/)(icon|voice-input-textarea)(\.[jt]sx?)?$/,
        },
        (args) => {
          if (args.namespace !== "file" || !args.path.startsWith(".")) {
            return undefined;
          }
          const specifier = sharedUiRuntimeModuleFor(args.path, args.importer);
          return specifier === null
            ? undefined
            : { path: specifier, namespace: SHIM_NAMESPACE };
        },
      );
      build.onLoad(
        { filter: /.*/, namespace: SHIM_NAMESPACE },
        async (args) => ({
          contents: await shimModuleSource(
            args.path,
            runtimeSlotOf(args.path) ?? args.path,
            pluginSdkAppModuleUrl,
          ),
          loader: "js",
        }),
      );
    },
  };
}

interface PluginAppConfig {
  appEntry: string;
  packageName: string;
  pluginVersion: string;
}

type ScannerSource = {
  base: string;
  pattern: string;
  negated: boolean;
};

function readDependencyNames(pkg: Record<string, unknown>): string[] {
  const names = new Set<string>();
  for (const field of ["dependencies", "devDependencies"] as const) {
    const dependencies = pkg[field];
    if (!isRecord(dependencies)) continue;
    for (const name of Object.keys(dependencies)) {
      names.add(name);
    }
  }
  return [...names].sort();
}

async function readPackageJson(
  filePath: string,
): Promise<Record<string, unknown>> {
  const json = await readPluginPackageJsonFile(filePath);
  if (!isRecord(json)) {
    throw new Error(`package.json must contain an object at ${filePath}`);
  }
  return json;
}

function readTailwindContentPatterns(
  pkg: Record<string, unknown>,
  packageJsonPath: string,
): string[] {
  const bb = pkg.bb;
  if (!isRecord(bb) || bb.pluginTailwindContent === undefined) {
    return [];
  }
  const patterns = bb.pluginTailwindContent;
  if (
    !Array.isArray(patterns) ||
    !patterns.every((pattern) => typeof pattern === "string")
  ) {
    throw new Error(
      `bb.pluginTailwindContent must be an array of strings in ${packageJsonPath}`,
    );
  }
  return patterns;
}

async function packageJsonPathForDirectDependency(
  rootDir: string,
  packageName: string,
): Promise<string | null> {
  const packageJsonPath = join(
    rootDir,
    "node_modules",
    packageName,
    "package.json",
  );
  try {
    await stat(packageJsonPath);
    return packageJsonPath;
  } catch {
    return null;
  }
}

async function readDependencyTailwindSources(
  rootDir: string,
): Promise<ScannerSource[]> {
  const rootPackageJsonPath = join(rootDir, "package.json");
  const rootPackageJson = await readPackageJson(rootPackageJsonPath);
  const sources: ScannerSource[] = [];

  for (const packageName of readDependencyNames(rootPackageJson)) {
    const packageJsonPath = await packageJsonPathForDirectDependency(
      rootDir,
      packageName,
    );
    if (packageJsonPath === null) continue;

    const packageJson = await readPackageJson(packageJsonPath);
    const patterns = readTailwindContentPatterns(packageJson, packageJsonPath);
    if (patterns.length === 0) continue;
    const base = await realpath(dirname(packageJsonPath));
    for (const rawPattern of patterns) {
      const negated = rawPattern.startsWith("!");
      const pattern = negated ? rawPattern.slice(1) : rawPattern;
      sources.push({ base, pattern, negated });
    }
  }

  return sources;
}

async function readPluginAppConfig(rootDir: string): Promise<PluginAppConfig> {
  const packageJsonPath = join(rootDir, "package.json");
  const pkg = await readPackageJson(packageJsonPath);
  const manifest = await validatePluginBuildManifest(
    pkg,
    rootDir,
    packageJsonPath,
  );
  const app = manifest.bb.app;
  if (app === undefined) {
    throw new Error(
      `no frontend entry: ${packageJsonPath} has no "bb": { "app": "./app.tsx" } field (only plugins with an app entry can be built)`,
    );
  }
  const appEntry = await resolveManifestEntryFile(rootDir, app, "bb.app");
  return {
    appEntry,
    packageName: manifest.name,
    pluginVersion: manifest.version,
  };
}

function tailwindSourceExclusionPlugin(
  rootDir: string,
  directivesBySheet: Map<string, string[]>,
): Plugin {
  return {
    name: "bb-plugin-tailwind-source-exclusions",
    setup(build) {
      build.onLoad(
        { filter: /\.css$/, namespace: "file" },
        async ({ path }) => {
          const relativePath = relative(rootDir, path);
          const [first] = relativePath.split(sep);
          if (
            isAbsolute(relativePath) ||
            first === ".." ||
            first === "node_modules" ||
            first === "dist"
          ) {
            return undefined;
          }

          const extracted = extractTailwindSourceExclusions(
            await readFile(path, "utf8"),
          );
          if (extracted === null) return undefined;
          directivesBySheet.set(path, extracted.directives);
          return {
            contents: extracted.css,
            loader: path.endsWith(".module.css") ? "local-css" : "css",
            resolveDir: dirname(path),
          };
        },
      );
    },
  };
}

async function buildTailwindCss(
  rootDir: string,
  pluginId: string,
  toolchain: PluginBuildToolchain,
  dependencySources: ScannerSource[],
  bundledInputs: ReadonlySet<string>,
  directivesBySheet: ReadonlyMap<string, string[]>,
): Promise<string> {
  const [{ compile }, { Scanner }] = await Promise.all([
    import(toolchain.tailwindNode) as Promise<
      typeof import("@tailwindcss/node")
    >,
    import(toolchain.tailwindOxide) as Promise<
      typeof import("@tailwindcss/oxide")
    >,
  ]);
  const input = [
    `@layer theme, utilities;`,
    `@import "tailwindcss/theme.css" layer(theme);`,
    TW_ANIMATE_CSS,
    PLUGIN_THEME_CSS,
    `@layer utilities {`,
    `  @tailwind utilities;`,
    `}`,
    ``,
  ].join("\n");
  const compiler = await compile(input, {
    base: rootDir,
    onDependency: () => {},
    customCssResolver: async (id) => {
      if (id !== "tailwindcss" && !id.startsWith("tailwindcss/")) {
        return undefined;
      }
      const subpath =
        id === "tailwindcss" ? "index.css" : id.slice("tailwindcss/".length);
      const candidate = join(toolchain.tailwindCssDir, subpath);
      return existsSync(candidate) ? candidate : undefined;
    },
  });
  const authoredSources = await Promise.all(
    [...directivesBySheet].map(async ([sheet, directives]) => {
      const { sources } = await compile(directives.join("\n"), {
        base: dirname(sheet),
        from: sheet,
        onDependency: () => {},
      });
      return sources.filter(({ negated }) => negated);
    }),
  );
  const ownScanner = new Scanner({
    sources: [
      { base: rootDir, pattern: "**/*", negated: false },
      { base: join(rootDir, "dist"), pattern: "**/*", negated: true },
      { base: join(rootDir, "node_modules"), pattern: "**/*", negated: true },
      ...authoredSources.flat(),
    ],
  });
  const candidates = new Set(ownScanner.scan());

  if (dependencySources.length > 0) {
    const dependencyFileIdentities = await Promise.all(
      new Scanner({ sources: dependencySources }).files.map((file) =>
        realpath(file),
      ),
    );
    const bundledDependencyFiles = [
      ...new Set(
        dependencyFileIdentities.filter((file) => bundledInputs.has(file)),
      ),
    ];
    const contents = await Promise.all(
      bundledDependencyFiles.map(async (file) => ({
        content: await readFile(file, "utf8"),
        extension: extname(file).slice(1),
      })),
    );
    for (const candidate of new Scanner({ sources: [] }).scanFiles(contents)) {
      candidates.add(candidate);
    }
  }
  return scopePluginUtilities(
    compiler.build([...candidates]),
    pluginScopeRoots(pluginId),
  );
}

async function bundledInputPaths(
  metafile: Metafile,
  absWorkingDir: string,
): Promise<Set<string>> {
  const paths = new Set<string>();
  await Promise.all(
    Object.keys(metafile.inputs).map(async (input) => {
      if (
        input.startsWith(`${SHIM_NAMESPACE}:`) ||
        input.startsWith(`${ZOD_LOCALE_STUB_NAMESPACE}:`) ||
        input.startsWith("(")
      ) {
        return;
      }
      paths.add(await realpath(resolve(absWorkingDir, input)));
    }),
  );
  return paths;
}

function outputRuntimeSlots(inputs: Record<string, unknown>): string[] {
  const prefix = `${SHIM_NAMESPACE}:`;
  const slots: string[] = [];
  for (const input of Object.keys(inputs)) {
    if (!input.startsWith(prefix)) continue;
    const slot = runtimeSlotOf(input.slice(prefix.length));
    if (slot !== undefined) slots.push(slot);
  }
  return slots;
}

interface DynamicChunkImport {
  file: string;
  specifier: string;
  slots: string[];
}

interface PluginAppOutputGraph {
  chunks: string[];
  entryChunks: string[];
  runtimeSlots: string[];
  chunkRuntimeSlots: string[];
  chunkCss: string[];
  dynamicChunkImports: DynamicChunkImport[];
}

function pluginAppOutputGraph(
  metafile: Metafile,
  absWorkingDir: string,
  stageDir: string,
): PluginAppOutputGraph {
  const stagePath = (output: string) =>
    relative(stageDir, resolve(absWorkingDir, output)).split(sep).join("/");
  const outputs = new Map(
    Object.entries(metafile.outputs).map(([output, info]) => [
      stagePath(output),
      info,
    ]),
  );
  const staticClosure = (start: string): Set<string> => {
    const closure = new Set<string>();
    const pending = [start];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (closure.has(next)) continue;
      closure.add(next);
      for (const imported of outputs.get(next)?.imports ?? []) {
        if (imported.kind !== "import-statement" || imported.external) continue;
        pending.push(stagePath(imported.path));
      }
    }
    return closure;
  };
  const entryClosure = staticClosure(PLUGIN_APP_ENTRY_FILE);
  const chunks = [...outputs.keys()]
    .filter(
      (file) =>
        file.startsWith(`${PLUGIN_APP_CHUNK_DIRECTORY}/`) &&
        file.endsWith(".js"),
    )
    .sort();
  const runtimeSlots = new Set<string>();
  const chunkSlots = new Set<string>();
  for (const [file, info] of outputs) {
    if (!file.endsWith(".js")) continue;
    const target = entryClosure.has(file) ? runtimeSlots : chunkSlots;
    for (const slot of outputRuntimeSlots(info.inputs)) target.add(slot);
  }
  const dynamicChunkImports: DynamicChunkImport[] = [];
  for (const [file, info] of outputs) {
    if (!file.endsWith(".js")) continue;
    for (const imported of info.imports) {
      if (imported.kind !== "dynamic-import" || imported.external) continue;
      const target = stagePath(imported.path);
      const slots = new Set<string>();
      for (const loaded of staticClosure(target)) {
        for (const slot of outputRuntimeSlots(
          outputs.get(loaded)?.inputs ?? {},
        )) {
          if (
            HOST_LOADED_RUNTIME_SLOTS.includes(slot) &&
            !runtimeSlots.has(slot)
          )
            slots.add(slot);
        }
      }
      if (slots.size === 0) continue;
      const fromImporter = relative(dirname(file), target).split(sep).join("/");
      dynamicChunkImports.push({
        file,
        specifier: fromImporter.startsWith(".")
          ? fromImporter
          : `./${fromImporter}`,
        slots: [...slots].sort(),
      });
    }
  }
  return {
    chunks,
    entryChunks: chunks.filter((file) => entryClosure.has(file)),
    runtimeSlots: [...runtimeSlots].sort(),
    chunkRuntimeSlots: [...chunkSlots]
      .filter((slot) => !runtimeSlots.has(slot))
      .sort(),
    chunkCss: [...outputs.keys()]
      .filter(
        (file) =>
          file.startsWith(`${PLUGIN_APP_CHUNK_DIRECTORY}/`) &&
          file.endsWith(".css"),
      )
      .sort(),
    dynamicChunkImports,
  };
}

async function startChunkSlotsWithImports(
  stageDir: string,
  imports: readonly DynamicChunkImport[],
): Promise<void> {
  const byFile = new Map<string, DynamicChunkImport[]>();
  for (const entry of imports) {
    byFile.set(entry.file, [...(byFile.get(entry.file) ?? []), entry]);
  }
  for (const [file, entries] of byFile) {
    const path = join(stageDir, file);
    let source = await readFile(path, "utf8");
    for (const { specifier, slots } of entries) {
      const call = `import(${JSON.stringify(specifier)})`;
      if (!source.includes(call)) {
        throw new Error(
          `${file} has no ${call} to start the host runtime slots ${slots.join(", ")} with`,
        );
      }
      const starts = slots.map(
        (slot) =>
          `globalThis.__bbPluginRuntime?.loadRuntimeSlot?.(${JSON.stringify(slot)}).catch(() => {})`,
      );
      source = source.replaceAll(call, `(${starts.join(", ")}, ${call})`);
    }
    await writeFile(path, source);
  }
}

async function removeChunksExcept(
  chunkDir: string,
  keep: ReadonlySet<string>,
): Promise<void> {
  let present: string[];
  try {
    present = await readdir(chunkDir);
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return;
    throw error;
  }
  await Promise.all(
    present
      .filter((file) => !keep.has(file))
      .map((file) =>
        rm(join(chunkDir, file), { recursive: true, force: true }),
      ),
  );
  if (keep.size > 0) return;
  await rmdir(chunkDir).catch((error: unknown) => {
    if (
      isRecord(error) &&
      (error.code === "ENOENT" || error.code === "ENOTEMPTY")
    )
      return;
    throw error;
  });
}

interface PluginAppBuildResult {
  jsPath: string;
  cssPath: string;
  metaPath: string;
  chunkPaths: string[];
  migrationWarnings: string[];
}

interface PluginAppBuildOptions {
  minify: boolean;
  hostProvidedZod: boolean;
}

export async function buildPluginApp(
  rootDir: string,
  bbVersion: string,
  toolchain: PluginBuildToolchain,
  options: PluginAppBuildOptions = { minify: true, hostProvidedZod: false },
): Promise<PluginAppBuildResult> {
  const { appEntry, packageName, pluginVersion } =
    await readPluginAppConfig(rootDir);
  const pluginId = derivePluginId(packageName);
  const dependencySources = await readDependencyTailwindSources(rootDir);
  const distDir = join(rootDir, "dist");
  await mkdir(distDir, { recursive: true });
  const jsPath = join(distDir, "app.js");
  const cssPath = join(distDir, "app.css");
  const metaPath = join(distDir, "app.meta.json");

  const chunkDir = join(distDir, PLUGIN_APP_CHUNK_DIRECTORY);

  let migrationWarnings: string[] = [];
  let chunkPaths: string[] = [];
  const stageDir = await mkdtemp(join(distDir, ".stage-"));
  try {
    const stagedJsPath = join(stageDir, PLUGIN_APP_ENTRY_FILE);
    const stagedCssPath = join(stageDir, "app.css");
    const stagedMetaPath = join(stageDir, "app.meta.json");
    const stagedChunkDir = join(stageDir, PLUGIN_APP_CHUNK_DIRECTORY);

    const esbuild = (await import(
      toolchain.esbuild
    )) as typeof import("esbuild");
    const directivesBySheet = new Map<string, string[]>();
    const pluginRoot = await realpath(rootDir);
    const bundle = await esbuild.build({
      entryPoints: { app: appEntry },
      outdir: stageDir,
      chunkNames: `${PLUGIN_APP_CHUNK_DIRECTORY}/chunk-[hash]`,
      splitting: true,
      absWorkingDir: rootDir,
      bundle: true,
      metafile: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      minify: options.minify,
      legalComments: "none",
      jsx: "automatic",
      jsxDev: false,
      define: {
        "process.env.NODE_ENV": '"production"',
        __BB_PLUGIN_ID__: JSON.stringify(pluginId),
      },
      logLevel: "error",
      plugins: [
        tailwindSourceExclusionPlugin(pluginRoot, directivesBySheet),
        zodLocaleStubPlugin(),
        runtimeShimPlugin(undefined, {
          hostProvidedZod: options.hostProvidedZod,
        }),
      ],
    });
    const graph = pluginAppOutputGraph(bundle.metafile, rootDir, stageDir);
    await startChunkSlotsWithImports(stageDir, graph.dynamicChunkImports);

    migrationWarnings = bundle.warnings
      .filter((warning) => warning.pluginName === "bb-plugin-runtime-shims")
      .map((warning) =>
        warning.location === null
          ? warning.text
          : `${warning.location.file}:${warning.location.line}: ${warning.text}`,
      );
    const builtJs = (
      await Promise.all(
        [PLUGIN_APP_ENTRY_FILE, ...graph.chunks].map((file) =>
          readFile(join(stageDir, file), "utf8"),
        ),
      )
    ).join("\n");
    const unnamedRoots = findUnnamedPluginRoots(builtJs);
    const [first] = unnamedRoots;
    if (first !== undefined) {
      migrationWarnings.push(
        `app.js sets data-bb-plugin-root without data-bb-plugin ${unnamedRoots.length} time(s), so bb serves this plugin's utilities with the slower legacy scope. Refresh lib/portal-scope with "npx shadcn add @bb/portal-scope", or set data-bb-plugin="${pluginId}" next to data-bb-plugin-root. First match: ${builtJs.slice(Math.max(0, first - 40), first + 60)}`,
      );
    }

    const authoredCssParts: string[] = [];
    for (const file of ["app.css", ...graph.chunkCss]) {
      try {
        authoredCssParts.push(await readFile(join(stageDir, file), "utf8"));
      } catch (error) {
        if (!isRecord(error) || error.code !== "ENOENT") throw error;
      }
    }
    await Promise.all(
      graph.chunkCss.map((file) => rm(join(stageDir, file), { force: true })),
    );
    const authoredCss = authoredCssParts.join("\n");
    const bundledInputs: ReadonlySet<string> =
      dependencySources.length > 0
        ? await bundledInputPaths(bundle.metafile, rootDir)
        : new Set();
    const tailwindCss = (
      await buildTailwindCss(
        rootDir,
        pluginId,
        toolchain,
        dependencySources,
        bundledInputs,
        directivesBySheet,
      )
    ).trimEnd();
    const { optimize } = (await import(
      toolchain.tailwindNode
    )) as typeof import("@tailwindcss/node");
    const css = optimize(`${tailwindCss}\n${authoredCss}`, {
      minify: options.minify,
    }).code;
    await writeFile(stagedCssPath, css);
    await writeFile(
      stagedMetaPath,
      JSON.stringify(
        {
          ...createPluginArtifactMeta({
            packageName,
            pluginVersion,
            bbVersion,
          }),
          runtimeSlots: graph.runtimeSlots,
          ...(graph.chunks.length > 0
            ? {
                artifactFormatVersion: 2,
                chunks: graph.chunks,
                entryChunks: graph.entryChunks,
                chunkRuntimeSlots: graph.chunkRuntimeSlots,
              }
            : {}),
        },
        null,
        2,
      ) + "\n",
    );

    const chunkFiles = await readdir(stagedChunkDir).catch((error: unknown) => {
      if (isRecord(error) && error.code === "ENOENT") return [];
      throw error;
    });
    if (chunkFiles.length > 0) await mkdir(chunkDir, { recursive: true });
    for (const file of chunkFiles) {
      await renameIntoPlace(join(stagedChunkDir, file), join(chunkDir, file));
    }
    await renameIntoPlace(stagedJsPath, jsPath);
    await renameIntoPlace(stagedCssPath, cssPath);
    await renameIntoPlace(stagedMetaPath, metaPath);
    await removeChunksExcept(chunkDir, new Set(chunkFiles));
    chunkPaths = graph.chunks.map((file) => join(distDir, file));
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
  return { jsPath, cssPath, metaPath, chunkPaths, migrationWarnings };
}
