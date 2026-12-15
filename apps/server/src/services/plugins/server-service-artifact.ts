import { isDeepStrictEqual } from "node:util";
import { derivePluginId } from "@bb/domain";
import {
  type PluginServiceManifest,
  pluginServiceManifestSchema,
} from "@bb/domain/plugin-service-contract";
import { z } from "zod";
import { validatePluginArtifactMeta } from "./app-bundle.js";
import {
  readServiceEntry,
  type ServiceEntry,
  type ServiceOrigin,
} from "./service-contracts.js";

const serverMetadata = z.object({
  artifactFormatVersion: z.literal(1),
  serviceManifest: z.unknown(),
});

export function readServerServiceArtifact(
  raw: string,
  install: Omit<ServiceOrigin, "runtime"> & {
    packageName: string;
    pluginVersion: string;
  },
): ServiceEntry {
  const problem = validatePluginArtifactMeta({
    artifact: "server",
    raw,
    pluginId: derivePluginId(install.packageName),
    pluginVersion: install.pluginVersion,
  });
  if (problem !== null) throw new Error(problem);
  const metadata = serverMetadata.parse(JSON.parse(raw));
  return readServiceEntry(metadata.serviceManifest, {
    ...install,
    runtime: "server",
  });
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
