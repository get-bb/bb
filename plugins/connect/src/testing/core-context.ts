import { Hosts, System, Threads } from "@get-bb/plugin";
import { HostConnections } from "@get-bb/plugin/experimental";
import { definePlugin, type ServerContext } from "@get-bb/plugin/server";
import { startPlugin, type FakePluginHost } from "@get-bb/plugin/testing";

const CORE_SERVICES = [HostConnections, Hosts, System, Threads] as const;

export async function coreContext(
  host: FakePluginHost,
): Promise<ServerContext<typeof CORE_SERVICES>> {
  let captured: ServerContext<typeof CORE_SERVICES> | undefined;
  await startPlugin(
    definePlugin({
      inject: CORE_SERVICES,
      apply(ctx) {
        captured = ctx;
      },
    }),
    { bb: host.bb },
  );
  if (captured === undefined) throw new Error("The plugin was not applied");
  return captured;
}
