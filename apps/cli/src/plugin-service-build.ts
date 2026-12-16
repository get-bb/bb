import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginPackageJson } from "@bb/domain";
import {
  appServiceDeclarationSchema,
  machineServiceManifestSchema,
  pluginServiceManifestSchema,
} from "@bb/domain/plugin-service-contract";
import { copyPluginRuntime } from "@bb/plugin-build";
import { z } from "zod";

const declarations = z.strictObject({
  server: pluginServiceManifestSchema.refine(
    (manifest) =>
      manifest.provides.every((offer) => offer.runtime === "server"),
    "Only server services can be provided by the server entry",
  ),
  app: pluginServiceManifestSchema.optional(),
  host: machineServiceManifestSchema.optional(),
});

export async function readServiceDeclarations(
  rootDir: string,
  pkg: PluginPackageJson,
) {
  const path = join(rootDir, "services.json");
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw Error(
      "Expected valid services.json at " +
        path +
        ". Run the starter's npm run declarations first.",
    );
  }
  const result = declarations.parse(value);
  for (const entry of ["app", "host"] as const) {
    if ((pkg.bb[entry] === undefined) !== (result[entry] === undefined))
      throw Error("services.json must match package.json for bb." + entry);
  }
  if (result.app)
    appServiceDeclarationSchema.parse({ serviceManifest: result.app });
  return result;
}

export async function stageServicePackage(rootDir: string, name: string) {
  const output = join(rootDir, ".bb-preview");
  const owner = join(output, ".generated");
  const created = await mkdir(output, { recursive: true });
  if (!(await lstat(output)).isDirectory())
    throw Error("Expected .bb-preview to be a directory, not a link.");
  if (created) await writeFile(owner, name, { flag: "wx" });
  else if ((await readFile(owner, "utf8").catch(() => null)) !== name)
    throw Error("Refusing to replace an unrelated .bb-preview directory.");
  const targetDir = join(output, "package");
  await copyPluginRuntime({ sourceRoot: rootDir, targetDir });
  return join(targetDir, "package.json");
}
