import {
  SERVICE_API_VERSION,
  type PluginServiceManifest,
} from "@bb/domain/plugin-service-contract";
import {
  derivePluginId,
  PLUGIN_SDK_MAJOR,
  PLUGIN_SDK_VERSION,
} from "@bb/domain";

export function createPluginArtifactMeta(
  args: {
    packageName: string;
    pluginVersion: string;
    bbVersion: string;
  },
  declaration?: { serviceManifest: PluginServiceManifest; v1Owner?: true },
) {
  return {
    sdkMajor: PLUGIN_SDK_MAJOR,
    sdkVersion: PLUGIN_SDK_VERSION,
    artifactFormatVersion: 1,
    ...(declaration
      ? { serviceApiVersion: SERVICE_API_VERSION, ...declaration }
      : {}),
    pluginId: derivePluginId(args.packageName),
    pluginVersion: args.pluginVersion,
    builtWith: {
      bbVersion: args.bbVersion,
      pluginSdkVersion: PLUGIN_SDK_VERSION,
    },
  } as const;
}
