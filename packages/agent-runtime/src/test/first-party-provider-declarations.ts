import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pluginManifestIcons, pluginPackageJsonSchema } from "@bb/domain";
import type { BbPluginApi, PluginSettingValue } from "@get-bb/plugin-sdk";
import type { NormalizedPluginProviderDeclaration } from "@get-bb/plugin-sdk/internal/host-policy";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";

export function firstPartyPluginRootDir(pluginId: string): string {
  return fileURLToPath(
    new URL(`../../../../plugins/${pluginId}`, import.meta.url),
  );
}

async function declaredIconNames(pluginId: string): Promise<string[]> {
  const manifest = pluginPackageJsonSchema.parse(
    JSON.parse(
      await readFile(
        path.join(firstPartyPluginRootDir(pluginId), "package.json"),
        "utf8",
      ),
    ),
  );
  return Object.keys(pluginManifestIcons(manifest.bb).icons);
}

type V1Factory = (bb: BbPluginApi) => void | Promise<void>;
type Plugin = Parameters<typeof startPlugin>[0];

function isPlugin(entry: unknown): entry is Plugin {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "apiVersion" in entry &&
    entry.apiVersion === "plugin.1"
  );
}
function v1Factory(pluginId: string, entry: unknown): V1Factory {
  if (typeof entry !== "function")
    throw new Error(`${pluginId} has no default plugin export`);
  return entry as V1Factory;
}

export interface CaptureFirstPartyProviderDeclarationsOptions {
  settings?: Record<string, PluginSettingValue>;
}

export async function captureFirstPartyProviderDeclarations(
  pluginId: string,
  options: CaptureFirstPartyProviderDeclarationsOptions = {},
): Promise<NormalizedPluginProviderDeclaration[]> {
  const moduleUrl = new URL(
    `../../../../plugins/${pluginId}/server.ts`,
    import.meta.url,
  ).href;
  const loaded: unknown = await import(/* @vite-ignore */ moduleUrl);
  const entry = (loaded as { default?: unknown }).default;
  const host = createFakePluginHost({
    pluginId,
    dataDir: firstPartyPluginRootDir("__no-such-data-dir__"),
    experimental_declaredIconNames: await declaredIconNames(pluginId),
    ...(options.settings === undefined ? {} : { settings: options.settings }),
  });
  try {
    if (isPlugin(entry)) await startPlugin(entry, { bb: host.bb });
    else await v1Factory(pluginId, entry)(host.bb);
    const captured = [...host.harness.registrations.providerRegistrations];
    if (captured.length === 0) {
      throw new Error(`${pluginId} registered no provider declaration`);
    }
    return captured;
  } finally {
    await host.harness.dispose();
  }
}
