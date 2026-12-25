import {
  boundedBytes,
  catalogSchema,
  chatMetadata,
  maxCatalogBytes,
  piVersion,
  type Catalog,
} from "@bb/model-catalog";
import { unpackTar } from "modern-tar";
import { z } from "zod";
import type { ModelEdits } from "./extra-models";

const registry = "https://registry.npmjs.org/@earendil-works";
const manifestSchema = z.object({
  name: z.literal("@earendil-works/pi-ai"),
  version: piVersion,
  dist: z.object({ integrity: z.string().regex(/^sha512-[\w+/]{86}==$/u) }),
});
const file = z.record(
  z.string(),
  z.record(z.string(), z.looseObject({ type: z.string() })),
);
const route = z.object({
  provider: z.string(),
  api: z.string(),
  baseUrl: z.string(),
  headers: z.unknown().optional(),
  compat: z.unknown().optional(),
  inputLimits: z.unknown().optional(),
  promptCache: z.unknown().optional(),
});

export function generateCatalog(
  version: string,
  files: unknown[],
  edits: ModelEdits,
): Catalog {
  const profiles = new Map<string, Catalog["groups"][number]>();
  for (const data of files) {
    for (const entries of Object.values(file.parse(data))) {
      for (const entry of Object.values(entries)) {
        if (entry.type !== "chat") continue;
        const profile = route.parse(entry);
        const key = JSON.stringify(profile);
        const group = profiles.get(key) ?? {
          provider: profile.provider,
          api: profile.api,
          models: [],
        };
        group.models.push(chatMetadata.parse(entry));
        profiles.set(key, group);
      }
    }
  }
  const groups = [...profiles.values()];
  const find = (provider: string, id: string) =>
    groups.find(
      (g) => g.provider === provider && g.models.some((m) => m.id === id),
    );
  for (const { provider, extends: parent, ...fields } of edits.extraModels) {
    if (find(provider, fields.id)) continue;
    const group = find(provider, parent);
    const base = group?.models.find((m) => m.id === parent);
    if (!group || !base)
      throw new Error("Unknown model template: " + provider + "/" + parent);
    group.models.push({ ...base, ...fields });
  }
  for (const { provider, id, changes } of edits.overrides) {
    const target = find(provider, id)?.models.find((m) => m.id === id);
    if (!target)
      throw new Error("Unknown model override: " + provider + "/" + id);
    Object.assign(target, changes);
  }
  return catalogSchema.parse({
    version: 1,
    piVersion: version,
    groups,
    disabled: edits.disabledModels,
  });
}

export async function latestCatalog(
  previous: string | undefined,
  edits: ModelEdits,
  request = fetch,
) {
  const options = {
    signal: AbortSignal.timeout(15_000),
    redirect: "manual" as const,
  };
  const decoder = new TextDecoder();
  const raw = await boundedBytes(
    await request(registry + "%2fpi-ai/latest", options),
    256 * 1024,
  );
  const { version, dist } = manifestSchema.parse(
    JSON.parse(decoder.decode(raw)),
  );
  if (version === previous) return null;
  const bytes = await boundedBytes(
    await request(registry + "/pi-ai/-/pi-ai-" + version + ".tgz", options),
    8 * 1024 * 1024,
  );
  const digest = await crypto.subtle.digest("SHA-512", bytes);
  if (
    "sha512-" + btoa(String.fromCharCode(...new Uint8Array(digest))) !==
    dist.integrity
  ) {
    throw new Error("Pi archive integrity mismatch");
  }
  const stream = new Response(bytes).body!.pipeThrough(
    new DecompressionStream("gzip"),
  );
  const tar = await boundedBytes(new Response(stream), 24 * 1024 * 1024);
  const entries = await unpackTar(tar, {
    filter: (header) =>
      /^package\/dist\/providers\/data\/[\w-]+\.json$/u.test(header.name),
  });
  const catalog = generateCatalog(
    version,
    entries.map(({ data }) => JSON.parse(decoder.decode(data))),
    edits,
  );
  for (const provider of ["anthropic", "openai", "openai-codex", "google"]) {
    if (!catalog.groups.some((group) => group.provider === provider))
      throw new Error("Missing Pi provider: " + provider);
  }
  const body = JSON.stringify(catalog);
  if (new TextEncoder().encode(body).length > maxCatalogBytes)
    throw new Error("Pi catalog too large");
  return { version, body };
}
