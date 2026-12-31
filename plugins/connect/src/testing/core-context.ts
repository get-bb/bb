import { Hosts, Server, System, Threads } from "@get-bb/plugin";
import { definePlugin, type ServerContext } from "@get-bb/plugin/server";
import { type FakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";

const CORE_SERVICES = [Hosts, Server, System, Threads] as const;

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
