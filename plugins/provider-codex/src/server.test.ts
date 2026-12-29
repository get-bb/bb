import { AiServices } from "@get-bb/plugin";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { fakeService, makeHostResponse } from "@get-bb/plugin/testing";
import { UsageSources } from "@get-bb/plugins/provider-usage";
import { expect, it } from "vitest";
import codexPlugin from "../server.js";

const HOST = {
  pluginId: "provider-codex",
  experimental_declaredIconNames: ["ultrafast"],
};

it("registers the Codex provider without the AI services plugin, and the AI service with it", async () => {
  const alone = createFakePluginHost(HOST);
  await startPlugin(codexPlugin, { bb: alone.bb });
  expect(alone.harness.registrations.providerRegistrations).toMatchObject([
    {
      id: "codex",
      experimental_resolvesNativeRoots: true,
      internal_DO_NOT_USE_guidedSignIn: true,
    },
  ]);

  const registered: string[] = [];
  await startPlugin(codexPlugin, {
    bb: createFakePluginHost(HOST).bb,
    services: [
      fakeService(AiServices, {
        register(declaration) {
          registered.push(declaration.id);
          return { dispose() {} };
        },
      }),
    ],
  });
  expect(registered).toEqual(["codex"]);
});

it("tells Provider Usage about its accounts when that plugin is on", async () => {
  const usage = fakeService(UsageSources);
  const { bb } = createFakePluginHost({
    ...HOST,
    sdk: {
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host", status: "connected" }),
        ],
        get: async () => makeHostResponse({ id: "host", status: "connected" }),
      },
      providers: {
        list: async () => [
          { id: "codex", displayName: "Custom", pluginId: "provider-codex" },
        ],
      },
      system: {
        usageLimits: async () => ({
          codex: {
            status: "ok",
            accountEmail: null,
            planLabel: "Custom",
            windows: [],
          },
        }),
      },
    },
  });
  await startPlugin(codexPlugin, { bb, services: [usage] });
  const [list] = usage.listeners("list");
  const listed = await list!({});
  expect(listed.resources).toMatchObject([{ providerId: "codex" }]);
  const [read] = usage.listeners("read");
  await expect(
    read!({ resourceId: listed.resources[0]!.id, refresh: false }),
  ).resolves.toMatchObject({ usage: { status: "ok", planLabel: "Custom" } });
});
