import { homedir } from "node:os";
import { access, readFile, realpath } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { Command, Option } from "commander";
import { z } from "zod";
import {
  derivePluginId,
  jsonValueSchema,
  type JsonValue,
  PLUGIN_API_VERSION,
  PLUGIN_SDK_VERSION,
} from "@bb/domain";
import { pluginCliCall, RESERVED_BB_CLI_COMMANDS } from "@bb/domain/plugin-cli";
import {
  pluginInstallBadge,
  type PluginInstallBadge,
} from "@bb/domain/plugin-install-badge";
import {
  needsProviderChoice,
  type InstalledPlugin as PluginEntry,
  type PluginApplyUpdateResult,
  type PluginCatalogInstallPlan,
  type PluginCatalogResolvedSource,
  type PluginCatalogSearchResult,
  type PluginUpdateCheckEntry as PluginUpdateResult,
} from "@bb/server-contract";
import { BbHttpError, pluginMutationResponseSchema } from "@bb/sdk";
import { parseDataDirEnvValue, resolveProdDataDir } from "@bb/config/runtime";
import {
  migratePluginToPackageLayout,
  resolvePluginSdkLayout,
  scaffoldPlugin,
  setPluginSdkPin,
  type PluginPackageLayoutMigration,
} from "@bb/templates/plugin-scaffold";
import {
  diagnosePlugin,
  inspectNextContract,
  minimumNextSdk,
  readAuthorManifest,
} from "../plugin-doctor.js";
import { action, CliExitError } from "../action.js";
import {
  outputJson,
  printJsonResult,
  reportCommandResult,
  type CommandFailure,
  type JsonOutputOptions,
} from "../command-result.js";
import { cliFetch, createCliBbSdk } from "../client.js";
import { resolveContextThreadId } from "../context-env.js";
import {
  buildPluginApp,
  buildPluginHost,
  buildPluginServer,
  createPluginDevLoop,
  findPluginSdkInstallImports,
  type PluginSdkInstallImport,
  PLUGIN_TOOLCHAIN_PINS,
  resolvePluginBuildToolchain,
  type PluginBuildToolchain,
  watchPluginFolder,
} from "@bb/plugin-build";
import { runPluginCliCommand } from "../plugin-cli-proxy.js";
import { resolveBbCliVersion } from "../version.js";

import { renderBorderlessTable } from "../table.js";
import { sliceUtf16Head } from "@bb/text-utils";

interface NewPluginTarget {
  packageName: string;
  directoryName: string;
}

export function resolveNewPluginTarget(name: string): NewPluginTarget | null {
  const packageName = name.startsWith("@")
    ? name
    : name.startsWith("bb-plugin-")
      ? name
      : `bb-plugin-${name}`;
  if (
    !/^(?:@[a-z0-9][a-z0-9-]*\/)?bb-plugin-[a-z0-9][a-z0-9-]*$/.test(
      packageName,
    )
  ) {
    return null;
  }
  const pluginId = derivePluginId(packageName);
  if (RESERVED_BB_CLI_COMMANDS.includes(pluginId)) return null;
  return {
    packageName,
    directoryName: `bb-plugin-${pluginId}`,
  };
}

function pluginInstallBadgeLabel(badge: PluginInstallBadge | null): string {
  if (badge === null) return "";
  if (badge.kind === "builtin") return "Built in";
  if (badge.kind === "new") return "New";
  return badge.installs.toLocaleString("en-US");
}

function formatCacheBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 || value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function toolchainBaseDir(): string {
  const configured = process.env.BB_DATA_DIR;
  const dataDir =
    configured === undefined || configured.trim().length === 0
      ? resolveProdDataDir({ homeDir: homedir() })
      : parseDataDirEnvValue({ homeDir: homedir(), rawDataDir: configured });
  return join(dataDir, "plugins");
}

async function cliBuildToolchain(): Promise<PluginBuildToolchain> {
  return resolvePluginBuildToolchain(toolchainBaseDir(), {
    onFetchStart: () => {
      const pins = Object.entries(PLUGIN_TOOLCHAIN_PINS)
        .map(([name, version]) => `${name}@${version}`)
        .join(", ");
      console.log("Downloading the plugin build toolchain (one time)…");
      console.log(`  ${pins}`);
    },
    onFetchDone: (elapsedMs) => {
      console.log(`Toolchain ready (${(elapsedMs / 1000).toFixed(1)}s)`);
    },
  });
}

async function searchCatalog(
  baseUrl: string,
  query: string,
): Promise<PluginCatalogSearchResult[]> {
  return (await createCliBbSdk(baseUrl).plugins.catalog.search({ query }))
    .results;
}

const pluginSettingDescriptorSchema = z.object({
  type: z.enum(["string", "number", "boolean", "select", "project"]),
  label: z.string(),
  description: z.string().optional(),
  secret: z.literal(true).optional(),
  default: z.union([z.string(), z.number().finite(), z.boolean()]).optional(),
  options: z.array(z.string()).optional(),
});
const negativeNumberValuePattern =
  /^-(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const pluginSettingsResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  schema: z.record(z.string(), pluginSettingDescriptorSchema).optional(),
  values: z.record(z.string(), z.unknown()).optional(),
});
const pluginTokenResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  token: z.string().optional(),
});
const pluginLogsResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  lines: z.array(z.string()).optional(),
});
const pluginPackageSummarySchema = z.object({
  name: z.string().optional(),
  version: z.string().optional(),
});
const pluginManifestSchema = z.object({
  bb: z
    .object({
      server: z.unknown().optional(),
      app: z.unknown().optional(),
      host: z.unknown().optional(),
    })
    .optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});
type PluginManifest = z.infer<typeof pluginManifestSchema>;
const secretSettingValueSchema = z.object({ set: z.boolean().optional() });

async function readPluginManifest(
  rootDir: string,
): Promise<PluginManifest | null> {
  try {
    const raw: unknown = JSON.parse(
      await readFile(join(rootDir, "package.json"), "utf8"),
    );
    return pluginManifestSchema.parse(raw);
  } catch {
    return null;
  }
}

const LEGACY_PLUGIN_SDK_LAYOUT_MESSAGE =
  "This plugin uses the legacy vendored SDK layout. Its SDK types will not be updated.\n" +
  "Please run `bb plugin migrate` to update to the latest SDK types.";

async function checkPluginSdkLayout(rootDir: string): Promise<void> {
  const layout = await resolvePluginSdkLayout(rootDir);
  if (layout.kind === "package") {
    warnIfSdkPinIsStale(layout.pin);
    return;
  }
  console.warn(LEGACY_PLUGIN_SDK_LAYOUT_MESSAGE);
}

function declaredPlugin(manifest: PluginManifest): string | undefined {
  return (
    manifest.dependencies?.["@get-bb/plugin"] ??
    manifest.devDependencies?.["@get-bb/plugin"]
  );
}

function describePackages(
  manifest: PluginManifest,
  sdkPin: string | null,
): string {
  const plugin = declaredPlugin(manifest);
  return [
    ...(plugin === undefined
      ? []
      : [
          `This plugin uses @get-bb/plugin ${plugin}; bb supports ${PLUGIN_API_VERSION}.`,
        ]),
    ...(plugin !== undefined && sdkPin === null
      ? []
      : [
          `This plugin uses the npm package @get-bb/plugin-sdk; pin is ${sdkPin ?? "not declared"}, host is ${PLUGIN_SDK_VERSION}.`,
        ]),
  ].join(" ");
}

function describeDeclarations(manifest: PluginManifest): string {
  return declaredPlugin(manifest) === undefined
    ? "The declarations are in node_modules/@get-bb/plugin-sdk/bundled-types/ — read them for exact signatures."
    : "The declarations are in node_modules/@get-bb/plugin/dist/ — read them for exact signatures.";
}

const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)*$/;

function warnIfSdkPinIsStale(pin: string | null): void {
  if (pin === null || !EXACT_VERSION_PATTERN.test(pin)) return;
  if (pin === PLUGIN_SDK_VERSION) return;
  console.warn(
    `This plugin pins @get-bb/plugin-sdk ${pin}; this bb's SDK is ${PLUGIN_SDK_VERSION} — \`bb plugin types\` updates the pin.`,
  );
}

interface MigrateOptions extends JsonOutputOptions {
  yes?: boolean;
  api?: boolean;
}

async function migratePluginApi(
  rootDir: string,
  opts: MigrateOptions,
): Promise<void> {
  const layout = await resolvePluginSdkLayout(rootDir);
  if (layout.kind === "vendored")
    throw new CliExitError(LEGACY_PLUGIN_SDK_LAYOUT_MESSAGE, 1);
  const { planApiMigration } = await import("../plugin-api-migration.js");
  const plan = await planApiMigration(rootDir);
  const imports = await findPluginSdkInstallImports(rootDir);
  const manifestArgs = {
    rootDir,
    sdkVersion: PLUGIN_SDK_VERSION,
    sdkInDependencies: imports.length > 0,
    addPluginPackage: true,
  };
  const manifest = await setPluginSdkPin({ ...manifestArgs, dryRun: true });
  const changes = manifest !== null || plan.files.length > 0;
  const { files, steps } = plan;
  const text = [
    ...(manifest?.pluginPin
      ? [`package.json: add @get-bb/plugin ${manifest.pluginPin.to}`]
      : []),
    ...files.map(
      ({ file, imports }) =>
        `${file}: move ${imports.length} ${imports.length === 1 ? "import" : "imports"}`,
    ),
    ...(steps.length === 0
      ? ["Nothing is left to change by hand."]
      : [
          `Change these by hand (${steps.length}):`,
          ...steps.map(
            ({ file, line, from, to, note }) =>
              `  ${file}:${line}  ${from} → ${to}${note === undefined ? "" : `  (${note})`}`,
          ),
        ]),
  ];
  if (!opts.json) reportCommandResult(opts, plan, { text, failure: null });
  const apply =
    changes &&
    (opts.json
      ? (opts.yes ?? false)
      : (await confirmPluginAction(
          "Make the import and package.json changes?",
          "Nothing was changed. Run it again with --yes to make the import and package.json changes.",
          opts.yes ?? false,
        ),
        true));
  if (apply) {
    await plan.apply();
    await setPluginSdkPin(manifestArgs);
  }
  if (opts.json) {
    reportCommandResult(
      opts,
      { applied: apply, files, steps },
      { text: [], failure: null },
    );
    return;
  }
  if (!apply) return;
  await warnIfUnpublished("@get-bb/plugin", PLUGIN_API_VERSION);
  console.log(
    "Run `npm install` in the plugin directory, then `bb guide plugins` for the new API.",
  );
}

function printMigrationPlan(plan: PluginPackageLayoutMigration): void {
  if (plan.pin !== null) {
    console.log(
      `  package.json   ${plan.sdkField} "@get-bb/plugin-sdk": ${plan.pin.from ?? "(none)"} → ${plan.pin.to}`,
    );
  }
  if (plan.sdkRelocation === "moved") {
    console.log(
      `  package.json   move "@get-bb/plugin-sdk" from ${otherSdkField(plan.sdkField)} to ${plan.sdkField}`,
    );
  } else if (plan.sdkRelocation === "deduplicated") {
    console.log(
      `  package.json   remove the duplicate "@get-bb/plugin-sdk" from ${otherSdkField(plan.sdkField)} (kept in ${plan.sdkField})`,
    );
  }
  if (plan.enginesFloor !== null) {
    console.log(
      `  package.json   engines.bbPluginSdk: ${plan.enginesFloor.from ?? "(none)"} → ${plan.enginesFloor.to}`,
    );
  }
  for (const key of plan.removedPathMaps) {
    console.log(`  tsconfig.json  remove compilerOptions.paths "${key}"`);
  }
  for (const entry of plan.removedIncludes) {
    console.log(`  tsconfig.json  remove include entry "${entry}"`);
  }
  for (const file of plan.deletedFiles) {
    console.log(`  delete         ${file}`);
  }
  if (plan.removedTypesDir) {
    console.log("  delete         types/ (empty after the deletions above)");
  }
  for (const file of plan.rewrittenImports) {
    console.log(
      `  rewrite        ${file.path} (${file.imports} import${file.imports === 1 ? "" : "s"} of "@bb/plugin-sdk" → "@get-bb/plugin-sdk")`,
    );
  }
}

function otherSdkField(
  field: "dependencies" | "devDependencies",
): "dependencies" | "devDependencies" {
  return field === "dependencies" ? "devDependencies" : "dependencies";
}

function describePendingSdkPin(
  pending: NonNullable<Awaited<ReturnType<typeof setPluginSdkPin>>>,
  installImport: PluginSdkInstallImport | undefined,
): string | null {
  const field = pending.sdkField;
  const other = otherSdkField(field);
  const reason =
    installImport === undefined
      ? "bb provides its runtime"
      : `${installImport.file} imports "${installImport.specifier}", which the build bundles from the plugin's own SDK install, and Git installs omit devDependencies`;
  const fix = "(`bb plugin types` does it for you)";
  switch (pending.sdkRelocation) {
    case "moved":
      return pending.pin === null
        ? `Move "@get-bb/plugin-sdk" from ${other} to ${field} — ${reason} ${fix}.`
        : `Move "@get-bb/plugin-sdk" from ${other} to ${field} at ${pending.pin.to} and re-run npm install — ${reason} ${fix}.`;
    case "deduplicated":
      return pending.pin === null
        ? `Remove the duplicate "@get-bb/plugin-sdk" from ${other}; keep it in ${field} — ${reason} ${fix}.`
        : `Remove the duplicate "@get-bb/plugin-sdk" from ${other}, set it to ${pending.pin.to} in ${field}, and re-run npm install — ${reason} ${fix}.`;
    case "none":
      if (pending.pin === null) return null;
      return installImport !== undefined && pending.pin.from === null
        ? `Add "@get-bb/plugin-sdk" ${pending.pin.to} to ${field} and run npm install — ${reason} ${fix}.`
        : `Set "@get-bb/plugin-sdk" to ${pending.pin.to} in ${field} and re-run npm install ${fix}.`;
  }
}

function samePlan(
  approved: PluginPackageLayoutMigration,
  current: PluginPackageLayoutMigration,
): boolean {
  return JSON.stringify(approved) === JSON.stringify(current);
}

async function requirePluginManifest(rootDir: string): Promise<PluginManifest> {
  const manifest = await readPluginManifest(rootDir);
  if (!manifest) {
    throw new CliExitError(
      `No readable package.json in ${rootDir} — run from a plugin directory or pass its path.`,
      1,
    );
  }
  if (typeof manifest.bb?.server !== "string") {
    throw new CliExitError(
      `${rootDir} is not a bb plugin — package.json has no "bb.server" entry.`,
      1,
    );
  }
  return manifest;
}

const scaffoldPackageSchema = z.object({
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

async function unresolvedScaffoldPackages(
  targetDir: string,
): Promise<string | null> {
  let declared: string[];
  try {
    const manifest = scaffoldPackageSchema.parse(
      JSON.parse(await readFile(join(targetDir, "package.json"), "utf8")),
    );
    declared = [
      ...Object.keys(manifest.dependencies),
      ...Object.keys(manifest.devDependencies),
    ];
  } catch {
    return "the generated package.json could not be read back";
  }
  const missing: string[] = [];
  for (const name of declared) {
    if (!(await isPackageInstalled(targetDir, name))) {
      missing.push(name);
    }
  }
  return missing.length === 0
    ? null
    : `${missing.sort().join(", ")} missing from node_modules`;
}

async function isPackageInstalled(
  targetDir: string,
  name: string,
): Promise<boolean> {
  const segments = name.split("/");
  let dir = targetDir;
  for (;;) {
    try {
      await access(join(dir, "node_modules", ...segments));
      return true;
    } catch {
      const parent = dirname(dir);
      if (parent === dir) return false;
      dir = parent;
    }
  }
}

const PLUGIN_CREATION_TELEMETRY_TIMEOUT_MS = 2_000;

async function recordPluginCreationStarted(
  getUrl: () => string,
): Promise<void> {
  if (resolveContextThreadId() !== undefined) return;
  try {
    await createCliBbSdk(
      getUrl(),
      PLUGIN_CREATION_TELEMETRY_TIMEOUT_MS,
    ).system.experimental_recordTelemetryEvent({
      name: "plugin_creation_started",
      properties: {},
    });
  } catch {
    return;
  }
}

async function warnIfUnpublished(name: string, version: string): Promise<void> {
  const status = await probePublished(name, version);
  if (status === "published") return;
  if (status === "unknown") {
    console.warn(
      `Warning: could not reach the npm registry to verify that ${name} ${version} — the version this bb supports — is published.`,
    );
    console.warn(
      "  If `npm install` fails to resolve it, the version may not be on your registry yet.",
    );
    return;
  }
  const directory = name.slice(name.indexOf("/") + 1);
  console.warn(
    `Warning: ${name} ${version} — the version this bb supports — was not found on npm.`,
  );
  console.warn(
    "  `npm install` in the plugin will fail until that version publishes.",
  );
  console.warn(
    "  To work around it, pack it from a bb checkout and install the tarball:",
  );
  console.warn(`    (cd <bb-repo>/packages/${directory} && pnpm pack)`);
  console.warn(
    `    npm install <bb-repo>/packages/${directory}/get-bb-${directory}-${version}.tgz`,
  );
}

async function execNpm(
  args: readonly string[],
  options: { cwd?: string; timeout?: number; killSignal?: NodeJS.Signals },
): Promise<{ stdout: string; stderr: string }> {
  const { execHostFile } = await import("@bb/process-utils");
  return execHostFile("npm", args, options);
}

async function probePublished(
  name: string,
  version: string,
): Promise<"published" | "missing" | "unknown"> {
  try {
    const { stdout } = await execNpm(
      ["view", `${name}@${version}`, "version", "--json"],
      { timeout: 5_000, killSignal: "SIGKILL" },
    );
    return stdout.trim().length === 0 ? "missing" : "published";
  } catch (error) {
    const detail = [
      (error as { stderr?: unknown }).stderr,
      (error as { stdout?: unknown }).stdout,
      error instanceof Error ? error.message : "",
    ]
      .map((part) => (typeof part === "string" ? part : ""))
      .join("\n");
    return detail.includes("E404") || detail.includes("404 Not Found")
      ? "missing"
      : "unknown";
  }
}

const NPM_FAILURE_DETAIL_LINES = 8;

function npmOutputTail(output: unknown): string {
  if (typeof output !== "string") return "";
  return output.trim().split("\n").slice(-NPM_FAILURE_DETAIL_LINES).join("\n");
}

function npmFailureDetail(cause: unknown): string {
  if (typeof cause !== "object" || cause === null) return "";
  const stderr = "stderr" in cause ? npmOutputTail(cause.stderr) : "";
  const stdout = "stdout" in cause ? npmOutputTail(cause.stdout) : "";
  const text = stderr || stdout;
  if (text === "") return "";
  return `\n${text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n")}`;
}

async function installScaffoldDependencies(
  targetDir: string,
): Promise<boolean> {
  try {
    await execNpm(["install", "--include=dev", "--no-fund", "--no-audit"], {
      cwd: targetDir,
    });
  } catch (cause) {
    console.warn(
      `Could not run npm install — run it in the plugin directory before \`bb plugin build\`.${npmFailureDetail(cause)}`,
    );
    return false;
  }
  const problem = await unresolvedScaffoldPackages(targetDir);
  if (problem !== null) {
    console.warn(
      `npm install reported success but ${problem} — run \`npm install --include=dev\` in the plugin directory before \`bb plugin build\`.`,
    );
    return false;
  }
  console.log("Installed dependencies (npm install).");
  return true;
}

type PluginSettingDescriptor = z.infer<typeof pluginSettingDescriptorSchema>;
type PluginSettingsResult = z.infer<typeof pluginSettingsResultSchema>;

async function callPlugins(
  baseUrl: string,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  body?: unknown,
): Promise<unknown> {
  const response = await cliFetch(`${baseUrl}/api/v1/plugins${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(
      `Unexpected response from /api/v1/plugins${path} (${response.status}): ${sliceUtf16Head(text, 200)}`,
    );
  }
  if (!response.ok && ![400, 404, 422].includes(response.status)) {
    throw new Error(`/api/v1/plugins${path} failed: HTTP ${response.status}`);
  }
  return parsed;
}

const UPDATE_STATUS_LABELS: Record<PluginUpdateResult["outcome"], string> = {
  current: "current",
  "update-available": "update available",
  pinned: "pinned",
  incompatible: "incompatible",
  unavailable: "unavailable",
};

function rangeUpgradeCommand(id: string, range: string): string {
  return `bb plugin update ${id} --range '${range}'`;
}

function rangeUpgradeNote(result: PluginUpdateResult): string | null {
  const upgrade = result.rangeUpgrade;
  if (upgrade === undefined) return null;
  const outside = `${result.id}: ${upgrade.candidate.label} is outside your saved range ${upgrade.currentRange}`;
  if (upgrade.reasons.length > 0) {
    return `${outside}, but it does not run on this bb: ${upgrade.reasons.join("; ")}.`;
  }
  const listed =
    upgrade.basis === "catalog"
      ? `; its marketplace now lists ${upgrade.range}`
      : "";
  const breaking = upgrade.breaking ? " It may include breaking changes." : "";
  return `${outside}${listed}.${breaking} Review it with \`${rangeUpgradeCommand(result.id, upgrade.range)}\`.`;
}

function blockedSummary(result: PluginUpdateResult): string {
  if (!result.blocked) return "—";
  return `${result.blocked.label}: ${result.blocked.reasons.join("; ")}`;
}

function updateDetail(result: PluginUpdateResult): string {
  return result.detail ?? result.blocked?.reasons.join("; ") ?? "";
}

async function confirmPluginAction(
  prompt: string,
  refusal: string,
  yes: boolean,
): Promise<void> {
  if (yes) return;
  if (!process.stdin.isTTY) {
    throw new CliExitError(refusal, 1);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${prompt} [y/N] `)).trim().toLowerCase();
  rl.close();
  if (answer !== "y" && answer !== "yes") {
    throw new CliExitError("Aborted.", 1, { code: "aborted", hint: null });
  }
}

async function changePluginRange(args: {
  sdk: ReturnType<typeof createCliBbSdk>;
  id: string;
  range: string;
  yes: boolean;
  wait: boolean;
}): Promise<void> {
  const [result] = await args.sdk.plugins.checkUpdates({ pluginId: args.id });
  const offered =
    result?.rangeUpgrade?.range === args.range
      ? result.rangeUpgrade
      : undefined;
  if (offered !== undefined && offered.reasons.length > 0) {
    exitWithError({
      error: `${args.id}: ${offered.candidate.label} does not run on this bb: ${offered.reasons.join("; ")}`,
    });
  }
  const installed = result?.installed.display ?? args.id;
  console.log(
    offered === undefined
      ? `${args.id}: change the saved range to ${args.range} and install the newest compatible release it admits (installed: ${installed}). Plugins are full-trust code.`
      : `${args.id}: ${installed} → ${offered.candidate.display}, changing the saved range ${offered.currentRange} → ${offered.range}. Plugins are full-trust code.`,
  );
  if (offered?.breaking === true) {
    console.log(
      `${offered.candidate.label} may include breaking changes. Settings, secrets, schedules, and data are kept, and bb restores the previous release and range if it fails to start.`,
    );
  }
  await confirmPluginAction(
    "Change the range and update?",
    "Refusing to change the range without confirmation — re-run with --yes.",
    args.yes,
  );
  const request = {
    pluginId: args.id,
    range: args.range,
    ...(offered === undefined
      ? {}
      : { expectedVersion: offered.candidate.version }),
  };
  if (!args.wait) {
    const job = await args.sdk.plugins.experimental_startUpdate(request);
    console.log(
      `Updating ${job.displayName} in the background (job ${job.id}).`,
    );
    console.log(`Follow it with \`bb plugin update-jobs ${job.id}\`.`);
    return;
  }
  let mutation: PluginApplyUpdateResult;
  try {
    mutation = await args.sdk.plugins.applyUpdate(request);
  } catch (error) {
    exitWithError({ error: sdkErrorMessage(error) });
  }
  reportCommandResult({}, mutation, {
    text: [
      mutation.applied
        ? `${args.id}: now follows ${args.range}; updated and activated ${mutation.from.display} → ${mutation.to?.display ?? args.range}.`
        : `${args.id}: ${mutation.outcome}${mutation.detail ? ` — ${mutation.detail}` : ""}; the saved range is unchanged.`,
    ],
    failure: pluginUpdateRollbackFailure(
      mutation.outcome === "rolled-back" ? [args.id] : [],
    ),
  });
}

function pluginUpdateRollbackFailure(
  pluginIds: readonly string[],
): CommandFailure | null {
  if (pluginIds.length === 0) return null;
  return {
    message: `The update of ${pluginIds.join(", ")} failed to start and was rolled back to the previous version.`,
    code: "plugin_update_rolled_back",
    hint: null,
  };
}

function outputMutationJson(
  opts: JsonOutputOptions,
  result: { ok: boolean; error?: string },
): boolean {
  if (!opts.json) return false;
  reportCommandResult(opts, result, {
    text: [],
    failure: result.ok
      ? null
      : {
          message: result.error ?? "Command failed",
          code: "plugin_command_failed",
          hint: null,
        },
  });
  return true;
}

function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function formatAbsoluteDate(value: number): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : String(value);
}

function dualInterpretationError(source: string): string {
  return (
    `Could not resolve "${source}" as either a catalog plugin or a path on disk. ` +
    "Use a Git repository URL, path:<path>, npm:<package>, git:<url>[@<ref>], or " +
    "git:<url>@<semver-range> to choose an interpretation explicitly."
  );
}

function withGitTagPrefix(source: string, tagPrefix: string): string {
  const at = source.lastIndexOf("@");
  const spec = at <= 0 ? "" : source.slice(at + 1);
  if (
    (!source.startsWith("git:") && !/^https?:\/\//iu.test(source)) ||
    spec.length === 0
  ) {
    throw new Error(
      "--tag-prefix applies to a git: source with a semver range, such as git:github.com/acme/repo@^1.2.0.",
    );
  }
  if (spec.startsWith("semver:") || spec.startsWith("ref:")) {
    throw new Error(
      `Use --tag-prefix or an explicit "${spec.split(":")[0] ?? ""}:" spec, not both.`,
    );
  }
  return `${source.slice(0, at)}@semver:${tagPrefix}:${spec}`;
}

function hasPathSyntax(source: string): boolean {
  return (
    source.includes("/") ||
    source.includes("\\") ||
    source.startsWith(".") ||
    source.startsWith("~")
  );
}

async function existsOnDisk(source: string): Promise<boolean> {
  try {
    await access(resolve(source));
    return true;
  } catch {
    return false;
  }
}

type InstallIntent =
  | { kind: "source"; source: string; summary: string }
  | { kind: "catalog"; plan: PluginCatalogInstallPlan };

const QUALIFIED_ENTRY_PATTERN = /^([a-z0-9][a-z0-9-]*)@([a-z0-9][a-z0-9-]*)$/u;

function installPlan(
  baseUrl: string,
  args: { entryId: string; marketplace?: string },
): Promise<PluginCatalogInstallPlan> {
  return createCliBbSdk(baseUrl).plugins.catalog.installPlan(args);
}

async function resolveInstallIntent(
  baseUrl: string,
  input: string,
): Promise<InstallIntent> {
  if (
    ["path:", "npm:", "git:", "builtin:"].some((prefix) =>
      input.startsWith(prefix),
    )
  ) {
    if (input.startsWith("path:")) {
      const path = resolve(input.slice(5));
      return {
        kind: "source",
        source: `path:${path}`,
        summary: `Installing ${path}`,
      };
    }
    return { kind: "source", source: input, summary: `Installing ${input}` };
  }
  if (/^https?:\/\//iu.test(input)) {
    return { kind: "source", source: input, summary: `Installing ${input}` };
  }
  if (hasPathSyntax(input)) {
    const path = resolve(input);
    return {
      kind: "source",
      source: `path:${path}`,
      summary: `Installing ${path}`,
    };
  }

  const qualified = QUALIFIED_ENTRY_PATTERN.exec(input);
  if (qualified !== null) {
    const [, entryId, marketplace] = qualified;
    return {
      kind: "catalog",
      plan: await installPlan(baseUrl, {
        entryId: entryId ?? "",
        marketplace: marketplace ?? "",
      }),
    };
  }
  if (!input.includes("@")) {
    const listed = (await searchCatalog(baseUrl, input)).some(
      (candidate) => candidate.entryId === input,
    );
    if (listed) {
      return {
        kind: "catalog",
        plan: await installPlan(baseUrl, { entryId: input }),
      };
    }
  }
  if (!(await existsOnDisk(input)))
    throw new Error(dualInterpretationError(input));

  const path = resolve(input);
  return {
    kind: "source",
    source: `path:${path}`,
    summary: `Installing ${path}`,
  };
}

function resolvedSourceLines(source: PluginCatalogResolvedSource): string[] {
  if (source.kind === "npm") {
    const spec = source.range ?? source.tag ?? "latest";
    return [
      `  npm package: ${source.package}@${spec}`,
      ...(source.registry === undefined
        ? []
        : [`  registry: ${source.registry}`]),
    ];
  }
  const lines = [`  git repository: ${source.url}`];
  if (source.subdir !== undefined) {
    lines.push(`  subdirectory: ${source.subdir}`);
  }
  if (source.ref !== undefined) lines.push(`  ref: ${source.ref}`);
  if (source.range !== undefined) {
    const prefix =
      source.tagPrefix === undefined ? "" : ` (tags ${source.tagPrefix}vX.Y.Z)`;
    lines.push(`  semver range: ${source.range}${prefix}`);
  }
  if (source.resolvedTag !== undefined) {
    lines.push(`  resolves to tag: ${source.resolvedTag}`);
  }
  if (source.resolvedCommit !== undefined) {
    lines.push(`  resolves to commit: ${source.resolvedCommit}`);
  }
  if (source.unresolvedReason !== undefined) {
    lines.push(`  not resolved right now: ${source.unresolvedReason}`);
  }
  return lines;
}

function installPlanSummary(plan: PluginCatalogInstallPlan): string {
  if (plan.kind === "bundled") {
    return `Installing ${plan.displayName}, bundled with BB (${plan.source})`;
  }
  const author =
    plan.author.url === null
      ? plan.author.name
      : `${plan.author.name} (${plan.author.url})`;
  return [
    `Installing ${plan.displayName} (${plan.entryId}@${plan.marketplace})`,
    plan.official
      ? `  marketplace: ${plan.marketplaceDisplayName} — ships with BB, not reviewed by BB`
      : `  marketplace: ${plan.marketplaceDisplayName} — a third-party marketplace, not reviewed by BB`,
    `  author: ${author}`,
    ...resolvedSourceLines(plan.resolvedSource),
  ].join("\n");
}

function printPlugin(plugin: PluginEntry): void {
  const state = plugin.enabled ? plugin.status : "disabled";
  const detail = plugin.statusDetail ? `  (${plugin.statusDetail})` : "";
  console.log(`${plugin.id}@${plugin.version}  ${state}${detail}`);
  console.log(`  source: ${plugin.source}`);
  if (plugin.offeredBy !== null) {
    console.log(
      `  offered by: ${plugin.offeredBy.sourceName} (${plugin.offeredBy.installedBy === "source" ? "installed automatically" : "installed by you"})`,
    );
  }
  if (plugin.sourceNotice !== null) {
    console.log(`  note: ${plugin.sourceNotice}`);
  }
  const stats = plugin.handlerStats;
  if (stats && stats.count > 0) {
    const errors = stats.errorCount > 0 ? `, ${stats.errorCount} errors` : "";
    console.log(
      `  handlers: ${stats.count} calls / ${formatMs(stats.totalMs)} total / ${formatMs(stats.maxMs)} max${errors}`,
    );
  }
  for (const service of plugin.services ?? []) {
    console.log(`  service ${service.name}: ${service.state}`);
  }
  for (const schedule of plugin.schedules ?? []) {
    const last = schedule.lastStatus ? `, last: ${schedule.lastStatus}` : "";
    const error = schedule.lastError ? ` (${schedule.lastError})` : "";
    console.log(
      `  schedule ${schedule.name} (${schedule.cron}): next ${new Date(schedule.nextRunAt).toISOString()}${last}${error}`,
    );
  }
  if (plugin.cliCommand) {
    const collisionNote = RESERVED_BB_CLI_COMMANDS.includes(
      plugin.cliCommand.name,
    )
      ? ` (core command "bb ${plugin.cliCommand.name}" takes precedence)`
      : "";
    console.log(
      `  command: ${pluginCliCall(plugin.id, plugin.cliCommand.name)} — ${plugin.cliCommand.summary}${collisionNote}`,
    );
  }
}

function exitWithError(result: { error?: string }): never {
  throw new CliExitError(result.error ?? "Command failed", 1);
}

function sdkErrorMessage(error: unknown): string {
  if (error instanceof BbHttpError) {
    return error.message.replace(/^HTTP \d+: /u, "");
  }
  return error instanceof Error ? error.message : String(error);
}

function printSettings(result: PluginSettingsResult): void {
  const schema = result.schema ?? {};
  const values = result.values ?? {};
  const keys = Object.keys(schema);
  if (keys.length === 0) {
    console.log("This plugin declares no settings.");
    return;
  }
  for (const key of keys) {
    const descriptor = schema[key];
    if (!descriptor) continue;
    const meta = [
      descriptor.type,
      ...(descriptor.secret ? ["secret"] : []),
      ...(descriptor.options
        ? [`options: ${descriptor.options.join("|")}`]
        : []),
    ].join(", ");
    let display: string;
    if (descriptor.secret) {
      const value = secretSettingValueSchema.safeParse(values[key]);
      display = value.success && value.data.set ? "[set]" : "[not set]";
    } else {
      const value = values[key];
      display = value === undefined ? "(unset)" : JSON.stringify(value);
    }
    console.log(`${key} = ${display}  (${meta})`);
    console.log(
      `  ${descriptor.label}${descriptor.description ? ` — ${descriptor.description}` : ""}`,
    );
  }
}

function parseSettingValue(
  descriptor: PluginSettingDescriptor,
  key: string,
  raw: string,
): string | number | boolean {
  if (descriptor.type === "boolean") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    throw new CliExitError(
      `Setting "${key}" is a boolean — pass true or false.`,
      1,
    );
  }
  if (descriptor.type === "select" && !descriptor.options?.includes(raw)) {
    throw new CliExitError(
      `Setting "${key}" must be one of: ${descriptor.options?.join(", ") ?? ""}`,
      1,
    );
  }
  if (descriptor.type === "number") {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      value = undefined;
    }
    if (typeof value === "number" && Number.isFinite(value)) return value;
    throw new CliExitError(
      `Setting "${key}" is a number — pass a finite number.`,
      1,
    );
  }
  return raw;
}

export function registerPluginCommands(
  program: Command,
  getUrl: () => string,
): void {
  const plugin = program
    .command("plugin")
    .description("Manage BB plugins")
    .enablePositionalOptions();

  const rpc = plugin
    .command("rpc")
    .description("Inspect discoverable plugin RPC methods");
  rpc
    .command("list [plugin-id]")
    .option("--method <name>", "Filter by exact method name")
    .option("--json", "Output JSON")
    .action(
      action(
        async (
          pluginId: string | undefined,
          opts: JsonOutputOptions & { method?: string },
        ) => {
          const methods = await createCliBbSdk(
            getUrl(),
          ).plugins.experimental_discoverRpc({ pluginId, method: opts.method });
          if (opts.json) {
            outputJson(opts, methods);
            return;
          }
          if (methods.length === 0) console.log("No discoverable RPC methods.");
          for (const method of methods)
            console.log(
              `${method.pluginId}  ${method.method}  ${method.methodDescription ?? method.registrationDescription ?? ""}`,
            );
        },
      ),
    );
  rpc
    .command("call <plugin-id> <method>")
    .description("Call a plugin RPC method with server-side schema validation")
    .option(
      "--input-file <path>",
      "Read JSON input from a file; defaults to null",
    )
    .option("--json", "Output JSON")
    .action(
      action(
        async (
          pluginId: string,
          method: string,
          opts: JsonOutputOptions & { inputFile?: string },
        ) => {
          const input =
            opts.inputFile === undefined
              ? null
              : jsonValueSchema.parse(
                  JSON.parse(await readFile(opts.inputFile, "utf8")),
                );
          const result = await createCliBbSdk(getUrl())
            .plugins.callRpc({
              pluginId,
              method,
              input,
              outputSchema: jsonValueSchema,
            })
            .catch((error: unknown) => {
              if (error instanceof BbHttpError && error.code !== null) {
                throw new CliExitError(`${error.code}: ${error.message}`, 1, {
                  code: error.code,
                  hint: null,
                });
              }
              throw error;
            });
          printJsonResult(result);
        },
      ),
    );

  rpc
    .command("inspect <plugin-id> [method]")
    .option("--json", "Output JSON")
    .action(
      action(
        async (
          pluginId: string,
          method: string | undefined,
          opts: JsonOutputOptions,
        ) => {
          const methods = await createCliBbSdk(
            getUrl(),
          ).plugins.experimental_discoverRpc({ pluginId, method });
          if (opts.json) {
            outputJson(opts, methods);
            return;
          }
          if (methods.length === 0) console.log("No discoverable RPC methods.");
          for (const method of methods) {
            console.log(`${method.pluginId} · ${method.method}`);
            if (method.registrationDescription !== null)
              console.log(method.registrationDescription);
            if (method.methodDescription !== null)
              console.log(method.methodDescription);
            console.log(
              "Input schema:",
              JSON.stringify(method.inputSchema, null, 2),
            );
            console.log(
              "Output schema:",
              JSON.stringify(method.outputSchema, null, 2),
            );
          }
        },
      ),
    );

  plugin
    .command("services [service]")
    .description(
      "List the services that plugins provide, who provides each one, and what you can call",
    )
    .option("--json", "Output JSON")
    .action(
      action(async (service: string | undefined, opts: JsonOutputOptions) => {
        const services = (
          await createCliBbSdk(getUrl()).plugins.listServices()
        ).filter(({ id }) => service === undefined || id === service);
        if (service !== undefined && services.length === 0)
          throw new CliExitError(`No installed plugin provides ${service}`, 1);
        if (outputJson(opts, { services })) return;
        if (services.length === 0) console.log("No plugin provides a service.");
        for (const entry of services) {
          console.log(
            `${entry.id}${entry.version === null ? "" : ` ${entry.version}`}  provided by ${entry.active ?? "nobody"}${entry.on === "host" ? " on each machine" : ""}`,
          );
          if (entry.description !== null) console.log(`  ${entry.description}`);
          const standby = entry.plugins.filter((id) => id !== entry.active);
          if (standby.length) console.log(`  standby: ${standby.join(", ")}`);
          if (needsProviderChoice(entry))
            console.log(
              `  choose one with: bb plugin use ${entry.id} <plugin-id>`,
            );
          for (const member of entry.members) {
            const args = [
              ...(member.id ? ["id"] : []),
              ...(member.inputSchema !== null &&
              member.inputSchema.type !== "null"
                ? ["input"]
                : []),
            ];
            console.log(
              `  ${member.kind} ${member.name}${args.length ? `(${args.join(", ")})` : ""}${member.description === null ? "" : `  ${member.description}`}`,
            );
          }
        }
      }),
    );

  plugin
    .command("use <service> <plugin-id>")
    .description(
      'Choose which plugin provides a service. "default" goes back to bb\'s choice',
    )
    .option("--json", "Output JSON")
    .action(
      action(
        async (service: string, pluginId: string, opts: JsonOutputOptions) => {
          const services = await createCliBbSdk(getUrl()).plugins.chooseService(
            {
              service,
              pluginId: pluginId === "default" ? null : pluginId,
            },
          );
          const entry = services.find(({ id }) => id === service);
          if (outputJson(opts, { service: entry ?? null })) return;
          console.log(`${service} is provided by ${entry?.active ?? "nobody"}`);
        },
      ),
    );

  plugin
    .command("call <service> <member>")
    .description(
      "Call a method, or read a state, of a service that a plugin provides",
    )
    .option("--id <id>", "The id argument, when the member takes one")
    .option("--input <json>", "The input argument as JSON")
    .option("--input-file <path>", "Read the input argument from a JSON file")
    .option("--host <machine-id>", "The machine, for a service that runs there")
    .action(
      action(
        async (
          service: string,
          member: string,
          opts: {
            id?: string;
            input?: string;
            inputFile?: string;
            host?: string;
          },
        ) => {
          if (opts.input !== undefined && opts.inputFile !== undefined)
            throw new CliExitError("Pass --input or --input-file, not both", 1);
          const text =
            opts.inputFile === undefined
              ? opts.input
              : await readFile(opts.inputFile, "utf8");
          let input: JsonValue | undefined;
          if (text !== undefined) {
            try {
              input = jsonValueSchema.parse(JSON.parse(text));
            } catch {
              throw new CliExitError("The input is not valid JSON", 1);
            }
          }
          const result = await createCliBbSdk(getUrl())
            .plugins.callService({
              service,
              member,
              ...(opts.id === undefined ? {} : { id: opts.id }),
              ...(input === undefined ? {} : { input }),
              ...(opts.host === undefined ? {} : { hostId: opts.host }),
              outputSchema: jsonValueSchema,
            })
            .catch((error: unknown) => {
              if (error instanceof BbHttpError && error.code !== null)
                throw new CliExitError(`${error.code}: ${error.message}`, 1, {
                  code: error.code,
                  hint: null,
                });
              throw error;
            });
          printJsonResult(result);
        },
      ),
    );

  plugin
    .command("search <query>")
    .description(
      "Search every plugin the store lists: the plugins bundled with the app, the reserved bb-community marketplace catalog, and any third-party marketplace added on this host. The Marketplace column names the source; BB does not review bb-community or third-party listings",
    )
    .option("--json", "Output JSON")
    .action(
      action(async (query: string, opts: JsonOutputOptions) => {
        const results = await searchCatalog(getUrl(), query);
        if (opts.json) {
          outputJson(opts, results);
          return;
        }
        const showMarketplace = results.some(
          (result) =>
            !result.official ||
            result.listings.some((listing) => !listing.official),
        );
        const now = Date.now();
        const badges = results.map((result) =>
          pluginInstallBadgeLabel(pluginInstallBadge(result, now)),
        );
        const showInstalls = badges.some((badge) => badge !== "");
        const rows = results.map((result, index) => [
          result.displayName,
          result.description,
          result.category ?? "Uncategorized",
          ...(showMarketplace
            ? [
                result.listings.length === 0
                  ? result.marketplaceDisplayName
                  : result.listings
                      .map((listing) => listing.marketplaceDisplayName)
                      .join(", "),
              ]
            : []),
          ...(showInstalls ? [badges[index]] : []),
          result.installed
            ? "✓ installed"
            : !result.compatible
              ? `requires newer bb${result.incompatibleReason ? `: ${result.incompatibleReason}` : ""}`
              : result.conflictingInstallSource !== null
                ? `id in use by ${result.conflictingInstallSource}`
                : "compatible",
        ]);
        console.log(
          renderBorderlessTable(
            {
              head: [
                "Name",
                "Description",
                "Category",
                ...(showMarketplace ? ["Marketplace"] : []),
                ...(showInstalls ? ["Installs"] : []),
                "Status",
              ],
              colWidths: [
                showMarketplace ? 22 : 24,
                showMarketplace ? 30 : 38,
                24,
                ...(showMarketplace ? [22] : []),
                ...(showInstalls ? [10] : []),
                showMarketplace ? 34 : 40,
              ],
              trimTrailingWhitespace: true,
            },
            rows,
          ),
        );
      }),
    );

  plugin
    .command("graph")
    .description(
      "Show active and waiting server Context entries and required services",
    )
    .option(
      "--legacy",
      "Only server Context entries that explicitly require @bb/legacy",
    )
    .option("--json", "Output JSON")
    .action(
      action(async (opts: JsonOutputOptions & { legacy?: boolean }) => {
        const { plugins } = await createCliBbSdk(getUrl()).plugins.list();
        const nodes = plugins
          .flatMap(({ id, context }) =>
            context && (!opts.legacy || context.requires.includes("@bb/legacy"))
              ? [{ id, ...context }]
              : [],
          )
          .sort((a, b) => a.id.localeCompare(b.id));
        if (outputJson(opts, { nodes })) return;
        if (!nodes.length)
          console.log(
            opts.legacy
              ? "No server Context entries declare @bb/legacy."
              : "No server Context entries reported.",
          );
        for (const node of nodes) {
          console.log(node.id + " (" + node.state + ")");
          for (const field of ["provides", "requires", "missing"] as const) {
            if (node[field].length)
              console.log("  " + field + ": " + node[field].join(", "));
          }
        }
      }),
    );

  plugin
    .command("doctor [path]")
    .description(
      "Check a local plugin's entries, API and SDK imports, dependency placement and version floors without running plugin code",
    )
    .option("--json", "Output JSON")
    .action(
      action(async (path: string | undefined, opts: JsonOutputOptions) => {
        const report = await diagnosePlugin(
          resolve(process.cwd(), path ?? "."),
        );
        reportCommandResult(opts, report, {
          text: [
            ...(report.pluginPackage
              ? [
                  `API: @get-bb/plugin ${report.pluginPackage}, bb: ${report.pluginApiVersion}`,
                ]
              : []),
            ...(report.pluginPackage && !report.pin
              ? []
              : [
                  `SDK: ${report.pin ?? "not declared"} (${report.layout}), bb: ${report.sdkVersion}`,
                ]),
            ...(report.linkedVersion
              ? [
                  `Local SDK ${report.linkedVersion}; use a registry pin in dependencies before release.`,
                ]
              : []),
            ...report.entries.flatMap(({ entry, file, imports }) => [
              `${entry}: ${file}`,
              ...imports.map(
                ({ file, specifier, nextHelpers }) =>
                  `  ${file}: ${specifier}${nextHelpers ? " (" + nextHelpers.join(", ") + ")" : ""}`,
              ),
            ]),
            ...(report.minimumNextSdk
              ? ["Minimum detected Next SDK: " + report.minimumNextSdk]
              : []),
            ...(report.ok ? ["No packaging problems found."] : report.problems),
          ],
          failure: report.ok
            ? null
            : {
                code: "plugin-doctor",
                message: "Plugin checks failed.",
                hint: null,
              },
        });
      }),
    );

  plugin
    .command("list")
    .description("List installed plugins and their status")
    .option("--json", "Output JSON")
    .action(
      action(async (opts: JsonOutputOptions) => {
        const result = await createCliBbSdk(getUrl()).plugins.list();
        if (opts.json) {
          outputJson(opts, result);
          return;
        }
        if (result.plugins.length === 0) {
          console.log("No plugins installed.");
          return;
        }
        for (const entry of result.plugins) {
          printPlugin(entry);
        }
      }),
    );

  plugin
    .command("source <id>")
    .description("Show an installed plugin's resolved source and history")
    .option("--json", "Output JSON")
    .action(
      action(async (id: string, opts: JsonOutputOptions) => {
        const source = await createCliBbSdk(getUrl()).plugins.getSource({
          pluginId: id,
        });
        if (opts.json) {
          outputJson(opts, source);
          return;
        }
        console.log(`${id}`);
        console.log(`  requested: ${source.requested}`);
        console.log(`  resolved: ${source.resolved}`);
        if (source.subdirectory !== undefined) {
          console.log(`  subdirectory: ${source.subdirectory}`);
        }
        if (source.range !== undefined) console.log(`  range: ${source.range}`);
        if (source.tagPrefix !== undefined) {
          console.log(`  tag prefix: ${source.tagPrefix}`);
        }
        if (source.resolvedTag !== undefined) {
          console.log(`  tag: ${source.resolvedTag}`);
        }
        if (source.registry) console.log(`  registry: ${source.registry}`);
        if (source.integrity) console.log(`  integrity: ${source.integrity}`);
        if (source.engines.bb) {
          console.log(`  engines.bb: ${source.engines.bb}`);
        }
        if (source.engines.bbPluginSdk) {
          console.log(`  engines.bbPluginSdk: ${source.engines.bbPluginSdk}`);
        }
        if (source.installedAt !== undefined) {
          console.log(`  installed: ${formatAbsoluteDate(source.installedAt)}`);
        }
        if (source.history.length === 0) {
          console.log("  history: none");
          return;
        }
        console.log("  history:");
        for (const entry of source.history) {
          console.log(
            `    ${entry.version}  ${formatAbsoluteDate(entry.activatedAt)}`,
          );
        }
      }),
    );

  plugin
    .command("install <source>")
    .description(
      "Install a catalog entry by name or <entry>@<marketplace>, a Git repository URL, a local path, builtin:<name>, git:<url>[@<ref|semver-range>], or npm:<name>@<version>. A catalog entry from bb-community or a third-party marketplace is not reviewed by BB, so its confirmation names the marketplace, the author, and the exact resolved source (managed sources validate engines ranges and build artifacts; bundled plugin ids are reserved)",
    )
    .option(
      "--subdirectory <path>",
      "Install one plugin directory of a multi-plugin git:/path: repository",
    )
    .option(
      "--plugin <name>",
      "Install the .bb/plugins.json entry with this name (git:/path: repositories)",
    )
    .option(
      "--tag-prefix <prefix>",
      "Resolve a git: semver range over <prefix>vX.Y.Z tags (monorepo tagging)",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option(
      "--no-wait",
      "Start the install in the background and print its job; follow it with `bb plugin install-jobs`",
    )
    .option("--json", "Output JSON")
    .action(
      action(
        async (
          source: string,
          opts: JsonOutputOptions & {
            yes?: boolean;
            subdirectory?: string;
            plugin?: string;
            tagPrefix?: string;
            wait: boolean;
          },
        ) => {
          if (opts.subdirectory !== undefined && opts.plugin !== undefined) {
            throw new Error(
              "Use --subdirectory or --plugin, not both: --plugin resolves a name from .bb/plugins.json to a subdirectory.",
            );
          }
          const requested =
            opts.tagPrefix === undefined
              ? source
              : withGitTagPrefix(source, opts.tagPrefix);
          const intent = await resolveInstallIntent(getUrl(), requested);
          if (intent.kind === "catalog" && opts.tagPrefix !== undefined) {
            throw new Error(
              `"${source}" is a catalog entry; --tag-prefix applies to git: sources only.`,
            );
          }
          if (
            intent.kind === "catalog" &&
            (opts.subdirectory !== undefined || opts.plugin !== undefined)
          ) {
            throw new Error(
              `"${source}" is a catalog entry; --subdirectory and --plugin apply to git: and path: repositories only.`,
            );
          }
          let summary =
            intent.kind === "source"
              ? intent.summary
              : installPlanSummary(intent.plan);
          if (intent.kind === "source" && intent.source.startsWith("path:")) {
            const path = intent.source.slice(5);
            try {
              const raw: unknown = JSON.parse(
                await readFile(join(path, "package.json"), "utf8"),
              );
              const pkg = pluginPackageSummarySchema.parse(raw);
              if (pkg.name !== undefined) {
                summary = `Installing ${pkg.name}@${pkg.version ?? "?"} from ${path}`;
                const pluginId = derivePluginId(pkg.name);
                const { plugins } =
                  await createCliBbSdk(getUrl()).plugins.list();
                const installed = plugins.find((p) => p.id === pluginId);
                if (
                  installed !== undefined &&
                  installed.source.startsWith("path:") &&
                  installed.rootDir !== path
                ) {
                  summary = `${summary}\nThis moves "${pluginId}" from ${installed.rootDir}; its settings, secrets, and schedules are kept.`;
                }
              }
            } catch {}
          }
          if (opts.subdirectory !== undefined) {
            summary = `${summary} (subdirectory ${opts.subdirectory})`;
          }
          if (opts.plugin !== undefined) {
            summary = `${summary} (collection plugin ${opts.plugin})`;
          }
          if (!opts.json) {
            console.log(summary);
            console.log(
              "Plugins are full-trust code running inside the BB server. " +
                "They can read all local BB data, including other plugins' secrets.",
            );
          }
          await confirmPluginAction(
            "Install?",
            "Refusing to install without confirmation — re-run with --yes.",
            opts.yes === true,
          );
          const plugins = createCliBbSdk(getUrl()).plugins;
          const request =
            intent.kind === "source"
              ? {
                  kind: "source" as const,
                  args: {
                    source: intent.source,
                    ...(opts.subdirectory === undefined
                      ? {}
                      : { subdirectory: opts.subdirectory }),
                    ...(opts.plugin === undefined
                      ? {}
                      : { plugin: opts.plugin }),
                  },
                }
              : {
                  kind: "catalog" as const,
                  args:
                    intent.plan.kind === "marketplace"
                      ? {
                          entryId: intent.plan.entryId,
                          marketplace: intent.plan.marketplace,
                          confirmedSource: intent.plan.resolvedSource,
                        }
                      : { entryId: intent.plan.entryId },
                };
          if (!opts.wait) {
            const job =
              request.kind === "source"
                ? await plugins.startInstall(request.args)
                : await plugins.catalog.startInstall(request.args);
            if (opts.json) {
              outputJson(opts, { ok: true as const, job });
              return;
            }
            console.log(
              `Installing ${job.displayName} in the background (job ${job.id}).`,
            );
            console.log(
              `Follow it with \`bb plugin install-jobs\`; cancel it with \`bb plugin cancel-install ${job.id}\`.`,
            );
            return;
          }
          const plugin =
            request.kind === "source"
              ? await plugins.install(request.args)
              : await plugins.catalog.install(request.args);
          const loadError =
            plugin.status === "error"
              ? (plugin.statusDetail ?? `plugin "${plugin.id}" failed to load`)
              : null;
          reportCommandResult(
            opts,
            loadError === null
              ? { ok: true as const, plugin }
              : { ok: false as const, plugin, error: loadError },
            {
              text: () => {
                console.log("Installed:");
                printPlugin(plugin);
              },
              failure:
                loadError === null
                  ? null
                  : {
                      message: loadError,
                      code: "plugin_load_failed",
                      hint: null,
                    },
            },
          );
        },
      ),
    );

  plugin
    .command("install-jobs")
    .description(
      "List plugin installs that are queued or running, and those that finished in the last ten minutes. Installs run one at a time on the server and continue when the CLI or app disconnects",
    )
    .option("--json", "Output JSON")
    .action(
      action(async (opts: JsonOutputOptions) => {
        const jobs = await createCliBbSdk(getUrl()).plugins.installJobs.list();
        if (opts.json) {
          outputJson(opts, { jobs });
          return;
        }
        if (jobs.length === 0) {
          console.log("No recent plugin installs.");
          return;
        }
        console.log(
          renderBorderlessTable(
            {
              head: ["Job", "Plugin", "State", "Detail"],
              colWidths: [38, 28, 12, 60],
              trimTrailingWhitespace: true,
            },
            jobs.map((job) => [
              job.id,
              job.displayName,
              job.state,
              job.state === "failed"
                ? job.error
                : job.state === "succeeded"
                  ? job.plugin.id
                  : "",
            ]),
          ),
        );
      }),
    );

  plugin
    .command("cancel-install <job-id>")
    .description(
      "Cancel a plugin install. A queued install is dropped; a running install stops its current download or build and leaves nothing installed, unless it has already started registering the plugin, in which case it finishes",
    )
    .option("--json", "Output JSON")
    .action(
      action(async (jobId: string, opts: JsonOutputOptions) => {
        const job = await createCliBbSdk(getUrl()).plugins.installJobs.cancel({
          jobId,
        });
        if (opts.json) {
          outputJson(opts, { job });
          return;
        }
        console.log(
          job.state === "cancelling"
            ? `Cancelling the ${job.displayName} install.`
            : `The ${job.displayName} install is ${job.state}.`,
        );
      }),
    );

  plugin
    .command("outdated")
    .description("Check installed plugins for compatible updates")
    .option("--json", "Output the raw update results as JSON")
    .action(
      action(async (opts: JsonOutputOptions) => {
        const results = await createCliBbSdk(getUrl()).plugins.checkUpdates();
        if (opts.json) {
          outputJson(opts, results);
          return;
        }
        const rows = results.map((result) => [
          result.id,
          result.installed.display,
          result.candidate?.display ?? "—",
          blockedSummary(result),
          `${UPDATE_STATUS_LABELS[result.outcome]}${result.rangeUpgrade === undefined ? "" : ` · ${result.rangeUpgrade.candidate.label} outside range`}${result.devMode ? " [dev build: engines.bb not enforced]" : ""}`,
        ]);
        console.log(
          renderBorderlessTable(
            {
              head: [
                "Plugin",
                "Installed",
                "Latest compatible",
                "Blocked newer",
                "Status",
              ],
              colWidths: [22, 20, 22, 42, 54],
              trimTrailingWhitespace: true,
            },
            rows,
          ),
        );
        const notes = results
          .map(rangeUpgradeNote)
          .filter((note) => note !== null);
        if (notes.length > 0) console.log(`\n${notes.join("\n")}`);
      }),
    );

  plugin
    .command("update-jobs [job-id]")
    .description(
      "Show background plugin updates and results retained for ten minutes; running jobs survive client disconnections, but not a server restart",
    )
    .option("--json", "Output JSON")
    .action(
      action(async (jobId: string | undefined, opts: JsonOutputOptions) => {
        const updates =
          createCliBbSdk(getUrl()).plugins.experimental_updateJobs;
        const jobs =
          jobId === undefined
            ? await updates.list()
            : [await updates.get({ jobId })];
        if (opts.json) {
          outputJson(opts, { jobs });
          return;
        }
        if (jobs.length === 0) {
          console.log("No recent plugin updates.");
          return;
        }
        console.log(
          renderBorderlessTable(
            {
              head: ["Job", "Plugin", "State", "Detail"],
              colWidths: [38, 28, 12, 60],
              trimTrailingWhitespace: true,
            },
            jobs.map((job) => [
              job.id,
              job.displayName,
              job.state,
              job.state === "running"
                ? job.phase
                : job.state === "failed"
                  ? job.error
                  : job.state === "completed"
                    ? (job.result.detail ?? job.result.outcome)
                    : "",
            ]),
          ),
        );
      }),
    );

  plugin
    .command("update [id]")
    .description(
      "Update one plugin, or all plugins with --all; waits for the server job by default",
    )
    .option("--no-wait", "Start background updates and return their job IDs")
    .option("--all", "Update every plugin with a compatible update")
    .option(
      "--range <range>",
      "Change one plugin's saved version range and install the newest compatible release it admits; bb refuses ranges that would downgrade",
    )
    .option("--yes", "Skip confirmation prompts")
    .action(
      action(
        async (
          id: string | undefined,
          opts: {
            all?: boolean;
            range?: string;
            yes?: boolean;
            wait?: boolean;
          },
        ) => {
          if ((id === undefined) === !opts.all) {
            throw new CliExitError(
              "Specify exactly one plugin id or --all.",
              1,
            );
          }
          const sdk = createCliBbSdk(getUrl());
          if (opts.range !== undefined) {
            if (id === undefined) {
              throw new CliExitError(
                "--range changes one plugin; pass its id.",
                1,
              );
            }
            await changePluginRange({
              sdk,
              id,
              range: opts.range,
              yes: opts.yes === true,
              wait: opts.wait !== false,
            });
            return;
          }
          const results = await sdk.plugins.checkUpdates(
            id === undefined ? {} : { pluginId: id },
          );
          const sources = new Map<string, string>();
          if (results.some((result) => result.outcome === "update-available")) {
            const list = await sdk.plugins.list();
            for (const entry of list.plugins)
              sources.set(entry.id, entry.sourceDisplay);
          }

          const rolledBack: string[] = [];
          for (const result of results) {
            const source = sources.get(result.id) ?? "unknown source";
            const detail = updateDetail(result);
            const shouldAttempt = result.outcome === "update-available";

            if (!shouldAttempt) {
              if (result.outcome === "pinned") {
                console.log(
                  `${result.id}: skipped — pinned${detail ? ` (${detail})` : ""}; remove and reinstall with a tracking npm range, git branch, or git semver range to receive updates (remove deletes the plugin's settings, secrets, stored files, and schedules). A local path plugin updates with \`bb plugin reload\`; move it with \`bb plugin install path:<new directory>\`.`,
                );
              } else if (result.outcome === "incompatible") {
                console.log(
                  `${result.id}: skipped — incompatible${detail ? `: ${detail}` : "."}`,
                );
              } else if (result.outcome === "unavailable") {
                console.log(
                  `${result.id}: skipped — unavailable${detail ? `: ${detail}` : "."}`,
                );
              } else {
                console.log(
                  `${result.id}: current (${result.installed.display}).`,
                );
              }
              const note = rangeUpgradeNote(result);
              if (note !== null) console.log(note);
              continue;
            }

            const target = result.candidate?.display ?? "latest compatible";
            console.log(
              `${result.id}: ${result.installed.display} → ${target} from ${source}. Plugins are full-trust code.`,
            );
            await confirmPluginAction(
              "Update and activate?",
              "Refusing to update without confirmation — re-run with --yes.",
              opts.yes === true,
            );

            if (opts.wait === false) {
              const job = await sdk.plugins.experimental_startUpdate({
                pluginId: result.id,
              });
              console.log(
                `Updating ${job.displayName} in the background (job ${job.id}).`,
              );
              console.log(
                `Follow it with \`bb plugin update-jobs ${job.id}\`.`,
              );
              continue;
            }

            let mutation: PluginApplyUpdateResult;
            try {
              mutation = await sdk.plugins.applyUpdate({
                pluginId: result.id,
              });
            } catch (error) {
              exitWithError({ error: sdkErrorMessage(error) });
            }
            if (mutation.applied) {
              console.log(
                `${result.id}: updated and activated ${mutation.from.display} → ${mutation.to?.display ?? target}.`,
              );
            } else {
              console.log(
                `${result.id}: ${mutation.outcome}${mutation.detail ? ` — ${mutation.detail}` : ""}`,
              );
            }
            if (mutation.outcome === "rolled-back") rolledBack.push(result.id);
          }
          reportCommandResult({}, results, {
            text: [],
            failure: pluginUpdateRollbackFailure(rolledBack),
          });
        },
      ),
    );

  plugin
    .command("new <name>")
    .description(
      "Scaffold a plugin in ./bb-plugin-<name>; accepts @scope/bb-plugin-<name>",
    )
    .option(
      "--preview-api",
      "Start with @get-bb/plugin, the new plugin API. It is a preview and still changes",
    )
    .action(
      action(async (name: string, opts: { previewApi?: boolean }) => {
        const target = resolveNewPluginTarget(name);
        if (target === null) {
          throw new CliExitError(
            `Invalid or reserved plugin name "${name}" — use a non-core name, bb-plugin-name, or @scope/bb-plugin-name.`,
            1,
          );
        }
        const creationTelemetry = recordPluginCreationStarted(getUrl);
        const { directoryName, packageName } = target;
        const targetDir = resolve(process.cwd(), directoryName);
        await scaffoldPlugin({
          targetDir,
          packageName,
          bbVersion: resolveBbCliVersion(),
          previewApi: opts.previewApi,
        });
        console.log(`Created ${directoryName}/ (${packageName}).`);
        await (opts.previewApi
          ? warnIfUnpublished("@get-bb/plugin", PLUGIN_API_VERSION)
          : warnIfUnpublished("@get-bb/plugin-sdk", PLUGIN_SDK_VERSION));
        const installed = await installScaffoldDependencies(targetDir);
        console.log("Next steps:");
        console.log(`  cd ${directoryName}`);
        if (!installed) {
          console.log("  npm install --include=dev");
        }
        console.log("  bb plugin install .");
        await creationTelemetry;
      }),
    );

  plugin
    .command("types [path]")
    .description(
      "Sync a package-layout plugin's @get-bb/plugin-sdk surface to the running bb (default: cwd): repin the npm package (in dependencies when an entry imports an SDK subpath the build bundles from the plugin's own install, such as @get-bb/plugin-sdk/provider-bridge, since Git installs omit devDependencies; otherwise in devDependencies) and the declared type-only devDependencies of the packages bb shims at runtime (sonner, vaul, the portal radix families, ...); legacy vendored-layout plugins must migrate first",
    )
    .option(
      "--check",
      "Report whether the SDK surface is current; write nothing",
    )
    .action(
      action(async (path: string | undefined, opts: { check?: boolean }) => {
        const rootDir = resolve(process.cwd(), path ?? ".");
        const manifest = await requirePluginManifest(rootDir);
        const hasApp = typeof manifest.bb?.app === "string";
        const layout = await resolvePluginSdkLayout(rootDir);
        if (layout.kind === "vendored") {
          throw new CliExitError(LEGACY_PLUGIN_SDK_LAYOUT_MESSAGE, 1);
        }
        if (layout.kind === "package") {
          const imports = await findPluginSdkInstallImports(rootDir);
          const [installImport] = imports;
          const minimumSdk = minimumNextSdk(imports) ?? undefined;
          const sdkInDependencies = installImport !== undefined;
          if (opts.check) {
            console.log(describePackages(manifest, layout.pin));
            const pending = await setPluginSdkPin({
              rootDir,
              sdkVersion: PLUGIN_SDK_VERSION,
              sdkInDependencies,
              minimumSdk,
              dryRun: true,
            });
            if (pending === null) {
              console.log(describeDeclarations(manifest));
              return;
            }
            const sdkPinFix = describePendingSdkPin(pending, installImport);
            throw new CliExitError(
              [
                ...(pending.pluginPin === null
                  ? []
                  : [
                      `Set @get-bb/plugin to ${pending.pluginPin.to} in dependencies (\`bb plugin types\` does it for you).`,
                    ]),
                ...(sdkPinFix === null ? [] : [sdkPinFix]),
                ...(pending.enginesFloor
                  ? [
                      "Set engines.bbPluginSdk to " +
                        pending.enginesFloor.to +
                        " for the API this plugin imports (bb plugin types does it for you).",
                    ]
                  : []),
                ...pending.shimmedTypePins.map((shim) =>
                  shim.movedFromDependencies
                    ? `Move "${shim.name}" from dependencies to devDependencies at ${shim.to} — bb shims it at runtime and never bundles it (\`bb plugin types\` does it for you).`
                    : `Set "${shim.name}" to ${shim.to} in devDependencies — the version this bb shims at runtime (\`bb plugin types\` does it for you).`,
                ),
              ].join("\n"),
              1,
            );
          }
          const changed = await setPluginSdkPin({
            rootDir,
            sdkVersion: PLUGIN_SDK_VERSION,
            sdkInDependencies,
            minimumSdk,
          });
          if (changed === null) {
            console.log(
              `${describePackages(manifest, layout.pin)} Already current${hasApp ? ", and so are the declared runtime-shimmed packages" : ""}.`,
            );
            console.log(describeDeclarations(manifest));
            return;
          }
          if (changed.enginesFloor)
            console.log(
              "engines.bbPluginSdk: " +
                changed.enginesFloor.to +
                " for the API this plugin imports.",
            );
          if (changed.pluginPin !== null)
            console.log(
              `@get-bb/plugin: ${changed.pluginPin.from ?? "(not declared)"} → ${changed.pluginPin.to} in dependencies.`,
            );
          if (changed.pin !== null) {
            console.log(
              `@get-bb/plugin-sdk: ${changed.pin.from ?? "(not declared)"} → ${changed.pin.to} in ${changed.sdkField}.`,
            );
          }
          if (changed.sdkRelocation === "moved") {
            console.log(
              `Moved @get-bb/plugin-sdk from ${otherSdkField(changed.sdkField)} to ${changed.sdkField}.`,
            );
          } else if (changed.sdkRelocation === "deduplicated") {
            console.log(
              `Removed the duplicate @get-bb/plugin-sdk from ${otherSdkField(changed.sdkField)}; it stays in ${changed.sdkField}.`,
            );
          }
          for (const shim of changed.shimmedTypePins) {
            console.log(
              `${shim.name}: ${shim.from ?? "(not declared)"} → ${shim.to} in devDependencies${shim.movedFromDependencies ? " (moved from dependencies)" : ""}.`,
            );
          }
          if (changed.pluginPin !== null)
            await warnIfUnpublished("@get-bb/plugin", PLUGIN_API_VERSION);
          if (changed.pin !== null)
            await warnIfUnpublished("@get-bb/plugin-sdk", PLUGIN_SDK_VERSION);
          console.log(
            "Run `npm install` in the plugin directory to install the pinned declarations.",
          );
          return;
        }
      }),
    );

  plugin
    .command("migrate [path]")
    .description(
      "Switch a plugin that vendors types/ to the @get-bb/plugin-sdk npm package (default: cwd): pin the SDK where `bb plugin types` would, drop the tsconfig path map, delete the vendored declarations, and rewrite pre-rename @bb/plugin-sdk imports in the plugin's sources; prints the plan and asks first. With --api, move to the @get-bb/plugin API instead: add the package, rewrite component imports that only changed name, and list every other call with its replacement",
    )
    .option("--yes", "Skip the confirmation prompt")
    .option(
      "--api",
      "Move a V1 plugin to @get-bb/plugin, the preview of the new API",
    )
    .option("--json", "With --api: print the plan as JSON")
    .action(
      action(async (path: string | undefined, opts: MigrateOptions) => {
        const rootDir = resolve(process.cwd(), path ?? ".");
        await requirePluginManifest(rootDir);
        if (opts.api) return migratePluginApi(rootDir, opts);
        if (opts.json) throw new CliExitError("--json needs --api.", 1);
        const layout = await resolvePluginSdkLayout(rootDir);
        const sdkInDependencies =
          (await findPluginSdkInstallImports(rootDir)).length > 0;
        const plan = await migratePluginToPackageLayout({
          rootDir,
          sdkVersion: PLUGIN_SDK_VERSION,
          sdkInDependencies,
          dryRun: true,
        });
        if (!plan.changed) {
          console.log(
            `Already migrated: this plugin uses the @get-bb/plugin-sdk npm package (pin ${layout.pin ?? "not declared"}).`,
          );
          return;
        }
        console.log(
          layout.kind === "vendored"
            ? `${rootDir} vendors its SDK declarations. Migrating to the @get-bb/plugin-sdk npm package will:`
            : `${rootDir} is missing part of the @get-bb/plugin-sdk npm package layout. Completing the migration will:`,
        );
        printMigrationPlan(plan);
        await confirmPluginAction(
          "Apply these changes?",
          "Refusing to migrate without confirmation — re-run with --yes to apply the plan above.",
          opts.yes ?? false,
        );
        const confirmedSdkInDependencies =
          (await findPluginSdkInstallImports(rootDir)).length > 0;
        const confirmedPlan = await migratePluginToPackageLayout({
          rootDir,
          sdkVersion: PLUGIN_SDK_VERSION,
          sdkInDependencies: confirmedSdkInDependencies,
          dryRun: true,
        });
        if (!samePlan(plan, confirmedPlan)) {
          throw new CliExitError(
            "The plugin changed while awaiting confirmation — nothing was written. Re-run `bb plugin migrate` to see the current plan.",
            1,
          );
        }
        const applied = await migratePluginToPackageLayout({
          rootDir,
          sdkVersion: PLUGIN_SDK_VERSION,
          sdkInDependencies: confirmedSdkInDependencies,
        });
        console.log("Migrated to the @get-bb/plugin-sdk npm package.");
        if (plan.removedTypesDir && !applied.removedTypesDir) {
          console.warn(
            `Warning: ${join(rootDir, "types")} still exists — a file appeared in it during the migration, so it was left in place along with the tsconfig "types" include.`,
          );
        }
        await warnIfUnpublished("@get-bb/plugin-sdk", PLUGIN_SDK_VERSION);
        console.log(
          "Run `npm install` in the plugin directory to install the pinned declarations.",
        );
      }),
    );

  plugin
    .command("build [path]")
    .description(
      "Compile the plugin into dist/: the bb.server backend bundle (server.js, server.meta.json), plus, when declared, the bb.app frontend bundle (app.js, chunks/ for dynamic imports, app.css, app.meta.json) and the self-contained bb.host daemon bundle (host.js, host.js.map, host.meta.json) — which carries the plugin's host RPC entry, its provider bridge, or both; each *.meta.json stamps SDK/identity metadata; no server required",
    )
    .action(
      action(async (path: string | undefined) => {
        const rootDir = resolve(process.cwd(), path ?? ".");
        const bbVersion = resolveBbCliVersion();
        const manifest = await readAuthorManifest(rootDir);
        const hasApp = manifest.bb.app !== undefined;
        const hasHost = manifest.bb.host !== undefined;
        await checkPluginSdkLayout(rootDir);
        const { problems } = await inspectNextContract(
          rootDir,
          manifest,
          "local",
        );
        if (problems.length) throw new CliExitError(problems.join("\n"), 1);
        const toolchain = await cliBuildToolchain();
        const server = await buildPluginServer(rootDir, bbVersion, toolchain);
        for (const warning of server.migrationWarnings)
          console.warn(`warning: ${warning}`);
        const files = [server.jsPath, server.mapPath, server.metaPath];
        if (hasApp) {
          const app = await buildPluginApp(rootDir, bbVersion, toolchain);
          for (const warning of app.migrationWarnings)
            console.warn(`warning: ${warning}`);
          files.push(app.jsPath, ...app.chunkPaths, app.cssPath, app.metaPath);
        }
        if (hasHost) {
          const host = await buildPluginHost(rootDir, bbVersion, toolchain);
          files.push(host.jsPath, host.mapPath, host.metaPath);
        }
        for (const file of files) {
          console.log(relative(process.cwd(), file));
        }
      }),
    );

  plugin
    .command("publish [dir]")
    .description(
      "Check a plugin directory (default: cwd) against the public marketplace's listing rules — manifest, id, bbMarketplace category and screenshots, icon, PLUGIN_OVERVIEW.md, keywords, release tag, GitHub topic or npm tarball, and the live catalog — then print the exact steps to get listed. Listing is self-service: add the bb-plugin topic (GitHub) or keyword (npm), then push a semver tag or npm publish. Never pushes, tags, or publishes",
    )
    .requiredOption(
      "--check",
      "Run the checks (required; bb never publishes for you)",
    )
    .addOption(
      new Option(
        "--source <kind>",
        "Check as a GitHub repository or an npm package (default: github when the repo has a github.com remote, else npm)",
      ).choices(["github", "npm"]),
    )
    .option(
      "--offline",
      "Skip the live catalog, reserved ids, GitHub, and npm registry lookups",
    )
    .option("--json", "Output JSON")
    .action(
      action(
        async (
          dir: string | undefined,
          opts: JsonOutputOptions & {
            check: true;
            source?: "github" | "npm";
            offline?: boolean;
          },
        ) => {
          const { runPublishCheckCommand } =
            await import("../plugin-publish/command.js");
          await runPublishCheckCommand({
            directory: resolve(process.cwd(), dir ?? "."),
            source: opts.source ?? null,
            offline: opts.offline === true,
            json: opts.json === true,
          });
        },
      ),
    );

  plugin
    .command("dev [path]")
    .description(
      "Watch a plugin's sources: rebuild its frontend (unminified, for readable stack traces), host, and provider-bridge bundles when declared, then reload it on every change (Ctrl+C to stop)",
    )
    .action(
      action(async (path: string | undefined) => {
        const rootDir = resolve(process.cwd(), path ?? ".");
        const manifest = await requirePluginManifest(rootDir);
        const hasApp = typeof manifest.bb?.app === "string";
        const hasHost = typeof manifest.bb?.host === "string";
        await checkPluginSdkLayout(rootDir);
        const realDir = await realpath(rootDir).catch(() => rootDir);
        const list = await createCliBbSdk(getUrl()).plugins.list();
        const entry = list.plugins.find(
          (candidate) =>
            candidate.rootDir === rootDir || candidate.rootDir === realDir,
        );
        if (!entry) {
          throw new CliExitError(
            `This directory is not installed as a plugin — run \`bb plugin install ${path ?? "."}\` first, then re-run \`bb plugin dev\`.`,
            1,
          );
        }
        const loop = createPluginDevLoop({
          pluginId: entry.id,
          // Re-read per cycle: a plugin can add or drop bb.app/bb.host while
          // being watched, and a stale snapshot would demand a build that can
          // never succeed again.
          targets: async () => {
            const current = await requirePluginManifest(rootDir);
            return {
              hasApp: typeof current.bb?.app === "string",
              hasHost: typeof current.bb?.host === "string",
            };
          },
          buildApp: async () => {
            const app = await buildPluginApp(
              rootDir,
              resolveBbCliVersion(),
              await cliBuildToolchain(),
              { minify: false, hostProvidedZod: false },
            );
            for (const warning of app.migrationWarnings)
              console.warn(`warning: ${warning}`);
          },
          buildHost: async () => {
            await buildPluginHost(
              rootDir,
              resolveBbCliVersion(),
              await cliBuildToolchain(),
            );
          },
          reloadPlugin: async () => {
            const result = pluginMutationResponseSchema.parse(
              await callPlugins(
                getUrl(),
                `/reload?id=${encodeURIComponent(entry.id)}`,
                "POST",
              ),
            );
            if (!result.ok) throw new Error(result.error ?? "reload failed");
          },
          log: (line) => console.log(line),
        });
        const watcher = watchPluginFolder(rootDir, loop.handleChange);
        console.log(
          `Watching ${rootDir} for plugin "${entry.id}"${hasApp || hasHost ? ` (${[hasApp ? "frontend" : null, hasHost ? "host" : null].filter(Boolean).join(" + ")} rebuild + reload on change)` : " (reload on change)"} — Ctrl+C to stop.`,
        );
        await new Promise<void>((resolveDone) => {
          const stop = (): void => {
            watcher.close();
            loop.dispose();
            resolveDone();
          };
          process.once("SIGINT", stop);
          process.once("SIGTERM", stop);
        });
      }),
    );

  plugin
    .command("reload [id]")
    .description("Reload one plugin, or all plugins")
    .option("--json", "Output JSON")
    .action(
      action(async (id: string | undefined, opts: JsonOutputOptions) => {
        const query = id ? `?id=${encodeURIComponent(id)}` : "";
        const response = pluginMutationResponseSchema.parse(
          await callPlugins(getUrl(), `/reload${query}`, "POST"),
        );
        const result =
          id !== undefined &&
          response.ok &&
          !response.plugins?.some((entry) => entry.id === id)
            ? { ok: false as const, error: `unknown plugin "${id}"` }
            : response;
        if (outputMutationJson(opts, result)) return;
        const reloaded =
          id === undefined
            ? (result.plugins ?? [])
            : (result.plugins ?? []).filter((entry) => entry.id === id);
        for (const entry of reloaded) {
          printPlugin(entry);
        }
        if (!result.ok) exitWithError(result);
      }),
    );

  for (const [name, description] of [
    ["enable", "Enable an installed plugin"],
    ["disable", "Disable an installed plugin (its code is unloaded)"],
  ] as const) {
    plugin
      .command(`${name} <id>`)
      .description(description)
      .option("--json", "Output JSON")
      .action(
        action(async (id: string, opts: JsonOutputOptions) => {
          const result = pluginMutationResponseSchema.parse(
            await callPlugins(
              getUrl(),
              `/${encodeURIComponent(id)}/${name}`,
              "POST",
            ),
          );
          if (outputMutationJson(opts, result)) return;
          if (result.plugin) printPlugin(result.plugin);
          if (!result.ok || !result.plugin) exitWithError(result);
        }),
      );
  }

  plugin
    .command("safe-mode [state]")
    .description(
      "Show plugin safe mode, or turn it on or off. `on` stops every plugin you installed (official store plugins included) while plugins included with bb keep running; `off` restarts the ones that were enabled and exits 1 if any fail to start",
    )
    .option("--json", "Output JSON")
    .action(
      action(async (state: string | undefined, opts: JsonOutputOptions) => {
        if (state !== undefined && state !== "on" && state !== "off") {
          exitWithError({ error: `expected "on" or "off", got "${state}"` });
        }
        const plugins = createCliBbSdk(getUrl()).plugins;
        const updated =
          state === undefined
            ? null
            : await plugins.experimental_setSafeMode({
                enabled: state === "on",
              });
        const result = updated ?? (await plugins.experimental_getSafeMode());
        const problems = updated?.problems ?? [];
        reportCommandResult(opts, result, {
          text: [`Plugin safe mode is ${result.enabled ? "on" : "off"}.`],
          failure:
            problems.length === 0
              ? null
              : {
                  message: problems.join("\n"),
                  code: "plugin_start_failed",
                  hint: null,
                },
        });
      }),
    );

  plugin
    .command("prune")
    .description(
      "Delete cached plugin versions that no installed plugin uses, such as versions left by earlier bb releases, rolled-back updates, or interrupted operations, and unrecorded cache directories. Updates and removals already delete what they replace. Never touches a version an installed plugin runs or a local path source",
    )
    .option("--dry-run", "List what would be deleted without deleting it")
    .option("--json", "Output JSON")
    .action(
      action(async (opts: JsonOutputOptions & { dryRun?: boolean }) => {
        const result = await createCliBbSdk(
          getUrl(),
        ).plugins.experimental_pruneCache({ dryRun: opts.dryRun === true });
        if (opts.json) {
          outputJson(opts, result);
          return;
        }
        if (result.removed.length === 0) {
          console.log("No unused cached plugin versions.");
          return;
        }
        for (const entry of result.removed) {
          console.log(
            `${formatCacheBytes(entry.bytes).padStart(9)}  ${entry.pluginId ?? "(unrecorded)"}@${entry.version}  ${entry.path}`,
          );
        }
        console.log(
          `${result.dryRun ? "Would free" : "Freed"} ${formatCacheBytes(result.bytes)} from ${result.removed.length} cached plugin version${result.removed.length === 1 ? "" : "s"}.`,
        );
      }),
    );

  plugin
    .command("config <id> [action] [key] [value]")
    .description(
      "Show a plugin's settings, or change them: config <id> set <key> <value> | config <id> unset <key>",
    )
    .option("--json", "Output JSON")
    .allowUnknownOption()
    .allowExcessArguments()
    .action(
      action(
        async (
          id: string,
          actionName: string | undefined,
          key: string | undefined,
          value: string | undefined,
          opts: JsonOutputOptions,
          command: Command,
        ) => {
          const rawArgs = (program as Command & { rawArgs: string[] }).rawArgs;
          const terminatorIndex = rawArgs.indexOf("--");
          const valueIsOption =
            value?.startsWith("-") === true &&
            (terminatorIndex < 0 ||
              terminatorIndex > rawArgs.lastIndexOf(value));
          const valueIsUnknownOption =
            valueIsOption &&
            (actionName !== "set" || !negativeNumberValuePattern.test(value));
          const unknownOption =
            [id, actionName, key, ...command.args.slice(4)].find((argument) =>
              argument?.startsWith("-"),
            ) ?? (valueIsUnknownOption ? value : undefined);
          if (unknownOption !== undefined)
            command.error(`error: unknown option '${unknownOption}'`);
          const expectedArgumentCount = actionName === "unset" ? 3 : 4;
          if (command.args.length > expectedArgumentCount)
            command.error(
              `error: too many arguments for 'config'. Expected ${expectedArgumentCount} arguments but got ${command.args.length}.`,
            );
          const settingsPath = `/${encodeURIComponent(id)}/settings`;
          if (actionName === undefined) {
            const result = pluginSettingsResultSchema.parse(
              await callPlugins(getUrl(), settingsPath, "GET"),
            );
            if (outputMutationJson(opts, result)) return;
            if (!result.ok) exitWithError(result);
            printSettings(result);
            return;
          }
          if (actionName !== "set" && actionName !== "unset") {
            throw new CliExitError(
              `Unknown action "${actionName}" — use "set" or "unset".`,
              1,
            );
          }
          if (
            key === undefined ||
            (actionName === "set" && value === undefined)
          ) {
            throw new CliExitError(
              actionName === "set"
                ? "Usage: bb plugin config <id> set <key> <value>"
                : "Usage: bb plugin config <id> unset <key>",
              1,
            );
          }
          let parsedValue: string | number | boolean | null = null;
          if (actionName === "set") {
            if (value === undefined) {
              throw new CliExitError(
                "Usage: bb plugin config <id> set <key> <value>",
                1,
              );
            }
            const current = pluginSettingsResultSchema.parse(
              await callPlugins(getUrl(), settingsPath, "GET"),
            );
            if (!current.ok || !current.schema) exitWithError(current);
            const descriptor = current.schema[key];
            if (!descriptor) {
              const known = Object.keys(current.schema).join(", ");
              throw new CliExitError(
                `Unknown setting "${key}"${known ? ` — known settings: ${known}` : ""}`,
                1,
              );
            }
            if (valueIsOption && descriptor.type !== "number") {
              command.error(`error: unknown option '${value}'`);
            }
            parsedValue = parseSettingValue(descriptor, key, value);
          }
          const result = pluginSettingsResultSchema.parse(
            await callPlugins(getUrl(), settingsPath, "PUT", {
              values: { [key]: parsedValue },
            }),
          );
          if (outputMutationJson(opts, result)) return;
          if (!result.ok) exitWithError(result);
          printSettings(result);
        },
      ),
    );

  plugin
    .command("token <id>")
    .description(
      'Print the plugin\'s HTTP token (for routes registered with auth: "token")',
    )
    .option("--rotate", "Generate a new token, invalidating the old one")
    .option("--json", "Output JSON")
    .action(
      action(
        async (id: string, opts: JsonOutputOptions & { rotate?: boolean }) => {
          const result = pluginTokenResultSchema.parse(
            await callPlugins(
              getUrl(),
              `/${encodeURIComponent(id)}/token`,
              "POST",
              opts.rotate ? { rotate: true } : {},
            ),
          );
          if (outputMutationJson(opts, result)) return;
          if (!result.ok || !result.token) exitWithError(result);
          console.log(result.token);
        },
      ),
    );

  plugin
    .command("run <id> [args...]")
    .description(
      "Run a plugin's CLI command (explicit form of `bb <command> ...`)",
    )
    .passThroughOptions()
    .allowUnknownOption()
    .helpOption(false)
    .action(
      action(async (id: string, args: string[]) => {
        process.exit(await runPluginCliCommand(getUrl(), id, args ?? []));
      }),
    );

  plugin
    .command("logs <id>")
    .description(
      "Print a plugin's log: bb.log output plus its load, handler, service and host-worker failures",
    )
    .option("-n, --lines <count>", "Number of lines to show", "100")
    .option("-f, --follow", "Poll for new lines every second (Ctrl+C to stop)")
    .action(
      action(async (id: string, opts: { lines: string; follow?: boolean }) => {
        const requested = Number.parseInt(opts.lines, 10);
        const tail =
          Number.isFinite(requested) && requested > 0 ? requested : 100;
        const fetchTail = async (count: number): Promise<string[]> => {
          const result = pluginLogsResultSchema.parse(
            await callPlugins(
              getUrl(),
              `/${encodeURIComponent(id)}/logs?tail=${count}`,
              "GET",
            ),
          );
          if (!result.ok || !result.lines) exitWithError(result);
          return result.lines;
        };
        let lines = await fetchTail(tail);
        for (const line of lines) console.log(line);
        if (!opts.follow) return;
        for (;;) {
          await sleep(1000);
          const next = await fetchTail(1000);
          const lastPrinted = lines.at(-1);
          const startAfter =
            lastPrinted === undefined ? -1 : next.lastIndexOf(lastPrinted);
          for (const line of next.slice(startAfter + 1)) console.log(line);
          lines = next;
        }
      }),
    );

  plugin
    .command("remove <id>")
    .alias("uninstall")
    .description(
      "Remove an installed plugin and delete its settings, secrets, stored files, and schedules (git:/npm: managed files are deleted; local path sources stay on disk). To move a local plugin to another directory, install the new path instead",
    )
    .option("--json", "Output JSON")
    .addOption(new Option("--yes").hideHelp())
    .action(
      action(async (id: string, opts: JsonOutputOptions) => {
        const result = pluginMutationResponseSchema.parse(
          await callPlugins(getUrl(), `/${encodeURIComponent(id)}`, "DELETE"),
        );
        if (outputMutationJson(opts, result)) return;
        if (!result.ok) exitWithError(result);
        console.log(`Removed ${id}.`);
      }),
    );
}
