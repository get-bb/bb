import { describeService } from "@get-bb/plugin";
import { Cli, type CliRegistration } from "@get-bb/plugin/cli";
import type { PluginCli } from "@get-bb/plugin-sdk";
import { StorageKv } from "@get-bb/plugin/storage";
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

export const storageKv: PluginServiceContract = describeService(StorageKv);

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

export function builtinCli() {
  const drafts = new Map<string, PluginCli>();
  const source: ServiceSource = {
    ...readServiceEntry(
      { format: 1, provides: [describeService(Cli)], inject: [], optional: [] },
      {
        runtime: "server",
        pluginId: "@bb/cli",
        coreNames: reservedServerRoots,
        allowedCore: new Set([Cli.id]),
      },
    ),
    apply(scope) {
      scope.provide(Cli.id, {
        register(caller, ...args) {
          if ("userId" in caller || caller.committed)
            throw Error("Register CLI commands during activation");
          const cli = drafts.get(caller.pluginId);
          if (!cli) throw Error("No active CLI registration");
          if (args.length !== 1) throw Error("Expected one CLI registration");
          cli.register(args[0] as CliRegistration);
        },
      });
    },
  };
  return {
    source,
    async stage(id: string, cli: PluginCli, apply: () => Promise<void>) {
      if (drafts.has(id)) throw Error("Already preparing CLI for " + id);
      drafts.set(id, cli);
      try {
        await apply();
      } finally {
        drafts.delete(id);
      }
    },
  };
}
