import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { expect, it, vi } from "vitest";
import { testDatabase } from "@get-bb/plugin/testing/tables";
import plugin from "./server";

it("tells every window when the people or their rights change", async () => {
  const listeners = new Map<string, () => void>();
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb--share",
    sdk: {
      subscribe: ((args: { event: string; callback(): void }) => {
        listeners.set(args.event, args.callback);
        return () => {};
      }) as never,
    },
  });
  const database = testDatabase("bb--share");
  const started = await startPlugin(plugin, {
    bb,
    services: [database.service],
  });
  listeners.get("people:changed")!();
  await vi.waitFor(() =>
    expect(harness.inspection.realtimeSignals).toHaveLength(1),
  );
  await started.stop();
  database.close();
});
