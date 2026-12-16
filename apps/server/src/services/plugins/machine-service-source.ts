import { serviceGeneration } from "./service-generation.js";
import {
  machineServiceManifestSchema,
  sameServiceData,
} from "@bb/domain/plugin-service-contract";
import { jsonValueSchema } from "@bb/domain";
import {
  readServiceEntry,
  type ServiceSource,
  type ServiceCaller,
} from "@bb/plugin-runtime";
import {
  machineSignature,
  machineMethod,
  machineExitMember,
  machineRequest,
} from "@get-bb/plugin/internal/machine";
import { z } from "zod";
import { PLUGIN_HOST_CALL_MAX_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import { reservedServerRoots } from "./server-service-artifact.js";
import type { PluginHostArtifactRegistry } from "./plugin-host-artifact-registry.js";
import type {
  PluginServiceDeps,
  PluginHostArtifactSnapshot,
} from "./plugin-service-internal.js";

const optionsSchema = z
  .strictObject({
    timeoutMs: z
      .number()
      .int()
      .positive()
      .max(PLUGIN_HOST_CALL_MAX_TIMEOUT_MS)
      .optional(),
    signal: z.instanceof(AbortSignal).optional(),
  })
  .optional();

const exitMember = machineExitMember();

export function readMachineServices(metadata: unknown, pluginId: string) {
  if (!serviceGeneration(metadata, "host")) return;
  const { serviceManifest } = z
    .object({
      artifactFormatVersion: z.literal(1),
      serviceManifest: machineServiceManifestSchema,
    })
    .parse(metadata);
  for (const service of serviceManifest.provides) {
    const exited = service.members.exited;
    if (exited?.kind === "event" && !sameServiceData(exited, exitMember))
      throw Error("Invalid machine exit declaration: " + service.id);
  }
  return readServiceEntry(serviceManifest, {
    pluginId,
    runtime: "host",
    coreNames: reservedServerRoots,
  }).manifest;
}

function failure(hostId: string, error: unknown) {
  const code = error instanceof ApiError ? error.body.code : undefined;
  const reason =
    code === "host_unavailable"
      ? "offline"
      : code === "command_timeout" || code === "host_plugin_timeout"
        ? "timeout"
        : code === "host_plugin_worker_exited"
          ? "worker_exit"
          : "failed";
  const detail = error instanceof Error ? error.message : String(error);
  return Object.assign(
    Error("Machine " + hostId + " " + reason + ": " + detail, { cause: error }),
    { code: reason, hostId },
  );
}

export async function withMachineServices(
  server: ServiceSource,
  worker: PluginHostArtifactSnapshot["machineServices"],
  artifacts: PluginHostArtifactRegistry,
  deps: Pick<PluginServiceDeps, "callPluginHost" | "hub">,
  onExit?: (
    id: string,
    handler: (hostId: string) => Promise<void>,
  ) => () => void,
  onSignal?: (
    id: string,
    signal: string,
    notify: (event: { hostId: string; payload: unknown }) => Promise<void>,
  ) => () => void,
): Promise<ServiceSource> {
  if (!worker) return server;
  const { pluginId, manifest } = server;
  if (
    worker.provides.some((machine) =>
      manifest.provides.some((service) => service.id === machine.id),
    )
  )
    throw Error("Conflicting machine and server service names");
  const signature = await machineSignature(worker);
  function operation(id: string, name: string) {
    const method = machineMethod(id, name);
    const contract = {
      [method]: { input: machineRequest, output: jsonValueSchema },
    };
    return async (
      caller: ServiceCaller,
      hostId: unknown,
      args: unknown,
      options: unknown,
    ) => {
      if (!caller.committed || !caller.pluginId)
        throw Error("Machine calls require an active plugin");
      if (typeof hostId !== "string" || !hostId.trim())
        throw Error("Expected a host ID");
      const { timeoutMs, signal: request } = optionsSchema.parse(options) ?? {};
      const signal = request
        ? AbortSignal.any([caller.signal, request])
        : caller.signal;
      signal.throwIfAborted();
      const artifact = artifacts.get(pluginId);
      if (!artifact || artifact.machineServices !== worker)
        throw Error("Machine provider changed: " + pluginId);
      if (!deps.callPluginHost) throw Error("Machine transport is unavailable");
      const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);
      if (!sessionId)
        throw failure(
          hostId,
          new ApiError(502, "host_unavailable", "Host is not connected"),
        );
      try {
        const value = await deps.callPluginHost({
          artifact,
          pluginId,
          method,
          contract,
          hostId,
          timeoutMs,
          signal,
          sessionId,
          input: {
            ownerId: pluginId,
            pluginId: caller.pluginId,
            signature,
            args,
          },
        });
        signal.throwIfAborted();
        if (artifacts.get(pluginId) !== artifact)
          throw Error("Machine provider changed: " + pluginId);
        return value;
      } catch (error) {
        signal.throwIfAborted();
        throw failure(hostId, error);
      }
    };
  }

  return {
    ...server,
    manifest: {
      ...manifest,
      provides: [...manifest.provides, ...worker.provides],
    },
    async apply(scope) {
      for (const service of worker.provides) {
        const methods = Object.entries(service.members).flatMap(
          ([name, member]) =>
            member.kind === "event"
              ? []
              : [[name, operation(service.id, name)] as const],
        );
        for (const [name, member] of Object.entries(service.members)) {
          if (member.kind !== "event") continue;
          const deliver = async (event: {
            hostId: string;
            payload?: unknown;
          }) => {
            const listeners = scope.listeners(service.id, name, "event");
            const results = await Promise.allSettled(
              listeners.map((listener) => listener(event)),
            );
            const errors = results.flatMap((result, index) =>
              result.status === "rejected" && !listeners[index].detached()
                ? [result.reason]
                : [],
            );
            if (errors.length)
              throw new AggregateError(errors, "Machine event listener failed");
          };
          if (name === "exited") {
            if (!onExit) throw Error("Worker exit notifications unavailable");
            scope.effect(() =>
              onExit(service.id, (hostId) => deliver({ hostId })),
            );
          } else {
            if (!onSignal) throw Error("Machine notifications unavailable");
            scope.effect(() =>
              onSignal(service.id, machineMethod(service.id, name), deliver),
            );
          }
        }
        scope.provide(service.id, Object.fromEntries(methods));
      }
      await server.apply(scope);
    },
  };
}
