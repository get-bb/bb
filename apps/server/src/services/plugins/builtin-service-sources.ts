import type { DbConnection } from "@bb/db";
import { jsonValueSchema } from "@bb/domain";
import type { PluginServiceContract } from "@bb/domain/plugin-service-contract";
import { z } from "zod";
import { createPluginKv } from "./plugin-kv.js";
import { reservedServerRoots } from "./server-service-artifact.js";
import {
  readServiceEntry,
  type ServiceCaller,
  type ServiceSource,
} from "@bb/plugin-runtime";

export const storageKv: PluginServiceContract = {
  id: "storage/kv",
  runtime: "server",
  version: "1.0.0",
  members: {
    get: { kind: "local", schema: {} },
    set: { kind: "local", schema: {} },
    delete: { kind: "local", schema: {} },
    list: { kind: "local", schema: {} },
  },
};

export function builtinStorage(db: DbConnection): ServiceSource {
  function storage(caller: ServiceCaller, write = false) {
    if ("userId" in caller) throw Error("Storage requires a plugin caller");
    if (write && !caller.committed)
      throw Error("Storage writes require a committed service");
    return createPluginKv(db, caller.pluginId, () =>
      caller.signal.throwIfAborted(),
    );
  }
  const key = z.string();
  return {
    ...readServiceEntry(
      {
        format: 1,
        provides: [storageKv],
        inject: [],
        optional: [],
      },
      {
        runtime: "server",
        pluginId: "@bb/storage",
        coreNames: reservedServerRoots,
        allowedCore: new Set([storageKv.id]),
      },
    ),
    apply(scope) {
      scope.provide(storageKv.id, {
        get: (caller, id) => storage(caller).get(key.parse(id)),
        set: (caller, id, value) =>
          storage(caller, true).set(
            key.parse(id),
            jsonValueSchema.parse(value),
          ),
        delete: (caller, id) => storage(caller, true).delete(key.parse(id)),
        list: (caller, prefix) =>
          storage(caller).list(key.optional().parse(prefix)),
      });
    },
  };
}
