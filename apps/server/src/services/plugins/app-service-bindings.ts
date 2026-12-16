import { randomUUID } from "node:crypto";
import { jsonValueSchema } from "@bb/domain";
import type {
  AppCatalog,
  AppRequest,
  AppUpdate,
} from "@bb/domain/plugin-app-services";
import type { ServiceGraph, AppBinding } from "@bb/plugin-runtime";
import type { LoadedPlugin } from "./plugin-service-internal.js";
import type { PluginAppBundleSnapshot } from "./app-bundle.js";

type Watch = Extract<AppRequest, { kind: "watch" }>["targets"][number];
type Handle = {
  key: string;
  app: LoadedPlugin;
  userId: string;
  binding: AppBinding;
};

function watch(
  targets: Watch[],
  lookup: (key: string) => AppBinding,
  signal: AbortSignal,
) {
  const releases: (() => void)[] = [];
  const encoder = new TextEncoder();
  const release = () => {
    for (const stop of releases.splice(0)) stop();
  };
  const streams = targets.map((target) => ({
    target,
    binding: lookup(target.binding),
  }));
  const lifetime = AbortSignal.any([
    signal,
    ...streams.map(({ binding }) => binding.signal),
  ]);
  lifetime.throwIfAborted();
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const close = () => {
          release();
          controller.close();
        };
        const send = (update: AppUpdate) => {
          if ((controller.desiredSize ?? 0) <= 0) return close();
          controller.enqueue(encoder.encode(JSON.stringify(update) + "\n"));
        };
        try {
          for (const { target, binding } of streams) {
            releases.push(
              binding.watch(
                target.member,
                (value) => {
                  try {
                    send({
                      kind: "update",
                      binding: target.binding,
                      member: target.member,
                      ...(target.query ? { key: target.query.key } : {}),
                      ...(value === undefined
                        ? {}
                        : { value: jsonValueSchema.parse(value) }),
                    });
                  } catch {
                    close();
                  }
                },
                target.query?.args,
              ),
            );
          }
          lifetime.addEventListener("abort", close, { once: true });
          releases.push(() => lifetime.removeEventListener("abort", close));
          send({ kind: "ready" });
        } catch (error) {
          release();
          throw error;
        }
      },
      cancel: release,
    },
    { highWaterMark: 256 },
  );
}

export function appServiceBindings(
  graph: ServiceGraph,
  loaded: ReadonlyMap<string, LoadedPlugin>,
  bundles: ReadonlyMap<string, PluginAppBundleSnapshot>,
) {
  const byKey = new Map<string, Handle>();
  const byApp = new WeakMap<LoadedPlugin, Map<string, Handle>>();

  function describe(userId: string) {
    const catalog: AppCatalog = [];
    for (const [pluginId, app] of loaded) {
      const snapshot = bundles.get(pluginId);
      const declaration = snapshot?.serviceApp;
      const hash = snapshot?.state.bundle?.hash;
      if (!declaration || !hash || app.stopping.signal.aborted) continue;
      const cache = byApp.get(app) ?? new Map<string, Handle>();
      byApp.set(app, cache);
      const manifest = declaration.serviceManifest;
      const servers: AppCatalog[number]["servers"] = [];
      for (const { contract } of [...manifest.inject, ...manifest.optional]) {
        if (contract.runtime !== "server") continue;
        const identity = JSON.stringify([userId, contract.id]);
        let handle = cache.get(identity);
        if (!handle) {
          const binding = graph.bindApp(
            { pluginId, manifest },
            contract.id,
            app.stopping.signal,
          );
          if (!binding) continue;
          const key = randomUUID();
          handle = { key, app, userId, binding };
          byKey.set(key, handle);
          cache.set(identity, handle);
          binding.signal.addEventListener(
            "abort",
            () => {
              byKey.delete(key);
              cache.delete(identity);
            },
            { once: true },
          );
        }
        const { key, binding } = handle;
        servers.push({
          binding: key,
          providerId: binding.providerId,
          contract: binding.contract,
          ...(binding.producers.length ? { producers: binding.producers } : {}),
        });
      }
      catalog.push({ pluginId, hash, declaration, servers });
    }
    return catalog;
  }
  return async (request: AppRequest, userId: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const lookup = (key: string) => {
      const handle = byKey.get(key);
      if (
        !handle ||
        handle.userId !== userId ||
        loaded.get(handle.app.pluginId) !== handle.app ||
        handle.binding.signal.aborted
      )
        throw Error("Stale app service binding");
      return handle.binding;
    };
    const call = async (
      { binding, member, args }: Watch & { args: unknown[] },
      kind: "method" | "state",
    ) => {
      const data = await lookup(binding).call(member, kind, args, signal);
      lookup(binding);
      return jsonValueSchema.parse(data);
    };
    switch (request.kind) {
      case "describe":
        return describe(userId);
      case "method":
        return { result: await call(request, "method") };
      case "state": {
        if (
          new Set(request.reads.map((r) => r.key)).size !== request.reads.length
        )
          throw Error("Duplicate read key");
        for (const read of request.reads) lookup(read.binding);
        const replies = await Promise.all(
          request.reads.map(async (read) => {
            try {
              return { key: read.key, data: await call(read, "state") };
            } catch (error) {
              return {
                key: read.key,
                error: error instanceof Error ? error.message : String(error),
              };
            }
          }),
        );
        for (const read of request.reads) lookup(read.binding);
        return replies;
      }
      case "watch": {
        if (
          new Set(
            request.targets.map((t) =>
              JSON.stringify([t.binding, t.member, t.query?.key]),
            ),
          ).size !== request.targets.length
        )
          throw Error("Duplicate service watch");
        return watch(request.targets, lookup, signal);
      }
    }
  };
}
export type AppServiceHandler = ReturnType<typeof appServiceBindings>;
