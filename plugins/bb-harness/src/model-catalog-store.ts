import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelsStore, ModelsStoreEntry } from "@earendil-works/pi-ai";

export const MODEL_CATALOGS_FILE_NAME = "model-catalogs.json";

type Catalogs = Record<string, ModelsStoreEntry>;

function isCatalogs(value: unknown): value is Catalogs {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every(
    (entry: unknown) =>
      typeof entry === "object" &&
      entry !== null &&
      "models" in entry &&
      Array.isArray(entry.models),
  );
}

export function createModelCatalogStore(directory: string): ModelsStore {
  const path = join(directory, MODEL_CATALOGS_FILE_NAME);
  let cached: Catalogs | undefined;

  function load(): Catalogs {
    if (cached !== undefined) {
      return cached;
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      cached = isCatalogs(parsed) ? parsed : {};
    } catch {
      cached = {};
    }
    return cached;
  }

  function save(catalogs: Catalogs): void {
    cached = catalogs;
    mkdirSync(directory, { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(catalogs)}\n`, { mode: 0o600 });
    renameSync(temporary, path);
  }

  return {
    read: async (providerId) => {
      const entry = load()[providerId];
      return entry === undefined ? undefined : structuredClone(entry);
    },
    write: async (providerId, entry) => {
      save({ ...load(), [providerId]: structuredClone(entry) });
    },
    delete: async (providerId) => {
      const { [providerId]: _gone, ...rest } = load();
      save(rest);
    },
  };
}
