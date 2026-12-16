import { declaresServices } from "./service-generation.js";
import { resolve } from "node:path";
import {
  derivePluginId,
  PLUGIN_SDK_MAJOR,
  PLUGIN_SDK_VERSION,
} from "@bb/domain";
import {
  appServiceDeclarationSchema,
  type AppServiceDeclaration,
} from "@bb/domain/plugin-service-contract";
import { readServiceEntry } from "@bb/plugin-runtime";
import {
  readAppMetadata,
  validatePluginArtifactMeta,
  parsePluginAppBundleMeta,
} from "./app-bundle.js";
import type { PluginManifest } from "./manifest.js";
import { reservedServerRoots } from "./server-service-artifact.js";

export interface AppServiceArtifact {
  raw: string;
  declaration: AppServiceDeclaration;
}

export async function readAppServiceArtifact(
  rootDir: string,
  manifest: PluginManifest,
  pluginId: string,
): Promise<AppServiceArtifact | undefined> {
  if (manifest.appEntry !== resolve(rootDir, "dist", "app.js")) return;
  let raw: string;
  try {
    raw = await readAppMetadata(rootDir);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
  if (!declaresServices(raw, "app")) return;
  const problem = validatePluginArtifactMeta({
    artifact: "app",
    raw,
    pluginId: derivePluginId(manifest.packageName),
    pluginVersion: manifest.version,
  });
  if (problem !== null) throw Error(problem);
  const meta = parsePluginAppBundleMeta(raw);
  if (
    !meta?.artifactFormatVersion ||
    (PLUGIN_SDK_MAJOR === 0 && meta.sdkVersion !== PLUGIN_SDK_VERSION)
  )
    throw Error("Incompatible app service metadata; rebuild the artifact");
  const declaration = appServiceDeclarationSchema.parse(JSON.parse(raw));
  readServiceEntry(declaration.serviceManifest, {
    pluginId,
    runtime: "app",
    coreNames: reservedServerRoots,
  });
  return { raw, declaration };
}
