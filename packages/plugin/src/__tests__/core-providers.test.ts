import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost, startPlugin } from "../bb-only/testing/index.js";
import { EnvironmentProviders, MachineProviders, Providers } from "../index.js";
import { definePlugin } from "../server.js";
import { cancellable, proveCalls, startWith } from "./core-calls.js";

const agent = {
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

describe("the catalog", () => {
  it("asks about every provider, or about one", async () => {
    await proveCalls([Providers], {
      byId({ providers }, id) {
        const route = { environmentId: "e", selectedModel: "saved" };
        const usage = { hostId: "h", refresh: true };
        return [
          [
            "providers.models",
            [cancellable({ ...route, providerId: id })],
            () => providers.models(id, route),
          ],
          [
            "system.usageLimits",
            [cancellable({ ...usage, providerId: id })],
            () => providers.usage(id, usage),
          ],
          [
            "providers.setEnabled",
            [{ providerId: id, enabled: false }],
            () => providers.setEnabled(id, false),
          ],
        ];
      },
      others({ providers }) {
        const route = { hostId: "h", projectId: "p" };
        const list = { environmentId: "e", capability: "usage" } as const;
        return [
          ["providers.catalog", [], () => providers.catalog()],
          ["providers.list", [cancellable(list)], () => providers.list(list)],
          [
            "providers.models",
            [cancellable(route)],
            () => providers.models(route),
          ],
          [
            "system.providerStates",
            [cancellable({ environmentId: "e" })],
            () => providers.states({ environmentId: "e" }),
          ],
          [
            "system.usageLimits",
            [cancellable({ hostId: "h" })],
            () => providers.usage({ hostId: "h" }),
          ],
        ];
      },
    });
  });

  it("picks the state of one provider, or says that there is none", async () => {
    const { ctx, sdk, stop } = await startWith([Providers]);
    const codex = { providerId: "codex", displayName: "Codex" };
    sdk.stub("system.providerStates", async () => ({
      providers: [{ providerId: "other" }, codex],
    }));
    const { state } = ctx.providers;
    expect(await state("codex", { hostId: "h" })).toBe(codex);
    expect(sdk.calls[0]!.args).toEqual([
      cancellable({ hostId: "h", providerId: "codex" }),
    ]);
    expect(await state("missing")).toBeNull();
    await expect(state(" ")).rejects.toThrow("resource id");
    await stop();
    await expect(state("codex")).rejects.toMatchObject({ name: "AbortError" });
    expect(sdk.calls).toHaveLength(2);
  });
});

describe("a provider that a plugin registers", () => {
  it.each([true, undefined])(
    "reports external session support when the host advertises %s",
    async (supported) => {
      const { bb, harness } = createFakePluginHost();
      if (!supported)
        Reflect.deleteProperty(
          bb.providers,
          "experimental_supportsExternalSessions",
        );
      const plugin = await startPlugin(
        definePlugin({
          inject: [Providers],
          apply({ providers }) {
            expect(providers.supportsExternalSessions).toBe(supported);
          },
        }),
        { bb },
      );
      await plugin.stop();
      await harness.dispose();
    },
  );

  it("reaches bb under the names of V1", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "author",
      experimental_declaredIconNames: ["fast"],
    });
    const register = vi.spyOn(bb.providers, "register");
    const roots = { user: ["~/.agent/skills"], project: [".agent/skills"] };
    const stopScript = vi.fn();
    const plain = {
      ...agent,
      capabilities: { ...agent.capabilities, supportsServiceTier: true },
      serviceTiers: [{ id: "fast", label: "Fast", icon: "author/fast" }],
      reasoningLevels: [{ id: "low", label: "Low", icon: "author/fast" }],
    };
    const later = {
      visibility: "installed",
      bridgeOptions: { color: "blue" },
      placement: "server",
      serverBridge: () => ({ backgroundScriptStop: stopScript }),
      activeTurnDisplay: "latest",
      nativeSkillRoots: roots,
      nativeCommandRoots: roots,
      resolvesNativeRoots: true,
      guidedSignIn: true,
    };
    register.mockReturnValue({ dispose() {} });
    await startPlugin(
      definePlugin({
        inject: [Providers],
        apply: ({ providers }) =>
          void providers.register({ ...plain, ...later } as never),
      }),
      { bb },
    );
    const icon = { experimental_icon: "author/fast" };
    const sent = register.mock.calls[0]![0];
    expect(sent).toEqual({
      ...plain,
      serviceTiers: [{ id: "fast", label: "Fast", ...icon }],
      reasoningLevels: [{ id: "low", label: "Low", ...icon }],
      experimental_visibility: "installed",
      experimental_bridgeOptions: { color: "blue" },
      experimental_placement: "server",
      experimental_serverBridge: expect.any(Function),
      experimental_activeTurnDisplay: "latest",
      experimental_nativeSkillRoots: roots,
      experimental_nativeCommandRoots: roots,
      experimental_resolvesNativeRoots: true,
      internal_DO_NOT_USE_guidedSignIn: true,
    });
    expect(sent.experimental_serverBridge!({} as never)).toEqual({
      experimental_backgroundScriptStop: stopScript,
    });
    register.mockRestore();
    await harness.dispose();
  });

  it("follows the rules of V1, and shares its IDs with V1", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "author" });
    const registered = harness.registrations.providerRegistrations;
    let late: (() => void) | undefined;
    const plugin = await startPlugin(
      definePlugin({
        inject: [Providers],
        apply({ providers }) {
          expect(() => providers.register({ ...agent, id: "Bad_Id!" })).toThrow(
            "invalid provider id",
          );
          const first = providers.register({
            ...agent,
            visibility: "installed",
          });
          expect(registered).toMatchObject([
            { id: agent.id, experimental_visibility: "installed" },
          ]);
          expect(() => bb.providers.register(agent)).toThrow(
            "already registered",
          );
          first.dispose();
          expect(registered).toEqual([]);
          providers.register(agent);
          const { register } = providers;
          late = () => void register(agent);
        },
      }),
      { bb },
    );
    expect(registered).toHaveLength(1);
    await plugin.stop();
    expect(late).toThrow(expect.objectContaining({ name: "AbortError" }));
    await harness.dispose();
    expect(registered).toEqual([]);
  });
});

describe("what a plugin adds to a provider's environment", () => {
  const at = { hostId: "desktop", threadId: null, projectId: null };

  it("answers for the provider it names, until it stops", async () => {
    const { bb, harness } = createFakePluginHost();
    const caller = new AbortController();
    const plugin = await startPlugin(
      definePlugin({
        inject: [Providers],
        apply(ctx) {
          expect(() =>
            Reflect.apply(ctx.on, null, ["providers/environment", () => []]),
          ).toThrow("providerId");
          for (const providerId of ["alpha", "beta"]) {
            ctx.on(
              "providers/environment",
              ({ hostId }) => [
                { name: "THEME", value: hostId, reason: providerId },
              ],
              { providerId },
            );
            ctx.once(
              "providers/environmentHealth",
              async ({ hostId }) => ({
                label: providerId,
                statusMessage: hostId,
              }),
              {
                providerId,
                ...(providerId === "alpha" ? { signal: caller.signal } : {}),
              },
            );
          }
          expect(() =>
            bb.providers.experimental_contributeEnv("alpha", () => []),
          ).toThrow("already registered");
        },
      }),
      { bb },
    );
    caller.abort();
    const health = (id: string) =>
      harness.behavior.resolveProviderEnvHealth(id, { hostId: "desktop" });
    expect(await health("alpha")).toBeNull();
    expect(await health("beta")).toEqual({
      label: "beta",
      statusMessage: "desktop",
    });
    expect(await health("beta")).toBeNull();
    expect(await harness.behavior.resolveProviderEnv("beta", at)).toMatchObject(
      [{ name: "THEME", value: "desktop", reason: "beta" }],
    );
    await plugin.stop();
    expect(harness.registrations.providerEnvResolvers.size).toBe(0);
    expect(await harness.behavior.resolveProviderEnv("beta", at)).toEqual([]);
  });
});

describe("ways to get an environment or a machine", () => {
  const sample = {
    id: "sample",
    displayName: "Sample",
    description: "Provision an isolated sample.",
    icon: "Terminal",
  };

  it("registers an environment, and asks bb to try again only while it runs", async () => {
    const { ctx, harness, stop } = await startWith([EnvironmentProviders]);
    const { recheck, register } = ctx.environmentProviders;
    const composed = {
      ...sample,
      machineProviderId: "sample",
      environmentProviderId: "project-checkout",
    };
    register(composed);
    expect(
      harness.registrations.environmentCompositions.get("sample"),
    ).toMatchObject(composed);
    await recheck();
    await stop();
    await expect(recheck()).rejects.toMatchObject({ name: "AbortError" });
    expect(() => register({ ...composed, id: "late" })).toThrow();
    expect(harness.recheckCount).toBe(1);
    expect(harness.registrations.environmentCompositions.size).toBe(1);
  });

  it("registers a machine, and ends its setup with the caller or the plugin", async () => {
    const signals: AbortSignal[] = [];
    const { ctx, harness, stop } = await startWith([MachineProviders], {
      machineResource: async (hostId) => ({ hostId }),
      machineBootstrap: {
        bootstrap: ({ signal }) => {
          signals.push(signal);
          return new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            }),
          );
        },
      },
    });
    const { bootstrap, getResource, register } = ctx.machineProviders;
    const add = () =>
      register({
        ...sample,
        create: async () => ({
          status: "created",
          name: "Example",
          resource: {},
        }),
        reconcileCleanup: async () => ({ status: "removed" }),
        remove: async () => ({ status: "removed" }),
      });
    add();
    expect(harness.registrations.machineProviders.has("sample")).toBe(true);
    expect(await getResource("h")).toEqual({ hostId: "h" });
    await expect(getResource(" ")).rejects.toThrow("resource id");
    const start = (signal: AbortSignal) =>
      expect(
        bootstrap({
          signal,
          key: "demo",
          report: { step() {}, log() {} },
          executor: { exec: async () => ({ exitCode: 0 }) },
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
    const caller = new AbortController();
    const first = start(caller.signal);
    caller.abort();
    await first;
    const second = start(new AbortController().signal);
    await stop();
    await second;
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, true]);
    await start(new AbortController().signal);
    expect(signals).toHaveLength(2);
    expect(add).toThrow();
    await expect(getResource("h")).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});
