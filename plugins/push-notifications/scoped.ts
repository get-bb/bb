import type { Client, Storage } from "@get-bb/plugin";

export interface KeyValues {
  kv: Pick<Client<typeof Storage>["kv"], "get" | "set" | "delete" | "list">;
}

const PERSON_KEY_PREFIX = "person:";

/** What the plugin keeps for one person, apart from the owner's. */
export function storageOf(storage: KeyValues, personId: string): KeyValues {
  const prefix = `${PERSON_KEY_PREFIX}${personId}:`;
  const { kv } = storage;
  return {
    kv: {
      get: (key) => kv.get(prefix + key),
      set: (key, value) => kv.set(prefix + key, value),
      delete: (key) => kv.delete(prefix + key),
      list: async (start = "") =>
        (await kv.list(prefix + start)).map((key) => key.slice(prefix.length)),
    },
  };
}
