import { Context } from "cordis";
import { vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { decisions } from "bb-plugin-provider-retry/src/diagnostics.js";
import { readDecision } from "./retry.js";
import { retrySlot } from "./handoff.js";
export function setup() {
  const server = new Context();
  const host = createFakePluginHost({ pluginId: "provider-retry" });
  const slot = retrySlot(server, host.bb.storage.kv);
  const report = vi.fn();
  const consumer = server.use(readDecision, report);
  const method = "decision.get";
  host.bb.rpc.register(
    { [method]: decisions.methods.read },
    {
      [method]: (input) => {
        const service = server.get("decisions");
        if (!service) throw Error("Unavailable");
        return service.read(input);
      },
    },
  );
  return {
    server,
    host,
    slot,
    consumer,
    report,
    async dispose() {
      await slot.dispose();
      await consumer.dispose();
      await host.harness.dispose();
    },
  };
}
