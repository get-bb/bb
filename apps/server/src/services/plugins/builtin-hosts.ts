import { describeServices } from "@get-bb/plugin";
import { Hosts } from "@get-bb/plugin/hosts";
import { readServiceEntry, type ServiceSource } from "@bb/plugin-runtime";
import * as v from "valibot";
import { listPublicHostsWithStatus } from "../lib/entity-lookup.js";
import { reservedServerRoots } from "./server-service-artifact.js";
import type { PluginServiceDeps } from "./plugin-service-internal.js";

export function builtinHosts(
  deps: Pick<PluginServiceDeps, "db" | "hub">,
  report: (pluginId: string, error: unknown) => void,
): ServiceSource {
  return {
    ...readServiceEntry(describeServices({ provides: [Hosts] }), {
      runtime: "server",
      pluginId: "@bb/hosts",
      coreNames: reservedServerRoots,
      allowedCore: new Set([Hosts.id]),
    }),
    apply(scope) {
      scope.provide(Hosts.id, {
        async lifecycle(_caller, ...args) {
          if (args.length) throw Error("hosts.lifecycle takes no arguments");
          return v.parse(
            Hosts.members.lifecycle.output,
            listPublicHostsWithStatus(deps),
          );
        },
        async list(_caller, ...args) {
          if (args.length) throw Error("hosts.list takes no arguments");
          return v.parse(
            Hosts.members.list.output,
            listPublicHostsWithStatus(deps),
          );
        },
      });
      scope.effect(() =>
        deps.hub.onChangedMessage?.((message) => {
          if (message.entity !== "host" || scope.signal.aborted) return;
          const event = Object.freeze({
            hostId: message.id,
            type: message.changes.includes("host-connected")
              ? "connected"
              : message.changes.includes("host-disconnected")
                ? "disconnected"
                : "updated",
          });
          for (const listener of scope.listeners(Hosts.id, "changed", "event"))
            void listener(event).catch((error) => {
              if (!listener.detached()) report(listener.pluginId, error);
            });
          for (const member of ["list", "lifecycle"]) {
            for (const listener of scope.listeners(Hosts.id, member, "state"))
              void listener(undefined).catch((error) => {
                if (!listener.detached()) report(listener.pluginId, error);
              });
          }
        }),
      );
    },
  };
}
