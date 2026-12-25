import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listSystemProviderInfos } from "../../../src/services/system/execution-options.js";
import {
  type TestAppHarness,
  withTestHarness,
} from "../../helpers/test-app.js";

const HOST_SOURCE = `
  export default {
    experimental_apiVersion: 1,
    contract: {},
    handlers: {},
  };
`;

const REGISTER_AI_SERVICE_SOURCE = (id: string): string => `
  export default function plugin(bb: any) {
    bb.experimental_aiServices.register({
      id: ${JSON.stringify(id)},
      displayName: "Acme AI",
      complete: async (prompt) => prompt.toUpperCase(),
      transcribe: async (audio) => "heard " + audio.name,
      status: async () => ({ ready: true }),
    });
  }
`;

const REGISTER_AI_SERVICE_AND_PROVIDER_SOURCE = (
  id: string,
  order: "service-first" | "provider-first",
): string => {
  const service = `
    bb.experimental_aiServices.register({
      id: ${JSON.stringify(id)},
      displayName: "Acme AI",
      complete: async () => "reply",
    });`;
  const provider = `
    bb.providers.register({
      id: ${JSON.stringify(id)},
      displayName: "Acme Agent",
      icon: "./icons/agent.svg",
      maintenance: { health: true, usage: true, installation: false },
      capabilities: {
        supportsServiceTier: false,
        supportsNativeUserQuestion: false,
        fork: "tip",
        supportsManualCompaction: false,
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ["accept-edits", "full"],
        reasoningLevels: ["low", "medium", "high"],
      },
      composerActions: ["plan"],
    });`;
  return `
  export default function plugin(bb: any) {
    ${order === "service-first" ? service + provider : provider + service}
  }
`;
};

async function writePlugin(
  dir: string,
  options: { name: string; serverSource: string; withHost?: boolean },
): Promise<string> {
  const withHost = options.withHost ?? true;
  const rootDir = join(dir, options.name);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: options.name,
      version: "0.1.0",
      bb: {
        name: "AI service fixture",
        description: "AI service registration fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
        ...(withHost ? { host: "./host.ts" } : {}),
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), options.serverSource);
  if (withHost) {
    await writeFile(join(rootDir, "host.ts"), HOST_SOURCE);
  }
  return rootDir;
}

async function services(harness: TestAppHarness) {
  return (await harness.deps.aiServices.list()).services;
}

async function withPluginHarness(
  run: (harness: TestAppHarness, workDir: string) => Promise<void>,
): Promise<void> {
  const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-ai-service-test-"));
  try {
    await withTestHarness((harness) => run(harness, workDir));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

describe("bb.experimental_aiServices.register (server)", () => {
  it("lands the service when the load commits and removes it when the plugin is disabled", async () => {
    await withPluginHarness(async (harness, workDir) => {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-acme-ai",
        serverSource: REGISTER_AI_SERVICE_SOURCE("acme-ai"),
        withHost: false,
      });
      const entry = await harness.pluginService.installPath(rootDir);
      expect(entry.status).toBe("running");
      expect(await services(harness)).toEqual([
        {
          id: "acme-ai",
          displayName: "Acme AI",
          pluginId: "acme-ai",
          tasks: ["thread-title", "commit-message", "voice"],
          automaticRank: 0,
          status: { ready: true },
        },
      ]);
      await expect(
        harness.deps.aiServices.complete({
          task: "thread-title",
          prompt: "hi",
          label: "test",
        }),
      ).resolves.toMatchObject({ ok: true, text: "HI" });
      await expect(
        harness.deps.aiServices.transcribe({
          file: new File(["a"], "clip.webm"),
        }),
      ).resolves.toEqual({ text: "heard clip.webm" });
      await harness.pluginService.setEnabled("acme-ai", false);
      expect(await services(harness)).toEqual([]);
    });
  });

  it("fails the load of a plugin whose service answers nothing", async () => {
    await withPluginHarness(async (harness, workDir) => {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-empty-ai",
        serverSource: `
          export default function plugin(bb: any) {
            bb.experimental_aiServices.register({ id: "empty-ai", displayName: "Empty" });
          }
        `,
        withHost: false,
      });
      const entry = await harness.pluginService.installPath(rootDir);
      expect(entry.status).toBe("error");
      expect(entry.statusDetail).toContain(
        'AI service "empty-ai" must declare complete, transcribe, or both',
      );
      expect(await services(harness)).toEqual([]);
    });
  });

  it("fails the load on the host build error for a plugin that registers only an AI service", async () => {
    await withPluginHarness(async (harness, workDir) => {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-broken-host-ai",
        serverSource: REGISTER_AI_SERVICE_SOURCE("broken-host-ai"),
      });
      await writeFile(
        join(rootDir, "host.ts"),
        'import "missing-host-runtime";\n',
      );
      const entry = await harness.pluginService.installPath(rootDir);
      expect(entry.status).toBe("error");
      expect(entry.statusDetail).toContain("Could not resolve");
      expect(await services(harness)).toEqual([]);
      expect(await services(harness)).toEqual([]);
    });
  });

  it.each(["service-first", "provider-first"] as const)(
    "keeps the provider listed as unavailable when the host entry of a plugin that also registers an AI service fails to build (%s)",
    async (order) => {
      await withPluginHarness(async (harness, workDir) => {
        const id = `dual-${order}`;
        const rootDir = await writePlugin(workDir, {
          name: `bb-plugin-${id}`,
          serverSource: REGISTER_AI_SERVICE_AND_PROVIDER_SOURCE(id, order),
        });
        await writeFile(
          join(rootDir, "host.ts"),
          'import "missing-host-runtime";\n',
        );
        const entry = await harness.pluginService.installPath(rootDir);
        expect(entry.status).toBe("error");
        expect(entry.statusDetail).toContain("Could not resolve");
        expect(harness.deps.providerRegistry.get(id)?.info).toEqual(
          expect.objectContaining({
            id,
            displayName: "Acme Agent",
            available: false,
          }),
        );
        expect(
          (await listSystemProviderInfos(harness.deps, {})).find(
            (provider) => provider.id === id,
          ),
        ).toEqual(expect.objectContaining({ available: false }));
        expect(await services(harness)).toEqual([]);
        expect(await services(harness)).toEqual([]);

        await writeFile(join(rootDir, "host.ts"), HOST_SOURCE);
        await harness.pluginService.reload(entry.id);
        expect(
          harness.pluginService.list().find((plugin) => plugin.id === entry.id)
            ?.status,
        ).toBe("running");
        expect(harness.deps.providerRegistry.get(id)?.info.available).toBe(
          true,
        );
        expect(
          harness.deps.providerRegistry
            .list()
            .filter((provider) => provider.info.id === id),
        ).toHaveLength(1);
        expect(await services(harness)).toMatchObject([
          { pluginId: entry.id, id, displayName: "Acme AI" },
        ]);

        await harness.pluginService.setEnabled(entry.id, false);
        expect(harness.deps.providerRegistry.get(id)).toBeNull();
        expect(await services(harness)).toEqual([]);
      });
    },
  );

  it("lets two plugins register the same service id without shadowing each other", async () => {
    await withPluginHarness(async (harness, workDir) => {
      const first = await harness.pluginService.installPath(
        await writePlugin(workDir, {
          name: "bb-plugin-first-ai",
          serverSource: REGISTER_AI_SERVICE_SOURCE("codex"),
        }),
      );
      const second = await harness.pluginService.installPath(
        await writePlugin(workDir, {
          name: "bb-plugin-second-ai",
          serverSource: REGISTER_AI_SERVICE_SOURCE("codex"),
        }),
      );
      expect(first.status).toBe("running");
      expect(second.status).toBe("running");
      expect(
        (await services(harness)).map((service) => [
          service.pluginId,
          service.id,
        ]),
      ).toEqual([
        ["first-ai", "codex"],
        ["second-ai", "codex"],
      ]);

      await harness.pluginService.setEnabled("first-ai", false);
      expect(await services(harness)).toMatchObject([
        { pluginId: "second-ai" },
      ]);
    });
  });

  it("fails the load of a plugin that registers one id twice", async () => {
    await withPluginHarness(async (harness, workDir) => {
      const entry = await harness.pluginService.installPath(
        await writePlugin(workDir, {
          name: "bb-plugin-twice-ai",
          serverSource: `
            export default function plugin(bb: any) {
              const complete = async () => "reply";
              bb.experimental_aiServices.register({ id: "twice", displayName: "Twice", complete });
              bb.experimental_aiServices.register({ id: "twice", displayName: "Twice again", complete });
            }
          `,
          withHost: false,
        }),
      );
      expect(entry.status).toBe("error");
      expect(entry.statusDetail).toContain(
        'AI service "twice" is already registered by this plugin.',
      );
      expect(await services(harness)).toEqual([]);
    });
  });

  it("fails the load of a plugin whose service id is a selection mode", async () => {
    await withPluginHarness(async (harness, workDir) => {
      const entry = await harness.pluginService.installPath(
        await writePlugin(workDir, {
          name: "bb-plugin-reserved-ai",
          serverSource: REGISTER_AI_SERVICE_SOURCE("automatic"),
          withHost: false,
        }),
      );
      expect(entry.status).toBe("error");
      expect(entry.statusDetail).toContain(
        'AI service id "automatic" is reserved',
      );
    });
  });
});
