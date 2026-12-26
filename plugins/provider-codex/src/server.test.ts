import { AiServices } from "@get-bb/plugin/experimental";
import {
  createFakePluginHost,
  fakeService,
  startPlugin,
} from "@get-bb/plugin/testing";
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
