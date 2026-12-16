import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setPluginKvValue, type DbConnection } from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import type { Logger } from "@bb/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAiServices,
  type AiServices,
} from "../../../src/services/ai/ai-services.js";
import { PluginHostArtifactRegistry } from "../../../src/services/plugins/plugin-host-artifact-registry.js";
import {
  createPluginService,
  type PluginService,
} from "../../../src/services/plugins/plugin-service.js";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";
import { testLogger } from "../../helpers/test-app.js";

const REPOSITORY = fileURLToPath(new URL("../../../../..", import.meta.url));

const OLD_PLUGIN = `
  export default function plugin(bb) {
    bb.experimental_aiServices.register({
      id: "old", displayName: "Old", complete: async (prompt) => "old " + prompt,
    });
  }
`;
const NEW_PLUGIN = `
  import { AiServices } from "@get-bb/plugin/experimental";
  import { definePlugin } from "@get-bb/plugin/server";
  export default definePlugin({
    inject: [AiServices],
    apply(ctx) {
      ctx.aiServices.register({
        id: "new", displayName: "New", complete: async (prompt) => "new " + prompt,
      });
      ctx.on("ai-services/changed", () => { globalThis.__bbChanges++; });
      globalThis.__bbComplete = (prompt) =>
        ctx.aiServices.complete({ task: "thread-title", prompt });
    },
  });
`;
const OTHER_PROVIDER = `
  import { AiServices } from "@get-bb/plugin/experimental";
  import { definePlugin } from "@get-bb/plugin/server";
  export default definePlugin({
    provides: [AiServices],
    apply(ctx) {
      const names = new Set();
      ctx.provide(AiServices, ({ plugin }) => ({
        register({ id }) {
          names.add(plugin + "/" + id);
          return { dispose: () => names.delete(plugin + "/" + id) };
        },
        available: () => names.size > 0,
        complete: async ({ prompt }) => ({
          ok: true,
          text: "other " + prompt + " " + [...names].sort().join(),
          service: { pluginId: "other", serviceId: "other", displayName: "Other" },
          durationMs: 1,
        }),
        list: async () => ({ selections: {}, services: [] }),
        select() {}, test() {}, transcribe() {},
      }));
    },
  });
`;

describe("AI services from a plugin", () => {
  let db: DbConnection;
  let workDir: string;
  let service: PluginService;
  let aiServices: AiServices;
  const changed = vi.fn<() => void>();

  async function write(id: string, source: string) {
    const dir = join(workDir, id);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "bb-plugin-" + id,
        version: "0.1.0",
        type: "module",
        bb: {
          name: id,
          description: "AI fixture.",
          branding: { icon: "Zap" },
          server: "./server.ts",
        },
      }),
    );
    await writeFile(join(dir, "server.ts"), source);
    return dir;
  }
  const bundled = (pluginId: string, rootDir: string) => ({
    name: pluginId,
    pluginId,
    autoInstall: true,
    defaultEnabled: true,
    rootDir,
  });
  const ask = async (prompt = "hi") => {
    const reply = await aiServices.complete({
      task: "thread-title",
      prompt,
      label: "test",
    });
    return reply.ok ? reply.text : reply.message;
  };

  beforeEach(async () => {
    changed.mockClear();
    vi.stubGlobal("__bbChanges", 0);
    vi.stubGlobal("__bbComplete", undefined);
    db = createMigratedConnection();
    workDir = await mkdtemp(join(tmpdir(), "bb-ai-provider-"));
    const modules = join(workDir, "node_modules");
    await mkdir(join(modules, "@get-bb"), { recursive: true });
    for (const name of ["@get-bb/plugin", "@get-bb/plugin-sdk"])
      await symlink(
        join(REPOSITORY, "apps/server/node_modules", name),
        join(modules, name),
        "junction",
      );
    aiServices = createAiServices({ changed });
    service = createPluginService({
      aiServices,
      telemetry: createNoopTelemetryService(),
      db,
      pluginHostArtifacts: new PluginHostArtifactRegistry(),
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: vi.fn(),
        onWatchedTargets: () => () => {},
        notifyPluginSignal: vi.fn(() => 0),
        notifySystem: () => {},
      },
      logger: testLogger as unknown as Logger,
      dataDir: join(workDir, "data"),
      appVersion: "0.9.0",
      bundledPlugins: [
        bundled("bb--ai-services", join(REPOSITORY, "plugins/ai-services")),
      ],
      loadTimeoutMs: 10_000,
    });
  });
  afterEach(async () => {
    await service.stop();
    vi.unstubAllGlobals();
    db.$client.close();
    await rm(workDir, { recursive: true, force: true });
  });

  it("serves bb, old plugins and new plugins, and swaps without a change in any of them", async () => {
    setPluginKvValue(
      db,
      "bb--ai-services",
      "selections",
      JSON.stringify({
        "thread-title": {
          mode: "service",
          pluginId: "old-ai",
          serviceId: "old",
        },
      }),
    );
    expect(await ask()).toBe("The AI services plugin is not running");
    await service.start();
    await service.installPath(await write("other-ai", OTHER_PROVIDER));
    await service.installPath(await write("old-ai", OLD_PLUGIN));
    await service.installPath(await write("new-ai", NEW_PLUGIN));
    expect(await ask()).toBe("old hi");
    const fromPlugin = () =>
      (
        Reflect.get(globalThis, "__bbComplete") as (
          prompt: string,
        ) => Promise<{ text: string }>
      )("yo");
    expect((await fromPlugin()).text).toBe("old yo");

    changed.mockClear();
    await aiServices.select({
      task: "thread-title",
      selection: { mode: "automatic" },
    });
    expect(await ask()).toBe("new hi");
    expect(changed).toHaveBeenCalled();
    expect(Reflect.get(globalThis, "__bbChanges")).toBeGreaterThan(0);

    expect(await service.useProvider("ai-services", "other-ai")).toBeNull();
    await vi.waitFor(async () =>
      expect(await ask()).toBe("other hi new-ai/new,old-ai/old"),
    );
    await vi.waitFor(async () =>
      expect((await fromPlugin()).text).toBe("other yo new-ai/new,old-ai/old"),
    );

    await service.setEnabled("old-ai", false);
    expect(await ask()).toBe("other hi new-ai/new");

    expect(await service.useProvider("ai-services", null)).toBeNull();
    await vi.waitFor(async () => expect(await ask()).toBe("new hi"));

    await service.setEnabled("bb--ai-services", false);
    expect(await ask()).toBe("The AI services plugin is not running");
    expect(
      (await service.list()).find(({ id }) => id === "other-ai")?.statusDetail,
    ).toContain("bb plugin use ai-services other-ai");
    expect(await service.useProvider("ai-services", "other-ai")).toBeNull();
    await vi.waitFor(async () =>
      expect(await ask()).toBe("other hi new-ai/new"),
    );
  }, 40_000);
});
