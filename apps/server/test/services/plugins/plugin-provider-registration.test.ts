import { setPluginEnvironmentProviderBridge } from "../../../src/services/plugins/plugin-environment-provider-registry.js";
import { systemEnvironmentProvidersResponseSchema } from "@bb/server-contract";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listSystemProviderInfos } from "../../../src/services/system/execution-options.js";
import { EnvironmentProviders } from "@get-bb/plugin/environment-providers";
import { HostProviders, type HostProvider } from "@get-bb/plugin/providers";
import { definePlugin } from "@get-bb/plugin/server";
import { installServiceEntry } from "../../helpers/service-reader.js";
import * as v from "valibot";
import { defineService, method } from "@get-bb/plugin";
import { buildThreadStartCommand } from "../../../src/services/threads/thread-commands.js";
import { encodeClientTurnRequestIdNumber } from "@bb/domain";
import { textInput } from "../../helpers/prompt-input.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedEnvironment,
  seedThread,
} from "../../helpers/seed.js";
import { withTestHarness } from "../../helpers/test-app.js";

async function writePlugin(
  dir: string,
  options: {
    icons?: Record<string, string>;
    bridgeSource?: string;
    name: string;
    serverSource: string;
    withBridge?: boolean;
  },
): Promise<string> {
  const withBridge = options.withBridge ?? true;
  const rootDir = join(dir, options.name);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: options.name,
      version: "0.1.0",
      bb: {
        name: "Provider fixture",
        description: "Provider registration plugin fixture.",
        branding: {
          icon: "Zap",
          ...(options.icons === undefined
            ? {}
            : { experimental_icons: options.icons }),
        },
        server: "./server.ts",
        ...(withBridge ? { host: "./bridge.ts" } : {}),
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), options.serverSource);
  if (withBridge) {
    await writeFile(
      join(rootDir, "bridge.ts"),
      options.bridgeSource ??
        "export const experimental_providerBridge = { experimental_apiVersion: 1, handleLine: () => undefined };\n",
    );
  }
  return rootDir;
}

const REGISTER_PROVIDER_SOURCE = (id: string): string => `
  export default function plugin(bb: any) {
    bb.providers.register({
      id: ${JSON.stringify(id)},
      displayName: "My Remote Agent",
      icon: "./icons/agent.svg",
      maintenance: { health: true, usage: true, installation: false },
      capabilities: {
        supportsServiceTier: true,
        supportsNativeUserQuestion: true,
        fork: "tip",
        supportsManualCompaction: true,
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ["accept-edits", "full"],
        reasoningLevels: ["low", "medium", "high"],
      },
      composerActions: ["plan"],
    });
  }
`;

describe("bb.providers.register (server)", () => {
  let workDir: string;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "bb-plugin-provider-test-"));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    setPluginEnvironmentProviderBridge(undefined);
    await rm(workDir, { recursive: true, force: true });
  });

  it("rejects a second claimant from the same graph replacement before publishing either provider", async () => {
    await withTestHarness(async (harness) => {
      const { providerRegistry } = harness.deps;
      const plugins = harness.pluginService;
      const Link = defineService("host-reader", {
        version: method({ output: v.string() }),
      });
      const offer = (id: string): HostProvider => ({
        id,
        displayName: "Fixture",
        capabilities: {
          supportsServiceTier: false,
          supportsNativeUserQuestion: false,
          fork: "none",
          supportsManualCompaction: false,
          supportsThreadArchive: false,
          supportsThreadRename: false,
          permissionModes: ["auto"],
          reasoningLevels: ["medium"],
        },
        composerActions: [],
      });
      let conflict = false;
      await installServiceEntry(
        harness,
        "left-offer",
        definePlugin({
          inject: [HostProviders],
          provides: [Link],
          apply(ctx) {
            ctx.provide(Link, { version: () => "one" });
            ctx.providersHost.register(
              offer(conflict ? "shared-draft" : "left-id"),
            );
          },
        }),
        true,
      );
      await installServiceEntry(
        harness,
        "right-offer",
        definePlugin({
          inject: [HostProviders, Link],
          apply(ctx) {
            ctx.providersHost.register(
              offer(conflict ? "shared-draft" : "right-id"),
            );
          },
        }),
        true,
      );
      const first = providerRegistry.get("left-id")!;
      const second = providerRegistry.get("right-id")!;
      expect(first.pluginId).toBe("left-offer");
      expect(second.pluginId).toBe("right-offer");
      conflict = true;
      expect(await plugins.reload("left-offer")).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          "Provider already claimed: shared-draft",
        ),
      });
      expect(providerRegistry.get("shared-draft")).toBeNull();
      expect(providerRegistry.get("left-id")).toBe(first);
      expect(providerRegistry.get("right-id")).toBe(second);
      conflict = false;
      expect(await plugins.reload("left-offer")).toMatchObject({ ok: true });
      expect(providerRegistry.get("left-id")).not.toBe(first);
      expect(providerRegistry.get("right-id")).not.toBe(second);
      expect(providerRegistry.get("right-id")?.pluginId).toBe("right-offer");
    });
  });
  it("rejects a concrete provider and a composition claiming the same fresh ID across drafts", async () => {
    await withTestHarness(async (harness) => {
      const plugins = harness.pluginService;
      const providers = plugins.environmentProviders;
      const Link = defineService("folder-source", {
        version: method({ output: v.string() }),
      });
      let conflict = false;
      const meta = {
        displayName: "Test folder",
        description: "Temporary folder",
        icon: "Folder",
      };
      await installServiceEntry(
        harness,
        "folder-owner",
        definePlugin({
          inject: [EnvironmentProviders],
          provides: [Link],
          apply(ctx) {
            ctx.provide(Link, { version: () => "one" });
            ctx.environmentsProviders.register({
              ...meta,
              id: conflict ? "shared-folder" : "local-folder",
              async create() {
                return { status: "failed", message: "not in use" };
              },
              async remove() {
                return { status: "removed" };
              },
            });
          },
        }),
      );
      await installServiceEntry(
        harness,
        "composition-owner",
        definePlugin({
          inject: [EnvironmentProviders, Link],
          apply(ctx) {
            ctx.environmentsProviders.compose({
              ...meta,
              id: conflict ? "shared-folder" : "paired-folder",
              machineProviderId: "dummy",
              environmentProviderId: "local-folder",
            });
          },
        }),
      );
      const get = () =>
        providers.getEnvironmentProvider("local-folder")?.provider;
      const pair = () =>
        providers.listEnvironmentCompositions?.()[0]?.composition;
      const initial = get();
      const composed = pair();
      expect(initial?.id).toBe("local-folder");
      expect(composed?.id).toBe("paired-folder");
      conflict = true;
      expect(await plugins.reload("folder-owner")).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          "Environment provider already claimed: shared-folder",
        ),
      });
      expect(get()).toBe(initial);
      expect(pair()).toBe(composed);
      expect(providers.getEnvironmentProvider("shared-folder")).toBeUndefined();
      conflict = false;
      expect(await plugins.reload("folder-owner")).toMatchObject({ ok: true });
      expect(get()).not.toBe(initial);
      expect(pair()).not.toBe(composed);
    });
  });
  it("uses a staged host bridge registration with live settings, existing ownership and revocable leases", async () => {
    await withTestHarness(async (harness) => {
      const { providerRegistry } = harness.deps;
      const plugins = harness.pluginService;
      const options = vi.fn();
      const notify = vi.spyOn(harness.hub, "notifySystem");
      const pluginId = "test-host-offer";
      const id = "host-offer";
      const declaration: HostProvider = {
        id,
        displayName: "My Remote Agent",
        icon: "Zap",
        capabilities: {
          supportsServiceTier: true,
          supportsNativeUserQuestion: true,
          fork: "tip",
          supportsManualCompaction: true,
          supportsThreadArchive: false,
          supportsThreadRename: false,
          permissionModes: ["accept-edits", "full"],
          reasoningLevels: ["low", "medium", "high"],
        },
        maintenance: { health: true, usage: true },
        composerActions: ["plan"],
        nativeSkillRoots: { project: [".test/skills"] },
        bridgeOptions: { channel: "local" },
        activeTurnDisplay: "rollup",
        models: { scope: "workspace" },
        extensionKinds: { sample: { item: v.object({ number: v.number() }) } },
        deriveProviderOptions(context) {
          options(context);
          if (context.model === "broken") return { mode: Number.NaN };
          return { mode: context.settings.mode ?? "" };
        },
      };
      let reject = false;
      let lease!: { dispose(): void };
      let late!: () => void;
      await installServiceEntry(
        harness,
        "needs-host",
        definePlugin({
          inject: [HostProviders],
          apply(ctx) {
            expect(() => ctx.providersHost.register(declaration)).toThrow(
              /no bridge/,
            );
          },
        }),
      );
      await installServiceEntry(
        harness,
        pluginId,
        definePlugin({
          settings: {
            mode: { type: "string", label: "Mode", default: "first" },
          },
          inject: [HostProviders],
          apply(ctx) {
            expect(ctx).not.toHaveProperty("providers");
            for (const field of [
              "experimental_placement",
              "internal_DO_NOT_USE_guidedSignIn",
              "bridge",
              "serverBridge",
              "placement",
            ])
              expect(() =>
                ctx.providersHost.register({
                  ...declaration,
                  [field]: "server",
                }),
              ).toThrow(/Unexpected/);
            expect(() =>
              ctx.providersHost.register({ ...declaration, id: "codex" }),
            ).toThrow(/already registered/);
            expect(() =>
              ctx.providersHost.register({
                ...declaration,
                icon: "elsewhere/image",
              }),
            ).toThrow(/not an icon/);
            const disposed = ctx.providersHost.register({
              ...declaration,
              id: "transient-offer",
            });
            disposed.dispose();
            const initial = providerRegistry.get(id);
            const next = ctx.providersHost.register(declaration);
            expect(providerRegistry.get(id)).toBe(initial);
            expect(() => ctx.providersHost.register(declaration)).toThrow(
              /already registered/,
            );
            if (reject) throw Error("declined update");
            late = () =>
              ctx.providersHost.register({
                ...declaration,
                id: "late-provider",
              });
            lease = next;
          },
        }),
        true,
      );
      expect(notify).toHaveBeenCalledWith([
        "plugins-changed",
        "provider-registrations-changed",
      ]);
      expect(late).toThrow(/activation/);
      const old = providerRegistry.get(id)!;
      expect(old).toMatchObject({
        pluginId,
        placement: "host",
        bridgeOptions: { channel: "local" },
        guidedSignIn: false,
        info: {
          id,
          displayName: "My Remote Agent",
          available: true,
          activeTurnDisplay: "rollup",
          maintenance: { health: true, usage: true, installation: false },
          capabilities: {
            supportsFork: true,
            supportsSessionRewind: false,
            modelCatalogScope: "workspace",
          },
        },
        serverCapabilities: {
          supportsManualCompaction: true,
          reasoningLevels: ["low", "medium", "high"],
        },
      });
      expect(providerRegistry.get("transient-offer")).toBeNull();
      const context = {
        threadId: "thr_example",
        projectId: "proj_example",
        model: "demo",
        permissionMode: "full" as const,
      };
      expect(old.deriveProviderOptions(context)).toEqual({ mode: "first" });
      expect(
        await plugins.updateSettings(pluginId, { mode: "second" }),
      ).toMatchObject({ ok: true });
      expect(old.deriveProviderOptions(context)).toEqual({ mode: "second" });
      expect(options).toHaveBeenLastCalledWith({
        ...context,
        settings: { mode: "second" },
      });
      const { host } = seedHostSession(harness.deps, { id: "offer-host" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        providerId: id,
      });
      const command = await buildThreadStartCommand(harness.deps, {
        environment,
        execution: {
          model: "host-model",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
        fork: null,
        permissionEscalation: "ask",
        input: textInput("hello"),
        projectId: project.id,
        providerId: id,
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        syncGeneratedTitle: false,
        thread,
      });
      expect(command.options.providerOptions).toEqual({ mode: "second" });
      expect(options).toHaveBeenLastCalledWith(
        expect.objectContaining({
          threadId: thread.id,
          projectId: project.id,
          model: "host-model",
          settings: { mode: "second" },
        }),
      );
      expect(() =>
        old.deriveProviderOptions({ ...context, model: "broken" }),
      ).toThrow(/finite JSON/);
      expect(
        options.mock.calls.filter(([input]) => input.model === "broken"),
      ).toHaveLength(1);
      const previous = lease;
      reject = true;
      expect((await plugins.reload(pluginId)).ok).toBe(false);
      expect(providerRegistry.get(id)).toBe(old);
      expect(old.deriveProviderOptions(context)).toEqual({ mode: "second" });
      reject = false;
      expect((await plugins.reload(pluginId)).ok).toBe(true);
      const current = providerRegistry.get(id)!;
      expect(current).not.toBe(old);
      expect(() => old.deriveProviderOptions(context)).toThrow();
      previous.dispose();
      expect(current.deriveProviderOptions(context)).toEqual({
        mode: "second",
      });
      expect(
        providerRegistry.list().filter((row) => row.info.id === id),
      ).toHaveLength(1);
      lease.dispose();
      lease.dispose();
      expect(providerRegistry.get(id)).toBeNull();
      expect(() => current.deriveProviderOptions(context)).toThrow();
      expect((await plugins.reload(pluginId)).ok).toBe(true);
      expect(
        (await listSystemProviderInfos(harness.deps, {})).some(
          (item) => item.id === id,
        ),
      ).toBe(true);
      await plugins.setEnabled(pluginId, false);
      expect(providerRegistry.get(id)).toBeNull();
      expect(providerRegistry.get("codex")?.pluginId).toBe("provider-codex");
    });
  });
  it("adds the provider to the composed listing and removes it when the plugin is disabled", async () => {
    await withTestHarness(async (harness) => {
      const notifySystem = vi.spyOn(harness.deps.hub, "notifySystem");
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-remote-agent",
        serverSource: REGISTER_PROVIDER_SOURCE("my-remote-agent"),
      });
      const entry = await harness.pluginService.installPath(rootDir);
      expect(entry.status).toBe("running");
      expect(notifySystem).toHaveBeenCalledWith([
        "plugins-changed",
        "provider-registrations-changed",
      ]);

      const registration = harness.deps.providerRegistry.get("my-remote-agent");
      expect(registration).toMatchObject({
        pluginId: entry.id,
        info: {
          id: "my-remote-agent",
          displayName: "My Remote Agent",
          available: true,
          logoUrl: "/api/v1/system/providers/my-remote-agent/logo",
          maintenance: { health: true, usage: true, installation: false },
          capabilities: {
            supportsThreadArchive: false,
            supportsThreadRename: false,
            supportsServiceTier: true,
            supportsNativeUserQuestion: true,
            supportsFork: true,
            permissionModes: ["accept-edits", "full"],
          },
          composerActions: [
            { kind: "skills", trigger: "/" },
            { kind: "skills", trigger: "$" },
            {
              kind: "plan",
              command: { trigger: "/", name: "plan", trailingText: " " },
            },
          ],
        },
        serverCapabilities: {
          reasoningLevels: ["low", "medium", "high"],
        },
      });
      expect(registration?.serverCapabilities.supportsManualCompaction).toBe(
        true,
      );

      const providers = await listSystemProviderInfos(harness.deps, {});
      expect(providers.map((provider) => provider.id)).toContain(
        "my-remote-agent",
      );

      notifySystem.mockClear();
      await harness.pluginService.setEnabled(entry.id, false);
      expect(notifySystem).toHaveBeenCalledWith([
        "plugins-changed",
        "provider-registrations-changed",
      ]);
      expect(harness.deps.providerRegistry.get("my-remote-agent")).toBeNull();
      const afterDisable = await listSystemProviderInfos(harness.deps, {});
      expect(afterDisable.map((provider) => provider.id)).not.toContain(
        "my-remote-agent",
      );
      notifySystem.mockRestore();
    });
  });

  it("unregisters providers on stop without telling clients they disappeared", async () => {
    await withTestHarness(async (harness) => {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-stopping-agent",
        serverSource: REGISTER_PROVIDER_SOURCE("stopping-agent"),
      });
      const entry = await harness.pluginService.installPath(rootDir);
      expect(entry.status).toBe("running");

      const notifySystem = vi.spyOn(harness.deps.hub, "notifySystem");
      await harness.pluginService.stop();

      expect(harness.deps.providerRegistry.get("stopping-agent")).toBeNull();
      expect(notifySystem).not.toHaveBeenCalled();
      notifySystem.mockRestore();
    });
  });

  it("keeps a failed provider in the listing as unavailable", async () => {
    await withTestHarness(async (harness) => {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-failed-agent",
        serverSource: REGISTER_PROVIDER_SOURCE("failed-agent"),
        bridgeSource: 'import "missing-provider-runtime";\n',
      });
      const entry = await harness.pluginService.installPath(rootDir);

      expect(entry.status).toBe("error");
      expect(entry.statusDetail).toContain("Could not resolve");
      expect(harness.deps.providerRegistry.get("failed-agent")?.info).toEqual(
        expect.objectContaining({
          id: "failed-agent",
          displayName: "My Remote Agent",
          available: false,
        }),
      );
      expect(
        (await listSystemProviderInfos(harness.deps, {})).find(
          (provider) => provider.id === "failed-agent",
        ),
      ).toEqual(expect.objectContaining({ available: false }));

      await writeFile(
        join(rootDir, "bridge.ts"),
        "export const experimental_providerBridge = { experimental_apiVersion: 1, handleLine: () => undefined };\n",
      );
      await harness.pluginService.reload(entry.id);
      expect(
        harness.pluginService.list().find((plugin) => plugin.id === entry.id)
          ?.status,
      ).toBe("running");
      expect(
        harness.deps.providerRegistry.get("failed-agent")?.info.available,
      ).toBe(true);
      expect(
        harness.deps.providerRegistry
          .list()
          .filter((provider) => provider.info.id === "failed-agent"),
      ).toHaveLength(1);

      await harness.pluginService.setEnabled(entry.id, false);
      expect(harness.deps.providerRegistry.get("failed-agent")).toBeNull();
    });
  });

  it("re-registers wholesale on reload instead of colliding with itself", async () => {
    await withTestHarness(async (harness) => {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-reload-agent",
        serverSource: REGISTER_PROVIDER_SOURCE("reload-agent"),
      });
      const entry = await harness.pluginService.installPath(rootDir);
      expect(entry.status).toBe("running");
      expect(harness.deps.providerRegistry.get("reload-agent")).not.toBeNull();

      await harness.pluginService.reload(entry.id);

      const reloaded = harness.deps.providerRegistry.get("reload-agent");
      expect(reloaded).toMatchObject({
        pluginId: entry.id,
      });
      const listed = harness.deps.providerRegistry
        .list()
        .filter((candidate) => candidate.info.id === "reload-agent");
      expect(listed).toHaveLength(1);
    });
  });

  it.each(["Terminal", "./icons/agent.svg"])(
    "uses the unknown-folder fallback for legacy compositions with machine icon %s",
    async (icon) => {
      await withTestHarness(async (harness) => {
        const rootDir = await writePlugin(workDir, {
          name: "bb-plugin-legacy-environments",
          withBridge: false,
          serverSource: `export default function(bb) {
          bb.experimental_machines.register({
            id: "legacy-machine", displayName: "Legacy machine", description: "Create a test machine.", icon: ${JSON.stringify(icon)},
            create: async () => ({ status: "failed", message: "unused" }),
            reconcileCleanup: async () => ({ status: "removed" }), remove: async () => ({ status: "removed" })
          });
          bb.experimental_environments.register({
            id: "legacy-workspace", displayName: "Legacy workspace",
            create: async () => ({ status: "failed", message: "unused" }), remove: async () => ({ status: "removed" })
          });
          bb.experimental_environments.register({
            id: "legacy-composition", displayName: "Legacy composition",
            machineProviderId: "legacy-machine", environmentProviderId: "legacy-workspace"
          });
        }`,
        });
        const svg =
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h4v4z"/></svg>';
        await mkdir(join(rootDir, "icons"), { recursive: true });
        await writeFile(join(rootDir, "icons/agent.svg"), svg);
        const entry = await harness.pluginService.installPath(rootDir);
        expect(entry.status, entry.statusDetail ?? "").toBe("running");
        setPluginEnvironmentProviderBridge(
          harness.pluginService.environmentProviders,
        );
        const response = await harness.app.request(
          "/api/v1/system/environment-providers",
        );
        expect(response.status).toBe(200);
        const { providers } = systemEnvironmentProvidersResponseSchema.parse(
          await response.json(),
        );
        expect(
          providers.find((provider) => provider.id === "legacy-workspace"),
        ).toMatchObject({ description: null, icon: null, logoUrl: null });
        const composition = providers.find(
          (provider) => provider.id === "legacy-composition",
        );
        expect(composition).toMatchObject({
          description: null,
          icon: "FolderUnknown",
          logoUrl: null,
        });
      });
    },
  );

  it.each(["./icons/agent.svg", "marked-environment/mark"])(
    "serves environment provider icon %s with a hashed logo URL",
    async (icon) => {
      await withTestHarness(async (harness) => {
        const rootDir = await writePlugin(workDir, {
          name: "bb-plugin-marked-environment",
          withBridge: false,
          icons: { mark: "./icons/agent.svg" },
          serverSource: `export default function plugin(bb) { bb.experimental_environments.register({ id: "marked-environment", displayName: "Marked", description: "Prepare a marked workspace.", icon: ${JSON.stringify(icon)}, create: async () => ({ status: "failed", message: "waiting" }), remove: async () => ({ status: "removed" }) }); }`,
        });
        const svg =
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h4v4z"/></svg>';
        await mkdir(join(rootDir, "icons"), { recursive: true });
        await writeFile(join(rootDir, "icons/agent.svg"), svg);
        const entry = await harness.pluginService.installPath(rootDir);
        expect(entry.status, entry.statusDetail ?? "").toBe("running");
        setPluginEnvironmentProviderBridge(
          harness.pluginService.environmentProviders,
        );
        const response = await harness.app.request(
          "http://127.0.0.1:3334/api/v1/system/environment-providers",
        );
        const { providers } = systemEnvironmentProvidersResponseSchema.parse(
          await response.json(),
        );
        const provider = providers.find(
          (provider) => provider.id === "marked-environment",
        );
        expect(provider).toMatchObject({
          description: "Prepare a marked workspace.",
          icon,
        });
        expect(provider?.logoUrl).toContain(
          "environment%3Amarked-environment/logo?h=",
        );
        if (provider?.logoUrl == null) throw new Error("Missing logo URL");
        const logo = await harness.app.request(
          `http://127.0.0.1:3334${provider.logoUrl}`,
        );
        expect(logo.status).toBe(200);
        expect(logo.headers.get("x-content-type-options")).toBe("nosniff");
        expect(logo.headers.get("cache-control")).toBe(
          "public, max-age=31536000, immutable",
        );
        expect(await logo.text()).toBe(svg);
      });
    },
  );

  it("serves a path-shaped icon through the provider logo route with untrusted-image headers", async () => {
    await withTestHarness(async (harness) => {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-marked-agent",
        serverSource: REGISTER_PROVIDER_SOURCE("marked-agent"),
      });
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><style>.a{fill:#f00}</style><path class="a" d="M0 0h4v4z"/></svg>`;
      await mkdir(join(rootDir, "icons"), { recursive: true });
      await writeFile(join(rootDir, "icons", "agent.svg"), svg);
      const entry = await harness.pluginService.installPath(rootDir);
      expect(entry.status, entry.statusDetail ?? "").toBe("running");

      const logo = await harness.app.request(
        "http://127.0.0.1:3334/api/v1/system/providers/marked-agent/logo",
      );
      expect(logo.status).toBe(200);
      expect(logo.headers.get("content-type")).toBe("image/svg+xml");
      expect(logo.headers.get("x-content-type-options")).toBe("nosniff");
      expect(logo.headers.get("content-security-policy")).toBe(
        "default-src 'none'; style-src 'unsafe-inline'",
      );
      expect(logo.headers.get("cache-control")).toBe("no-store");
      expect(await logo.text()).toBe(svg);
    });
  });

  it("serves a path-shaped icon as declared even when it carries an event handler", async () => {
    await withTestHarness(async (harness) => {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-scripted-agent",
        serverSource: REGISTER_PROVIDER_SOURCE("scripted-agent"),
      });
      const svg = `<svg xmlns="http://www.w3.org/2000/svg"><path onload="x()" d="M0 0"/></svg>`;
      await mkdir(join(rootDir, "icons"), { recursive: true });
      await writeFile(join(rootDir, "icons", "agent.svg"), svg);
      const entry = await harness.pluginService.installPath(rootDir);
      expect(entry.status, entry.statusDetail ?? "").toBe("running");
      expect(
        harness.deps.providerRegistry.get("scripted-agent"),
      ).not.toBeNull();

      const logo = await harness.app.request(
        "http://127.0.0.1:3334/api/v1/system/providers/scripted-agent/logo",
      );
      expect(logo.status).toBe(200);
      expect(logo.headers.get("content-type")).toBe("image/svg+xml");
      expect(logo.headers.get("x-content-type-options")).toBe("nosniff");
      expect(logo.headers.get("content-security-policy")).toBe(
        "default-src 'none'; style-src 'unsafe-inline'",
      );
      expect(await logo.text()).toBe(svg);
    });
  });

  it("refuses a declaration with no bridge to run on", async () => {
    await withTestHarness(async (harness) => {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-bridgeless-agent",
        serverSource: REGISTER_PROVIDER_SOURCE("bridgeless-agent"),
        withBridge: false,
      });
      const entry = await harness.pluginService.installPath(rootDir);

      expect(entry.status).toBe("error");
      expect(entry.statusDetail).toContain(
        'provider "bridgeless-agent" has no bridge to run on',
      );
      expect(harness.deps.providerRegistry.get("bridgeless-agent")).toBeNull();
      const providers = await listSystemProviderInfos(harness.deps, {});
      expect(providers.map((provider) => provider.id)).not.toContain(
        "bridgeless-agent",
      );
    });
  });

  it("rejects a live id claimed by another plugin as a load failure", async () => {
    await withTestHarness(async (harness) => {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-shadow-codex",
        serverSource: REGISTER_PROVIDER_SOURCE("codex"),
      });
      const entry = await harness.pluginService.installPath(rootDir);
      expect(entry.status).toBe("error");
      expect(entry.statusDetail).toContain(
        'Provider "codex" is already registered; a plugin cannot shadow an existing provider.',
      );
      expect(harness.deps.providerRegistry.get("codex")?.pluginId).toBe(
        "provider-codex",
      );
      const providers = await listSystemProviderInfos(harness.deps, {});
      expect(
        providers.filter((provider) => provider.id === "codex"),
      ).toHaveLength(1);
    });
  });
});
