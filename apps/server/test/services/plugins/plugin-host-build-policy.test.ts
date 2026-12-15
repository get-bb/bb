import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLUGIN_SDK_VERSION } from "@bb/domain";
import { createMigratedConnection } from "@bb/db/testing";
import { createServerErrorHandler } from "../../../src/errors.js";
import { hostArtifactFileResponse } from "../../../src/internal/host-artifact-response.js";
import { registerInternalPluginHostArtifactRoutes } from "../../../src/internal/plugin-host-artifacts.js";
import { createAiServiceRegistry } from "../../../src/services/ai/ai-service-registry.js";
import { PluginHostArtifactRegistry } from "../../../src/services/plugins/plugin-host-artifact-registry.js";
import {
  createPluginService,
  type PluginService,
} from "../../../src/services/plugins/plugin-service.js";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";
import { testLogger } from "../../helpers/test-app.js";

describe("mutable plugin host build policy", () => {
  let service: PluginService;
  let db: ReturnType<typeof createMigratedConnection>;
  let workDir: string;
  let rootDir: string;
  let artifactPath: string;
  let metaPath: string;
  let pluginHostArtifacts: PluginHostArtifactRegistry;

  function createService(appVersion: string): PluginService {
    return createPluginService({
      db,
      dataDir: join(workDir, "data"),
      appVersion,
      bundledPlugins: [],
      pluginHostArtifacts,
      aiServices: createAiServiceRegistry(),
      telemetry: createNoopTelemetryService(),
      logger: testLogger,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
    });
  }

  beforeEach(async () => {
    db = createMigratedConnection();
    workDir = await mkdtemp(join(tmpdir(), "bb-host-build-policy-"));
    pluginHostArtifacts = new PluginHostArtifactRegistry();
    service = createService("0.9.0");
    rootDir = join(workDir, "bb-plugin-host-policy");
    artifactPath = join(rootDir, "dist", "host.js");
    metaPath = join(rootDir, "dist", "host.meta.json");
    await mkdir(rootDir, { recursive: true });
    await writeFile(
      join(rootDir, "package.json"),
      JSON.stringify({
        name: "bb-plugin-host-policy",
        version: "0.1.0",
        bb: {
          name: "Host policy fixture",
          description: "Host build lifecycle fixture.",
          branding: { icon: "Zap" },
          server: "./server.ts",
          host: "./host.ts",
        },
      }),
    );
    await writeFile(
      join(rootDir, "server.ts"),
      "export default function plugin() {}",
    );
    const dependencyDir = join(workDir, "shared-dependency");
    await mkdir(dependencyDir, { recursive: true });
    await writeFile(
      join(dependencyDir, "package.json"),
      JSON.stringify({
        name: "shared-dependency",
        version: "1.0.0",
        type: "module",
        main: "./index.js",
      }),
    );
    await writeFile(
      join(dependencyDir, "index.js"),
      'export const marker = "dependency-initial";',
    );
    await mkdir(join(rootDir, "node_modules"), { recursive: true });
    await symlink(
      dependencyDir,
      join(rootDir, "node_modules", "shared-dependency"),
    );
    await writeFile(
      join(rootDir, "host.ts"),
      'import { marker } from "shared-dependency";\nexport default { experimental_apiVersion: 1, value: "initial", marker };',
    );
    const installed = await service.installPath(rootDir);
    expect(installed.status).toBe("running");
  });

  afterEach(async () => {
    await service.stop();
    db.$client.close();
    await rm(workDir, { recursive: true, force: true });
  });

  it.each(["reload", "restart"])(
    "reuses an unchanged host artifact on %s",
    async (operation) => {
      const before = await stat(artifactPath);
      const bytes = await readFile(artifactPath);
      if (operation === "restart") {
        await service.stop();
        await service.start();
      } else {
        expect((await service.reload("host-policy")).ok).toBe(true);
      }
      expect(
        service.list().find((entry) => entry.id === "host-policy")?.status,
      ).toBe("running");
      expect(await readFile(artifactPath)).toEqual(bytes);
      expect((await stat(artifactPath)).mtimeMs).toBe(before.mtimeMs);
    },
  );

  it.each(["source", "artifact", "metadata", "invalid metadata", "SDK"])(
    "rebuilds when the %s changes or disappears",
    async (target) => {
      if (target === "source") {
        await writeFile(
          join(rootDir, "host.ts"),
          'import { marker } from "shared-dependency";\nexport default { experimental_apiVersion: 1, value: "updated", marker };',
        );
      } else if (target === "artifact") {
        await rm(artifactPath);
      } else if (target === "metadata") {
        await rm(metaPath);
      } else {
        await writeFile(
          metaPath,
          target === "SDK"
            ? JSON.stringify({ sdkMajor: 0, sdkVersion: "0.0.0-stale" })
            : "not json",
        );
      }

      expect((await service.reload("host-policy")).ok).toBe(true);
      const metadata: unknown = JSON.parse(await readFile(metaPath, "utf8"));
      expect(metadata).toMatchObject({ sdkVersion: PLUGIN_SDK_VERSION });
      const artifact = await readFile(artifactPath, "utf8");
      expect(artifact).toContain(target === "source" ? "updated" : "initial");
    },
  );

  it("rebuilds when a bundled dependency outside the plugin root changes", async () => {
    await writeFile(
      join(workDir, "shared-dependency", "index.js"),
      'export const marker = "dependency-updated";',
    );

    await service.stop();
    await service.start();

    expect(await readFile(artifactPath, "utf8")).toContain(
      "dependency-updated",
    );
  });

  it("rebuilds when the artifact bytes no longer match the metadata", async () => {
    await appendFile(artifactPath, "\n");

    expect(await service.reload("host-policy")).toMatchObject({ ok: true });
    const metadata = JSON.parse(await readFile(metaPath, "utf8"));
    expect(metadata.artifactDigest).toBe(
      createHash("sha256")
        .update(await readFile(artifactPath))
        .digest("hex"),
    );
  });

  it("rebuilds after bb is upgraded", async () => {
    await service.stop();
    service = createService("0.9.1");
    await service.start();

    expect(JSON.parse(await readFile(metaPath, "utf8"))).toMatchObject({
      builtWith: { bbVersion: "0.9.1" },
    });
  });

  describe("served host artifact", () => {
    function servedDigest(): string {
      const artifact = pluginHostArtifacts.get("host-policy");
      if (artifact === undefined) throw new Error("no host artifact is served");
      return artifact.digest;
    }

    async function download(digest: string) {
      const app = new Hono();
      app.onError(createServerErrorHandler(testLogger));
      registerInternalPluginHostArtifactRoutes(app, { pluginHostArtifacts });
      const response = await app.request(`/plugins/host-policy/host/${digest}`);
      const body = Buffer.from(await response.arrayBuffer());
      return {
        status: response.status,
        digest: createHash("sha256").update(body).digest("hex"),
      };
    }

    it("finishes a download that started before two reloads", async () => {
      const served = pluginHostArtifacts.get("host-policy");
      if (served === undefined) throw new Error("no host artifact is served");
      const response = await hostArtifactFileResponse({
        path: served.path,
        byteLength: served.byteLength,
        headers: {},
      });
      for (const value of ["second", "third"]) {
        await writeFile(
          join(rootDir, "host.ts"),
          `export default { experimental_apiVersion: 1, value: "${value}" };`,
        );
        expect(await service.reload("host-policy")).toMatchObject({ ok: true });
      }
      expect(await snapshotNames()).not.toContain(`${served.digest}.js`);

      if (response === null) throw new Error("the download was refused");
      const body = Buffer.from(await response.arrayBuffer());
      expect(createHash("sha256").update(body).digest("hex")).toBe(
        served.digest,
      );
    });

    it("is deleted with its plugin", async () => {
      const path = pluginHostArtifacts.get("host-policy")?.path ?? "";
      expect((await stat(path)).isFile()).toBe(true);

      await service.remove("host-policy");

      await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    });

    async function snapshotNames(): Promise<string[]> {
      const key = createHash("sha256").update("host-policy").digest("hex");
      const names = await readdir(
        join(workDir, "data", "plugins", "runtime", "host", key),
      );
      return names.filter((name) => name !== "build.json");
    }

    it("stays the loaded one when an upgrade replaces the file on disk", async () => {
      const digest = servedDigest();
      const replacement = `${artifactPath}.next`;
      await writeFile(replacement, "export default {};");
      await rename(replacement, artifactPath);

      expect(await download(digest)).toEqual({ status: 200, digest });

      await rm(rootDir, { recursive: true });

      expect(await download(digest)).toEqual({ status: 200, digest });
    });

    it("stays the running one when a reload fails", async () => {
      const digest = servedDigest();
      await writeFile(
        join(rootDir, "host.ts"),
        'export default { experimental_apiVersion: 1, value: "next" };',
      );
      await writeFile(
        join(rootDir, "server.ts"),
        'export default function plugin() { throw new Error("broken"); }',
      );
      expect(await service.reload("host-policy")).toMatchObject({ ok: false });

      expect(servedDigest()).toBe(digest);
      expect(await download(digest)).toEqual({ status: 200, digest });
    });

    it("is the new one after a reload, without keeping every old one", async () => {
      for (const value of ["second", "third", "fourth"]) {
        await writeFile(
          join(rootDir, "host.ts"),
          `export default { experimental_apiVersion: 1, value: "${value}" };`,
        );
        expect(await service.reload("host-policy")).toMatchObject({ ok: true });
        const digest = servedDigest();
        expect(await download(digest)).toEqual({ status: 200, digest });
      }

      const names = await snapshotNames();
      expect(names).toContain(`${servedDigest()}.js`);
      expect(names.length).toBeLessThanOrEqual(2);
    });

    it("is restored when its stored copy is damaged", async () => {
      const digest = servedDigest();
      const path = pluginHostArtifacts.get("host-policy")?.path ?? "";
      await service.stop();
      await writeFile(path, "truncated");
      await service.start();

      expect(await download(digest)).toEqual({ status: 200, digest });
    });
  });
});
