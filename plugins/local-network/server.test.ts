import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { expect, it } from "vitest";
import plugin from "./server.js";

async function start(on: boolean) {
  const fake = createFakePluginHost({
    pluginId: "bb--local-network",
    experiments: on ? ["serverRoutes"] : [],
  });
  await startPlugin(plugin, { bb: fake.bb });
  return [...fake.harness.registrations.serverAccessProviders.keys()];
}

it("offers itself only with the experiment for several ways in", async () => {
  expect(await start(true)).toEqual(["local-network"]);
  expect(await start(false)).toEqual([]);
});
