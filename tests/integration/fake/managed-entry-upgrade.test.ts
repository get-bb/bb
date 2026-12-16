import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getPluginKvValue } from "@bb/db";
import { createNodeBbSdk } from "@bb/sdk";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import {
  archiveId as pluginId,
  upgradeName,
  upgradeBundle,
} from "../helpers/entry-upgrade.js";
import { withUpgradeRegistry } from "../helpers/upgrade-registry.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { withHarness } from "../helpers/harness.js";

it("restores the previous mixed npm installation after a worker digest mismatch", async () => {
  await withHarness(async (h) => {
    const root = h.server.config.dataDir;
    const journal = join(root, "upgrade.log");
    await writeFile(journal, "");
    const request = createIntegrationFetch(h.server.localAuthorization);
    const sdk = createNodeBbSdk({ baseUrl: h.serverUrl, fetch: request });
    const { plugins } = sdk;
    const call = (method: string, input: string | number = "") =>
      plugins.callRpc({ pluginId, method, input, outputSchema: z.string() });
    const read = () =>
      plugins.experimental_callService({
        contractId: "archive/messages",
        member: "current",
        providerId: pluginId,
      });
    const events = async () =>
      (await readFile(journal, "utf8")).trim().split("\n");
    await withUpgradeRegistry(root, h.hostId, journal, async () => {
      const name = (await sdk.hosts.get({ hostId: h.hostId })).name;
      const preview = await plugins.install({
        source: "npm:" + upgradeName + "@0.9.0",
      });
      expect(preview.status, preview.statusDetail ?? "Preview").toBe("running");
      for (let i = 0; i < 2; i++) {
        if (i) await plugins.reload({ pluginId });
        expect(await call("lookup", h.hostId)).toBe(name);
        await expect(call("lookup", 1)).rejects.toThrow();
        await expect(read()).rejects.toThrow();
      }
      await plugins.remove({ pluginId });
      await expect(call("lookup", h.hostId)).rejects.toThrow();
      const installed = await plugins.install({
        source: "npm:" + upgradeName + "@1.0.x",
      });
      expect(installed.status, installed.statusDetail ?? "V1 install").toBe(
        "running",
      );
      expect(installed.version).toBe("1.0.0");
      await plugins.updateSettings({ pluginId, values: { label: "Retained" } });
      expect(await call("save", "first")).toBe("Retained: first");
      await expect(read()).rejects.toThrow();
      const updated = await plugins.applyUpdate({
        pluginId,
        range: "1.3.x",
        expectedVersion: "1.3.0",
      });
      expect(updated, updated.detail).toMatchObject({
        applied: true,
        outcome: "updated",
      });
      const current = async () => {
        const entry = (await plugins.list()).plugins.find(
          (p) => p.id === pluginId,
        )!;
        expect(entry.status, entry.statusDetail ?? "Mixed npm install").toBe(
          "running",
        );
        expect(entry.version).toBe("1.3.0");
        expect(await call("lookup", h.hostId)).toBe(name);
        expect(await call("echo", "old")).toBe("old");
        await expect(call("echo", 1)).rejects.toThrow();
        const app = entry.app.bundle!;
        expect(app.lazyChunkUrls.length).toBeGreaterThan(0);
        for (const url of [...app.staticChunkUrls, ...app.lazyChunkUrls]) {
          const chunk = await request(h.serverUrl + url);
          expect(chunk.status).toBe(200);
        }
        const bundle = await request(h.serverUrl + app.jsUrl);
        expect(await bundle.text()).toContain(await upgradeBundle("0.6.324"));
        return app.hash;
      };
      const hash = await current();
      expect(hash).not.toBe(installed.app.bundle?.hash);
      expect(await read()).toBe("Retained: first");
      expect(await call("save", "second")).toBe("Retained: second");
      const rejected = await plugins.applyUpdate({
        pluginId,
        range: "1.4.x",
        expectedVersion: "1.4.0",
      });
      expect(rejected, rejected.detail).toMatchObject({
        applied: false,
        outcome: "rolled-back",
        detail: expect.stringContaining("digest"),
      });
      const restored = (await plugins.list()).plugins.find(
        (p) => p.id === pluginId,
      )!;
      expect(restored.updateState?.lastFailure).toMatchObject({
        version: "1.4.0",
        detail: expect.stringContaining("digest"),
      });
      expect(await current()).toBe(hash);
      expect(await read()).toBe("Retained: second");
      expect(await call("save", "third")).toBe("Retained: third");
      expect(JSON.parse(getPluginKvValue(h.db, pluginId, "message")!)).toBe(
        "third",
      );
      await plugins.disable({ pluginId });
      await vi.waitFor(
        async () =>
          expect(
            (await events()).filter((x) => x.endsWith(" worker-stop")),
          ).toEqual([
            "0.6.304 worker-stop",
            "0.6.324 worker-stop",
            "0.6.324 worker-stop",
          ]),
        { timeout: 10000 },
      );
      expect((await events()).some((x) => x.startsWith("1.4.0 "))).toBe(false);
      expect((await events()).filter((x) => x.includes(" write "))).toEqual([
        "1.0.0 write first",
        "1.3.0 write second",
        "1.3.0 write third",
      ]);
    });
  });
}, 150000);
