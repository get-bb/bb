import { expect, it } from "vitest";
import {
  defineComponent,
  providers,
  testFactory,
  type Providers,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
it("distinguishes catalog, routed discovery, selected-only models, health and usage", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "reader" });
  const { sdk } = harness;
  let directory: Providers | undefined;
  await testFactory(
    defineComponent({
      inject: { directory: providers },
      apply(ctx) {
        directory = ctx.directory;
        expect(ctx).not.toHaveProperty("legacy");
      },
    }),
  )(bb);
  if (!directory) throw new Error("Missing providers");
  const entry = directory.byId("codex");
  expect(sdk.calls).toEqual([]);
  const selected = {
    models: [],
    selectedOnlyModels: [{ id: "saved" }],
    modelLoadError: null,
  };
  const states = {
    providers: [
      { providerId: "other" },
      { providerId: "codex", displayName: "Codex" },
    ],
  };
  sdk.stub("providers.catalog", async () => []);
  sdk.stub("providers.list", async () => []);
  sdk.stub("providers.models", async () => selected);
  sdk.stub("providers.setEnabled", async () => []);
  sdk.stub("system.providerStates", async () => states);
  sdk.stub("system.usageLimits", async () => ({}));
  await directory.catalog();
  await directory.list({ environmentId: "e", capability: "usage" });
  expect(await directory.models({ hostId: "h", projectId: "p" })).toBe(
    selected,
  );
  const input = {
    providerId: "wrong",
    environmentId: "e",
    selectedModel: "saved",
  };
  expect(await entry.models(input)).toBe(selected);
  expect(await directory.states({ environmentId: "e" })).toBe(states);
  expect(await entry.state({ hostId: "h" })).toBe(states.providers[1]);
  await directory.usage({ hostId: "h" });
  await entry.usage({ hostId: "h", refresh: true });
  await entry.setEnabled(false);
  expect(sdk.calls.slice(1).map((c) => c.args[0])).toMatchObject([
    { environmentId: "e", capability: "usage" },
    { hostId: "h", projectId: "p" },
    { environmentId: "e", providerId: "codex", selectedModel: "saved" },
    { environmentId: "e" },
    { hostId: "h", providerId: "codex" },
    { hostId: "h" },
    { hostId: "h", refresh: true, providerId: "codex" },
    { providerId: "codex", enabled: false },
  ]);
  expect(await directory.byId("missing").state()).toBeNull();
  await expect(
    entry.models({ signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: "AbortError" });
  await harness.dispose();
  await expect(entry.setEnabled(true)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(sdk.calls).toHaveLength(10);
});

it("shares declaration validation, cleanup and contribution ownership with stable factories", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "author" });
  const base = {
    id: "local-agent",
    displayName: "Local Agent",
    icon: "./icons/local.svg",
    maintenance: { health: true, usage: false, installation: false },
    capabilities: {
      supportsServiceTier: false,
      supportsNativeUserQuestion: true,
      fork: "tip",
      supportsManualCompaction: true,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      permissionModes: ["full"],
      reasoningLevels: ["low"],
    },
    composerActions: [],
  } as const;
  await testFactory(
    defineComponent({
      inject: ["providers"],
      apply(ctx) {
        expect(() =>
          ctx.providers.register({ ...base, id: "Bad_Id!" }),
        ).toThrow(/invalid provider id/);
        const registration = ctx.providers.register({
          ...base,
          visibility: "installed",
          bridgeOptions: { color: "blue" },
        });
        expect(harness.registrations.providerRegistrations[0]).toMatchObject({
          id: "local-agent",
          experimental_visibility: "installed",
          experimental_bridgeOptions: { color: "blue" },
        });
        expect(() => bb.providers.register(base)).toThrow(/already registered/);
        registration.dispose();
        expect(harness.registrations.providerRegistrations).toHaveLength(0);
        ctx.providers.register(base);
        const provider = ctx.providers.byId(base.id);
        provider.contributeEnv(({ hostId }) => [
          { name: "THEME", value: hostId, reason: "Display preference" },
        ]);
        provider.contributeEnvHealth(({ hostId }) => ({
          label: "Ready",
          statusMessage: hostId,
        }));
        expect(() =>
          bb.providers.experimental_contributeEnv(base.id, () => []),
        ).toThrow(/already registered/);
      },
    }),
  )(bb);
  expect(
    await harness.behavior.resolveProviderEnv(base.id, {
      hostId: "desktop",
      threadId: null,
      projectId: null,
    }),
  ).toMatchObject([{ name: "THEME", value: "desktop" }]);
  expect(
    await harness.behavior.resolveProviderEnvHealth(base.id, {
      hostId: "desktop",
    }),
  ).toMatchObject({ label: "Ready", statusMessage: "desktop" });
  await harness.dispose();
  expect(harness.registrations.providerRegistrations).toHaveLength(0);
});
