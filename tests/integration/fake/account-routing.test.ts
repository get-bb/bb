import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { getPluginKvValue, setPluginKvValue } from "@bb/db";
import { buildRetry } from "@bb/plugin-pilots/retry";
import { createNodeBbSdk } from "@bb/sdk";
import { expect, it, vi } from "vitest";
import pool from "../fixtures/pool-routing.js";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { withHarness } from "../helpers/harness.js";
import { removePathWithRetry } from "../helpers/remove-path.js";
import { rateLimitFixture } from "../helpers/retry.js";
import { scaleTimeoutMs } from "../helpers/time.js";

const poolId = "pool-routing";
const retryId = "provider-retry-pilot";
async function buildPool(dir: string, preview: boolean) {
  const pkg = {
    name: "bb-plugin-" + poolId,
    version: "1.0.0",
    type: "module",
    bb: {
      name: "Pool routing",
      description: "Test availability",
      branding: { icon: "Layers" },
      server: "./dist/server.js",
    },
  };
  await mkdir(dir);
  await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
  const toolchain = await resolvePluginBuildToolchain(dir, {
    onFetchStart() {
      throw Error("Expected workspace toolchain");
    },
  });
  await buildPluginServer(dir, INTEGRATION_APP_VERSION, toolchain, {
    validatedConfig: {
      packageName: pkg.name,
      pluginVersion: pkg.version,
      serverEntry: join(
        import.meta.dirname,
        "../fixtures",
        preview ? "pool-routing-preview.ts" : "pool-routing.ts",
      ),
    },
    serviceManifest: preview ? undefined : pool.services,
    runtimeImports: {
      "@get-bb/plugin-sdk": {
        path: join(
          import.meta.dirname,
          "../../../packages/plugin-sdk/src/rpc-contract.ts",
        ),
      },
    },
    hostProvidedZod: false,
  });
}
it("respects Account Pool routes with either installed retry entry and reattaches after optional withdrawal", () =>
  withHarness(async (h) => {
    const root = h.server.config.dataDir;
    const paths = (id: string) => ({
      dir: join(root, id),
      next: join(root, id + "-next"),
      old: join(root, id + "-old"),
    });
    const retry = paths(retryId);
    const routing = paths(poolId);
    const { plugins, threads } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: createIntegrationFetch(h.server.localAuthorization),
    });
    const fail = await rateLimitFixture(h);
    const timeout = scaleTimeoutMs(10000);
    const assertLive = (row: Awaited<ReturnType<typeof plugins.install>>) =>
      expect(row.status, row.statusDetail ?? row.id).toBe("running");
    const queue = (threadId: string) => threads.queue.list({ threadId });
    async function simulate(
      provider: string | null,
      model: string,
      hours: number,
      expected: object,
    ) {
      const { threadId } = fail(hours, {
        model,
        prepare(id) {
          if (provider)
            setPluginKvValue(
              h.db,
              poolId,
              "retry-route:" + id,
              JSON.stringify(provider),
            );
        },
      });
      await vi.waitFor(
        () => {
          const diagnostic: unknown = JSON.parse(
            getPluginKvValue(h.db, retryId, "decision:" + threadId) ?? "null",
          );
          expect(diagnostic).toMatchObject(expected);
        },
        { timeout },
      );
      return threadId;
    }
    const expectBlocked = async () => {
      const now = Date.now();
      const threadId = await simulate("claude", "sample-sonnet", 8, {
        availability: { kind: "blocked" },
        decision: { kind: "retry", reason: "Rate limited" },
      });
      const rows = await queue(threadId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.sendAt).toBeGreaterThanOrEqual(now + 3600000 + 15000);
      expect(rows[0]?.sendAt).toBeLessThan(Date.now() + 3600000 + 45000);
      return { threadId, rows };
    };
    const expectUnavailable = async () => {
      const id = await simulate("codex", "sample-other", 1, {
        availability: { kind: "unavailable", reason: "reset-unknown" },
        decision: { kind: "decline", reason: "pool-unavailable" },
      });
      expect(await queue(id)).toEqual([]);
    };
    const expectLocal = async (provider: string | null) => {
      const id = await simulate(provider, "sample-other", 8, {
        availability: { kind: "not-routed" },
        decision: { kind: "decline", reason: "beyond-maximum-wait" },
      });
      expect(await queue(id)).toEqual([]);
    };
    async function swap(restore: boolean) {
      for (const pluginId of [retryId, poolId])
        await plugins.disable({ pluginId });
      for (const pluginId of [poolId, retryId]) {
        const { dir, next, old } = paths(pluginId);
        await removePathWithRetry(dir);
        await copy(restore ? old : next, dir);
        assertLive(await plugins.enable({ pluginId }));
      }
    }
    const copy = (from: string, to: string) =>
      cp(from, to, { recursive: true, errorOnExist: true, force: false });
    await buildPool(routing.old, true);
    await buildPool(routing.next, false);
    await buildRetry(retry.old, INTEGRATION_APP_VERSION, "preview");
    await buildRetry(retry.next, INTEGRATION_APP_VERSION);
    for (const { dir, old } of [routing, retry]) {
      await copy(old, dir);
      assertLive(await plugins.install({ source: "path:" + dir }));
    }
    const first = await expectBlocked();
    await expectUnavailable();
    await expectLocal(null);
    await swap(false);
    await expectUnavailable();
    await expectLocal("bad-route");
    const second = await expectBlocked();
    await plugins.disable({ pluginId: poolId });
    await expectLocal("codex");
    assertLive(await plugins.enable({ pluginId: poolId }));
    await expectUnavailable();
    await plugins.disable({ pluginId: retryId });
    assertLive(await plugins.enable({ pluginId: retryId }));
    await expectUnavailable();
    await swap(true);
    await expectUnavailable();
    for (const { threadId, rows } of [first, second])
      expect(await queue(threadId)).toEqual(rows);
  }));
