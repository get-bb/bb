import { describeService, type Service } from "@get-bb/plugin";
import {
  EnvironmentChanges,
  HostChanges,
  ProjectChanges,
  ServerConnection,
  SystemChanges,
  ThreadChanges,
} from "@get-bb/plugin/changes";
import type { BbSdk } from "@bb/sdk";
import { z } from "zod";
import type { ServiceSource } from "@bb/plugin-runtime";
import { builtinSource } from "./builtin-service-sources.js";

type Subscribe = (
  sdk: Pick<BbSdk, "subscribe">,
  receive: (value: unknown) => void,
  id?: string,
) => () => void;
const id = z.tuple([
  z
    .string()
    .min(1)
    .refine((value) => value.trim() === value),
]);

export function builtinChanges(
  sdk: (pluginId: string) => Pick<BbSdk, "subscribe"> | undefined,
) {
  function source(
    service: Service,
    subscriptions: Record<string, Subscribe>,
  ): ServiceSource {
    return {
      ...builtinSource(describeService(service), {}),
      watch(pluginId, key, name, kind, receive, args) {
        if (
          key !== service.id ||
          kind !== "event" ||
          !Object.hasOwn(subscriptions, name)
        )
          throw Error("Invalid change listener");
        const descriptor = service.members[name]!;
        if (args && !("resource" in descriptor))
          throw Error("Unexpected resource filter");
        const client = sdk(pluginId);
        if (!client) throw Error("Server subscriptions require a bound SDK");
        return subscriptions[name]!(
          client,
          (value) => receive(structuredClone(value)),
          args ? id.parse(args)[0] : undefined,
        );
      },
    };
  }
  return [
    source(ThreadChanges, {
      changed: (client, callback, threadId) =>
        client.subscribe({ event: "thread:changed", threadId, callback }),
    }),
    source(ProjectChanges, {
      changed: (client, callback, projectId) =>
        client.subscribe({ event: "project:changed", projectId, callback }),
    }),
    source(EnvironmentChanges, {
      changed: (client, callback, environmentId) =>
        client.subscribe({
          event: "environment:changed",
          environmentId,
          callback,
        }),
    }),
    source(HostChanges, {
      changed: (client, callback, hostId) =>
        client.subscribe({ event: "host:changed", hostId, callback }),
    }),
    source(SystemChanges, {
      changed: (client, callback) =>
        client.subscribe({ event: "system:changed", callback }),
      configChanged: (client, callback) =>
        client.subscribe({ event: "system:config-changed", callback }),
    }),
    source(ServerConnection, {
      changed: (client, callback) =>
        client.subscribe({ event: "realtime:connection", callback }),
    }),
  ];
}
