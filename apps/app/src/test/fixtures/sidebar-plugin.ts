import type { RpcQueryHost } from "@get-bb/plugin-sdk/internal/rpc-query-host";
import { Notifications } from "../../../../../plugins/push-notifications/contract";
import { Layout } from "../../../../../plugins/thread-list/shared/layout";
import { collectFixturePlugin } from "./plugin-context";

export { defaultPreferences } from "../../../../../plugins/thread-list/shared/preferences";

const previousNames = new Map<string, string>(
  [Layout, Notifications].flatMap(({ id, members }) =>
    Object.entries(members).flatMap(([name, member]) =>
      member.kind !== "event" && typeof member.alias === "string"
        ? [[`svc.${id.replace("/", ".")}.${name}`, member.alias] as const]
        : [],
    ),
  ),
);

export function collectSidebarPlugin(
  pluginId: string,
  definition: Parameters<typeof collectFixturePlugin>[1],
  signal: AbortSignal,
  call: RpcQueryHost["call"],
) {
  return collectFixturePlugin(
    pluginId,
    definition,
    signal,
    (id, method, input, signal) =>
      call(id, previousNames.get(method) ?? method, input, signal),
  );
}
