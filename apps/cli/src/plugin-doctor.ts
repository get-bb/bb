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
  readPluginPackageJsonFile,
  resolveManifestAssetFile,
  resolveManifestPath,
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

export async function inspectPluginPackage(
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

export async function diagnosePlugin(rootDir: string) {
  const manifest = await readAuthorManifest(rootDir);
  const { range, problems } = await inspectPluginPackage(
    rootDir,
    manifest,
    "local",
  );
  const imports = await findPluginSdkInstallImports(rootDir, manifest.bb);
  const pin = sdkDeclaration.safeParse(manifest.dependencies).data?.[sdk];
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
  if (imports.length && !pin)
    problems.push(
      `Runtime SDK imports require ${sdk} in dependencies. Run bb plugin types and reinstall.`,
    );
  return {
    ok: problems.length === 0,
    pluginPackage: range,
    pluginApiVersion: PLUGIN_API_VERSION,
    sdkVersion: PLUGIN_SDK_VERSION,
    layout: layout.kind,
    pin: layout.pin,
    entries,
    problems,
  };
}
