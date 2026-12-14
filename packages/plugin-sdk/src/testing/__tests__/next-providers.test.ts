import { expect, it } from "vitest";
import {
  definePlugin,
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
    definePlugin({
      inject: { directory: providers },
      apply(ctx) {
        expect(ctx.directory).not.toHaveProperty("byId");
        directory = ctx.directory;
        expect(ctx).not.toHaveProperty("legacy");
      },
    }),
  )(bb);
  if (!directory) throw new Error("Missing providers");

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
  expect(await directory.models("codex", input)).toBe(selected);
  expect(await directory.states({ environmentId: "e" })).toBe(states);
  expect(await directory.state("codex", { hostId: "h" })).toBe(
    states.providers[1],
  );
  await directory.usage({ hostId: "h" });
  await directory.usage("codex", { hostId: "h", refresh: true });
  await directory.setEnabled("codex", false);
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
  expect(await directory.state("missing")).toBeNull();
  await expect(
    directory.models("codex", { signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: "AbortError" });
  await harness.dispose();
  await expect(directory.setEnabled("codex", true)).rejects.toMatchObject({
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
    definePlugin({
      inject: [
        "providers",
        "provider/environment",
        "provider/environmentHealth",
      ],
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
        ctx.on(
          "provider/environment",
          ({ hostId }) => [
            { name: "THEME", value: hostId, reason: "Display preference" },
          ],
          { providerId: base.id },
        );
        ctx.on(
          "provider/environmentHealth",
          ({ hostId }) => ({
            label: "Ready",
            statusMessage: hostId,
          }),
          { providerId: base.id },
        );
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

it("requires an event grant and a provider filter and detaches only the selected provider", async () => {
  const { bb, harness } = createFakePluginHost();
  const abort = new AbortController();
  await testFactory(
    definePlugin({
      inject: ["provider/environment", "provider/environmentHealth"],
      apply(ctx) {
        expect(ctx).not.toHaveProperty("providers");
        expect(() =>
          Reflect.apply(ctx.on, ctx, ["agent/instructions", () => null]),
        ).toThrow(/Missing event dependency/);
        expect(() =>
          Reflect.apply(ctx.on, ctx, ["provider/environment", () => []]),
        ).toThrow(/providerId/);
        for (const providerId of ["alpha", "beta"]) {
          ctx.on("provider/environment", () => [], { providerId });
          ctx.once(
            "provider/environmentHealth",
            async () => ({ label: providerId, statusMessage: "ready" }),
            {
              providerId,
              signal: providerId === "alpha" ? abort.signal : undefined,
            },
          );
        }
      },
    }),
  )(bb);
  abort.abort();
  const call = (id: string) =>
    harness.behavior.resolveProviderEnvHealth(id, { hostId: "local" });
  expect(await call("alpha")).toBeNull();
  expect(await call("beta")).toMatchObject({ label: "beta" });
  expect(await call("beta")).toBeNull();
  expect(harness.registrations.providerEnvResolvers.size).toBe(2);
  await harness.dispose();
  expect(harness.registrations.providerEnvResolvers.size).toBe(0);
});
