import type { AppCatalog } from "@bb/domain/plugin-app-services";
import type { PluginServiceRequirement } from "@bb/domain/plugin-service-contract";
import {
  readServiceEntry,
  serviceIncompatibility,
  type ServiceActivation,
  type ServiceSource,
  type ServiceCaller,
} from "@bb/plugin-runtime";
import type { AppServiceClient } from "./app-service-client";

type Installed = AppCatalog[number];
type Remote = Installed["servers"][number];
type Reader = Pick<ServiceActivation, "get" | "on">;

function project(
  client: AppServiceClient,
  pluginId: string,
  id: string,
  remote: Remote,
): ServiceSource {
  const { contract, binding } = remote;
  const { manifest } = readServiceEntry(
    { format: 1, inject: [], optional: [], provides: [contract] },
    { pluginId: id, runtime: "server", coreNames: new Set() },
  );
  const check = (caller?: string) => {
    if (caller !== pluginId) throw Error("Wrong projected caller");
  };
  return {
    pluginId: id,
    manifest: { ...manifest, provides: [{ ...contract, id }] },
    watch(caller, service, name, kind, receive, args) {
      check(caller);
      if (service !== id) throw Error("Wrong projected service");
      return client.watch(
        binding,
        name,
        kind,
        receive,
        kind === "event" || remote.producers?.includes(name) ? args : undefined,
      );
    },
    apply(scope) {
      const methods = Object.entries(contract.members).flatMap(
        ([name, { kind }]) => {
          if (kind !== "method" && kind !== "state" && kind !== "local")
            return [];
          return [
            [
              name,
              (caller: ServiceCaller, ...args: unknown[]) => {
                check(caller.pluginId);
                if (kind === "local")
                  throw Error("Local services cannot cross runtimes");
                if (kind === "method" && !caller.committed)
                  throw Error("App commands require an active caller");
                return client.call(binding, name, kind, args, caller.signal);
              },
            ] as const,
          ];
        },
      );
      scope.provide(id, Object.fromEntries(methods));
    },
  };
}

export function projectAppServices(
  client: AppServiceClient,
  app: ServiceSource,
  servers: Installed["servers"],
) {
  const { manifest, pluginId } = app;
  const ids = new Map<string, string>();
  const remotes = new Map(servers.map((item) => [item.contract.id, item]));
  if (remotes.size !== servers.length) throw Error("Duplicate app binding");
  const providers: { source: ServiceSource; identity: string }[] = [];
  const bind = (request: PluginServiceRequirement) => {
    const { contract } = request;
    if (contract.runtime !== "server") return request;
    const id = "@server/" + JSON.stringify([pluginId, contract.id]);
    ids.set(contract.id, id);
    const remote = remotes.get(contract.id);
    if (remote) {
      const failure = serviceIncompatibility(request, remote.contract);
      if (failure) throw Error(failure);
      providers.push({
        source: project(client, pluginId, id, remote),
        identity: remote.binding,
      });
      remotes.delete(contract.id);
    }
    return { ...request, contract: { ...contract, id } };
  };
  const inject = manifest.inject.map(bind);
  const optional = manifest.optional.map(bind);
  if (remotes.size) throw Error("Undeclared app binding");
  const resolve = (id: string) => ids.get(id) ?? id;
  const reader = (scope: Reader): Reader => ({
    get: (id, signal) => scope.get(resolve(id), signal),
    on: (id, name, fn, args) => scope.on(resolve(id), name, fn, args),
  });
  const source: ServiceSource = {
    ...app,
    manifest: { ...manifest, inject, optional },
    apply(scope) {
      return app.apply({
        ...scope,
        ...reader(scope),
        follow(keys, start) {
          scope.follow(keys.map(resolve), (child) =>
            start({ ...child, ...reader(child) }),
          );
        },
      });
    },
  };
  return { source, providers };
}
