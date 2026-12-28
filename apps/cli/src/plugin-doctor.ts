import { join } from "node:path";
import { z } from "zod";
import {
  PLUGIN_API_MINIMUM_SDK,
  PLUGIN_API_VERSION,
  PLUGIN_SDK_VERSION,
  pluginPackageJsonSchema,
  type PluginPackageJson,
} from "@bb/domain";
import {
  findPluginSdkInstallImports,
  installedPluginSdkDirectory,
  readPluginPackageJsonFile,
  resolveManifestAssetFile,
  resolveManifestPath,
  type PluginSdkInstallImport,
} from "@bb/plugin-build";
import {
  pluginSdkFloorAtLeast,
  readPluginSourceFiles,
  resolvePluginSdkLayout,
} from "@bb/templates/plugin-scaffold";

const sdk = "@get-bb/plugin-sdk";
const sdkDeclaration = z.object({ [sdk]: z.string().optional() });
const api = "@get-bb/plugin";
const apiDeclaration = z.object({ [api]: z.string().optional() });

async function inspectPluginPackage(
  rootDir: string,
  manifest: PluginPackageJson,
  target: "local" | "distribution",
): Promise<{ range: string | null; problems: string[] }> {
  const range = apiDeclaration.safeParse(manifest.dependencies).data?.[api];
  const devRange = apiDeclaration.safeParse(manifest.devDependencies).data?.[
    api
  ];
  const sources = await readPluginSourceFiles(rootDir);
  const user = sources.find(({ content }) =>
    /\bfrom\s*["']@get-bb\/plugin(?:\/[^"']*)?["']/u.test(content),
  );
  const problems: string[] = [];
  const bbOnly = sources.find(({ content }) =>
    /\bfrom\s*["']@get-bb\/plugin\/bb-only(?:\/[^"']*)?["']/u.test(content),
  );
  if (target === "distribution" && bbOnly !== undefined)
    problems.push(
      `${bbOnly.path} imports ${api}/bb-only. Those parts can change in any release, so bb refuses them in an installed plugin.`,
    );
  const linked =
    target === "local" && /^(?:workspace|file|link):/u.test(devRange ?? "");
  if (user !== undefined && range === undefined && !linked)
    problems.push(
      `${user.path} imports ${api}, so declare it in dependencies; Git builds omit devDependencies. Run bb plugin types and reinstall.`,
    );
  if (user !== undefined || range !== undefined) {
    const floor = manifest.engines?.bbPluginSdk;
    if (!floor || !pluginSdkFloorAtLeast(floor, PLUGIN_API_MINIMUM_SDK))
      problems.push(
        `Set engines.bbPluginSdk to >=${PLUGIN_API_MINIMUM_SDK}; older bb versions cannot run ${api} plugins.`,
      );
  }
  return { range: range ?? devRange ?? null, problems };
}

export function minimumNextSdk(
  imports: readonly PluginSdkInstallImport[],
  sdkPin?: string,
) {
  const next = imports.flatMap((item) => item.nextHelpers ?? []);
  const app = imports.flatMap(({ specifier, nextHelpers }) =>
    specifier.endsWith("/plugin-sdk/next/app") ? (nextHelpers ?? []) : [],
  );
  if (app.includes("sidebarFooter")) return "0.6.317";
  if (app.includes("composerCustomization") || app.includes("composerCommand"))
    return "0.6.316";
  if (app.includes("messageDirective") || app.includes("codeFenceRenderer"))
    return "0.6.315";
  if (app.includes("command") || app.includes("threadAction")) return "0.6.314";
  const serverOnlyPin =
    sdkPin &&
    /^\d+\.\d+\.\d+$/.test(sdkPin) &&
    !pluginSdkFloorAtLeast(sdkPin, "0.6.313");
  if (!serverOnlyPin && next.includes("definePlugin")) return "0.6.313";
  if (
    next.some((name) => ["defineService", "state", "observable"].includes(name))
  )
    return "0.6.311";
  if (
    next.includes("defineChannel") ||
    imports.some(
      (i) => i.entry === "app" && i.nextHelpers?.includes("realtime"),
    )
  )
    return "0.6.309";
  if (next.includes("realtime")) return "0.6.306";
  if (next.includes("machineEnvironment")) return "0.6.304";
  if (next.includes("aiServices")) return "0.6.304";
  if (next.includes("platform")) return "0.6.303";
  if (
    imports.some(({ specifier }) =>
      specifier.endsWith("/plugin-sdk/next/system"),
    )
  )
    return "0.6.302";
  if (next.includes("preferences")) return "0.6.301";
  if (
    imports.some(
      ({ entry, nextHelpers }) =>
        entry === "app" && nextHelpers?.includes("system"),
    )
  )
    return "0.6.300";
  if (next.includes("system")) return "0.6.299";
  if (next.includes("fileOpener")) return "0.6.298";
  if (
    imports.some(
      ({ entry, nextHelpers }) =>
        entry === "app" && nextHelpers?.includes("terminals"),
    )
  )
    return "0.6.297";
  if (next.includes("terminals")) return "0.6.296";
  if (next.includes("files")) return "0.6.294";
  if (next.includes("mentions")) return "0.6.293";
  if (next.includes("defineInteraction")) return "0.6.292";
  if (next.includes("interactions")) return "0.6.292";
  if (next.includes("dialogs")) return "0.6.291";
  if (next.includes("sidebar")) return "0.6.291";
  if (next.includes("workspace")) return "0.6.290";
  if (next.includes("composer")) return "0.6.289";
  if (next.includes("navigate")) return "0.6.288";
  if (
    imports.some(
      ({ entry, nextHelpers }) =>
        entry === "app" && nextHelpers?.includes("providers"),
    )
  )
    return "0.6.287";
  if (next.includes("providers")) return "0.6.285";
  if (next.includes("agents")) return "0.6.282";
  if (next.includes("projects")) return "0.6.281";
  if (next.includes("environments")) return "0.6.280";
  if (next.includes("hosts")) return "0.6.279";
  if (
    imports.some(
      ({ entry, nextHelpers }) =>
        entry === "app" && nextHelpers?.includes("threads"),
    )
  )
    return "0.6.277";
  if (next.includes("threads")) return "0.6.276";
  if (next.includes("background")) return "0.6.274";
  if (
    imports.some(({ specifier }) =>
      /\/plugin-sdk\/next\/(app|react)$/.test(specifier),
    )
  )
    return "0.6.273";
  if (!next.length) return null;
  if (
    next.some((name) =>
      [
        "legacy",
        "settings",
        "logger",
        "storage",
        "slots",
        "paths",
        "cli",
      ].includes(name),
    )
  )
    return "0.6.272";
  if (next.some((name) => name === "stream" || name === "defineClientService"))
    return "0.6.271";
  if (next.some((name) => ["defineService", "remote", "local"].includes(name)))
    return "0.6.269";
  if (next.includes("defineAppPlugin")) return "0.6.266";
  if (next.includes("defineHostPlugin")) return "0.6.265";
  if (next.includes("defineRemote")) return "0.6.264";
  return "0.6.263";
}

export async function readAuthorManifest(rootDir: string) {
  const parsed = pluginPackageJsonSchema.safeParse(
    await readPluginPackageJsonFile(join(rootDir, "package.json")),
  );
  if (!parsed.success) {
    throw new Error(
      "Invalid plugin package.json: " +
        parsed.error.issues
          .map((issue) => issue.path.join(".") + ": " + issue.message)
          .join("; "),
    );
  }
  return parsed.data;
}

export async function inspectNextContract(
  rootDir: string,
  manifest: PluginPackageJson,
  target: "local" | "distribution",
) {
  const imports = await findPluginSdkInstallImports(rootDir, manifest.bb);
  const problems: string[] = [];
  const pin = sdkDeclaration.safeParse(manifest.dependencies).data?.[sdk];
  const devPin = sdkDeclaration.safeParse(manifest.devDependencies).data?.[sdk];
  const specifier = pin ?? devPin;
  const localLink =
    target === "local" &&
    (specifier === "workspace:*" || specifier?.startsWith("file:"));
  let linkedVersion: string | undefined;
  if (localLink && minimumNextSdk(imports)) {
    const installed = await installedPluginSdkDirectory(rootDir);
    if (installed) {
      const pkg = await readPluginPackageJsonFile(
        join(installed, "package.json"),
      );
      linkedVersion = z.object({ version: z.string() }).safeParse(pkg)
        .data?.version;
    }
  }
  const minimum = minimumNextSdk(
    imports,
    localLink ? linkedVersion : specifier,
  );
  if (minimum) {
    const range = manifest.engines?.bbPluginSdk;
    if (!range || !pluginSdkFloorAtLeast(range, minimum))
      problems.push(
        `Set engines.bbPluginSdk to >=${minimum} or a higher required SDK floor.`,
      );
    if (localLink) {
      if (!linkedVersion || !pluginSdkFloorAtLeast(linkedVersion, minimum))
        problems.push(
          `Local SDK is ${linkedVersion ?? "not installed"}; install ${sdk} >=${minimum}.`,
        );
    } else if (
      !pin ||
      !pluginSdkFloorAtLeast(pin, minimum) ||
      devPin !== undefined
    )
      problems.push(
        `Declare ${sdk} >=${minimum} in dependencies only; Git builds omit devDependencies. Run bb plugin types and reinstall.`,
      );
  }
  const plugin = await inspectPluginPackage(rootDir, manifest, target);
  problems.push(...plugin.problems);
  return {
    pluginPackage: plugin.range,
    imports,
    minimum,
    problems,
    hasRuntimeSdk: Boolean(linkedVersion || pin),
    linkedVersion,
  };
}

export async function diagnosePlugin(rootDir: string) {
  const manifest = await readAuthorManifest(rootDir);
  const {
    imports,
    minimum,
    problems,
    hasRuntimeSdk,
    linkedVersion,
    pluginPackage,
  } = await inspectNextContract(rootDir, manifest, "local");
  const layout = await resolvePluginSdkLayout(rootDir);
  const entries = [];
  for (const entry of ["server", "app", "host"] as const) {
    const file = manifest.bb[entry];
    if (file === undefined) continue;
    try {
      const label = "bb." + entry;
      await resolveManifestAssetFile(
        rootDir,
        resolveManifestPath(rootDir, file, label),
        label,
      );
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
    entries.push({
      entry,
      file,
      imports: imports.filter((item) => item.entry === entry),
    });
  }
  if (layout.kind === "vendored")
    problems.push("Vendored SDK declarations: run bb plugin migrate first.");
  if (!minimum && imports.length && !hasRuntimeSdk)
    problems.push(
      `Runtime SDK imports require ${sdk} in dependencies. Run bb plugin types and reinstall.`,
    );
  return {
    ok: problems.length === 0,
    pluginPackage,
    pluginApiVersion: PLUGIN_API_VERSION,
    sdkVersion: PLUGIN_SDK_VERSION,
    layout: layout.kind,
    pin: layout.pin,
    linkedVersion: linkedVersion ?? null,
    minimumNextSdk: minimum,
    entries,
    problems,
  };
}
