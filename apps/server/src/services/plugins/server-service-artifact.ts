import { isDeepStrictEqual } from "node:util";
import { derivePluginId } from "@bb/domain";
import {
  type PluginServiceManifest,
  pluginServiceManifestSchema,
  serverServiceDeclarationSchema,
} from "@bb/domain/plugin-service-contract";
import { z } from "zod";
import {
  type ServiceActivation,
  type ServiceSource,
  readServiceEntry,
  type ServiceEntry,
  type ServiceOrigin,
} from "@bb/plugin-runtime";
import { validatePluginArtifactMeta } from "./app-bundle.js";

export const reservedServerRoots: ReadonlySet<string> = new Set([
  "threads",
  "storage",
  "projects",
  "environments",
  "hosts",
  "machines",
  "providers",
  "ai-services",
  "skills",
  "terminals",
  "interactions",
  "remote-access",
  "settings",
  "system",
  "system-settings",
  "system-health",
]);

export function hasServiceManifest(raw: string) {
  try {
    const value: unknown = JSON.parse(raw);
    return (
      value !== null &&
      typeof value === "object" &&
      (Object.hasOwn(value, "serviceManifest") ||
        Object.hasOwn(value, "v1Owner"))
    );
  } catch {
    return false;
  }
}

export function installedServiceEntry(
  raw: string,
  pluginId: string,
  packageName: string,
  pluginVersion: string,
) {
  if (!hasServiceManifest(raw)) return;
  return readServerServiceArtifact(raw, {
    pluginId,
    packageName,
    pluginVersion,
    coreNames: reservedServerRoots,
  });
}

const serverMetadata = z
  .object({ artifactFormatVersion: z.literal(1) })
  .and(serverServiceDeclarationSchema);

export function readServerServiceArtifact(
  raw: string,
  install: Omit<ServiceOrigin, "runtime"> & {
    packageName: string;
    pluginVersion: string;
  },
): ServiceEntry & { v1Owner?: true } {
  const problem = validatePluginArtifactMeta({
    artifact: "server",
    raw,
    pluginId: derivePluginId(install.packageName),
    pluginVersion: install.pluginVersion,
  });
  if (problem !== null) throw new Error(problem);
  const metadata = serverMetadata.parse(JSON.parse(raw));
  const entry = readServiceEntry(metadata.serviceManifest, {
    ...install,
    runtime: "server",
  });
  return metadata.v1Owner ? { ...entry, v1Owner: true } : entry;
}

export function verifyServiceExport(
  entry: ServiceEntry,
  declarations: unknown,
): asserts declarations is PluginServiceManifest {
  const actual = pluginServiceManifestSchema.parse(declarations);
  if (!isDeepStrictEqual(entry.manifest, actual))
    throw new Error(
      `Service declarations differ from the built manifest for ${entry.pluginId}`,
    );
}

const definition = z.object({
  services: z.unknown(),
  apply: z.custom<(scope: ServiceActivation) => unknown>(
    (value) => typeof value === "function",
  ),
});

export function serverServiceSource(
  entry: ServiceEntry,
  load: (signal: AbortSignal) => Promise<unknown>,
): ServiceSource {
  return {
    ...entry,
    async apply(scope) {
      const module = await load(scope.signal);
      scope.signal.throwIfAborted();
      const loaded = definition.parse(
        module && typeof module === "object" && "default" in module
          ? module.default
          : module,
      );
      verifyServiceExport(entry, loaded.services);
      await loaded.apply(scope);
    },
  };
}
