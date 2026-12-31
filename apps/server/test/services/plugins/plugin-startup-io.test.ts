import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it, vi } from "vitest";
import { upsertInstalledPlugin } from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { createAiServices } from "../../../src/services/ai/ai-services.js";
import * as bundles from "../../../src/services/plugins/app-bundle.js";
import * as manifests from "../../../src/services/plugins/manifest.js";
import { createPluginService } from "../../../src/services/plugins/plugin-service.js";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";
import { testLogger } from "../../helpers/test-app.js";

it("overlaps a bounded number of startup reads, reads each identity once and activates in order", async () => {
  const db = createMigratedConnection();
  const dir = await mkdtemp(join(tmpdir(), "bb-startup-"));
  const trace = join(dir, "activations");
  const ids = Array.from({ length: 8 }, (_, i) => "probe-" + i);
  const service = createPluginService({
    aiServices: createAiServices({ changed: () => {} }),
    telemetry: createNoopTelemetryService(),
    db,
    hub: {
      getDaemonSessionIdForHost: () => null,
      notifyPluginChanged: () => {},
      onWatchedTargets: () => () => {},
      notifyPluginSignal: () => 0,
      notifySystem: () => {},
    },
    logger: testLogger,
    dataDir: join(dir, "data"),
    appVersion: "0.9.0",
    bundledPlugins: [],
  });
  try {
    for (const id of [...ids].reverse()) {
      const rootDir = join(dir, id);
      await mkdir(rootDir);
      await writeFile(
        join(rootDir, "package.json"),
        JSON.stringify({
          name: "bb-plugin-" + id,
          version: "0.1.0",
          type: "module",
          bb: {
            name: id,
            description: "Startup fixture",
            branding: { icon: "./icon.svg" },
            server: "./server.js",
          },
        }),
      );
      await writeFile(
        join(rootDir, "icon.svg"),
        '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>',
      );
      await writeFile(
        join(rootDir, "server.js"),
        `
        import { appendFileSync } from "node:fs";
        export default function plugin() {
          appendFileSync(${JSON.stringify(trace)}, "${id}\\n");
        }
      `,
      );
      upsertInstalledPlugin(db, {
        id,
        source: "path:" + rootDir,
        provenance: { kind: "direct" },
        sourceIntent: { kind: "path", canonicalPath: rootDir },
        exactResolution: { kind: "path" },
        updateState: {
          lastCheckAt: null,
          availableCompatibleVersion: null,
          newestIncompatibleVersion: null,
          statusDetail: null,
        },
        activeArtifactId: null,
        rootDir,
        version: "0.1.0",
        enabled: true,
      });
    }
    let active = 0;
    let peak = 0;
    const read = manifests.readPluginManifest;
    const manifest = vi
      .spyOn(manifests, "readPluginManifest")
      .mockImplementation(async (root) => {
        peak = Math.max(peak, ++active);
        try {
          return await read(root);
        } finally {
          active--;
        }
      });
    const branding = vi.spyOn(bundles, "loadPluginBrandingAssets");
    await service.start();
    expect((await readFile(trace, "utf8")).trim().split("\n")).toEqual(ids);
    expect
      .soft(manifest.mock.calls.map(([root]) => basename(root)).sort())
      .toEqual(ids);
    expect.soft(branding.mock.calls.map(([id]) => id).sort()).toEqual(ids);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(ids.length);
  } finally {
    vi.restoreAllMocks();
    await service.stop();
    db.$client.close();
    await rm(dir, { recursive: true, force: true });
  }
});
