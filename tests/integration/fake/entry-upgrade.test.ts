import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getPluginKvValue } from "@bb/db";
import { createNodeBbSdk } from "@bb/sdk";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import {
  archiveId as pluginId,
  buildUpgrade,
  releases,
  upgradeBundle,
  type Release,
} from "../helpers/entry-upgrade.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { withHarness } from "../helpers/harness.js";

it("upgrades one entry at a time on a path install and restores the original V1 files, settings and callers", async () => {
  await withHarness(async (h) => {
    const base = h.serverUrl;
    const request = createIntegrationFetch(h.server.localAuthorization);
    const sdk = createNodeBbSdk({ baseUrl: base, fetch: request });
    const { plugins } = sdk;
    const root = h.server.config.dataDir;
    const journal = join(root, "upgrade.log");
    const active = join(root, "installed");
    const folder = (release: Release) => join(root, release);
    await writeFile(journal, "");
    const events = async () =>
      (await readFile(journal, "utf8")).trim().split("\n");
    for (const release of releases)
      await buildUpgrade(folder(release), release, h.hostId, journal);
    const [v1, worker, server, app] = releases;
    const call = (method: string, input: string | number = "") =>
      plugins.callRpc({ pluginId, method, input, outputSchema: z.string() });
    const read = () =>
      plugins.experimental_callService({
        contractId: "archive/messages",
        member: "current",
        providerId: pluginId,
      });
    const cli = async () => {
      const response = await request(base + "/api/v1/plugins/archive/cli", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ argv: ["show"] }),
      });
      expect(response.status).toBe(200);
      return await response.json();
    };
    const snapshot = async () => {
      const entry = (await plugins.list()).plugins.find(
        (p) => p.id === pluginId,
      )!;
      expect(entry.status, entry.statusDetail ?? "Missing archive").toBe(
        "running",
      );
      expect(entry.cliCommand?.name).toBe("archive");
      return entry.app.bundle!;
    };
    const original = await readFile(join(folder(v1), "server.mjs"));
    await rename(folder(v1), active);
    const first = await plugins.install({ source: "path:" + active });
    expect(first.status, first.statusDetail ?? "V1 install").toBe("running");
    expect(first.id).toBe(pluginId);
    expect(await call("current")).toBe("Before: empty");
    await plugins.updateSettings({ pluginId, values: { label: "After" } });
    const expectedName = (await sdk.hosts.get({ hostId: h.hostId })).name;
    let saved = "empty";
    const trace: string[] = [];
    const sequence = [v1, worker, server, app, v1] as const;
    for (const [index, version] of sequence.entries()) {
      const bundle = await snapshot();
      if (version === v1) expect(bundle.hash).toBe(first.app.bundle?.hash);
      expect(bundle.compatible).toBe(true);
      expect(bundle.lazyChunkUrls.length).toBeGreaterThan(0);
      const bytes = await (await request(base + bundle.jsUrl)).text();
      expect(bytes).toContain(
        await upgradeBundle(version === app ? "0.6.324" : "0.6.304"),
      );
      for (const url of [...bundle.staticChunkUrls, ...bundle.lazyChunkUrls]) {
        const response = await request(base + url);
        expect(response.status).toBe(200);
        expect((await response.text()).length).toBeGreaterThan(0);
      }
      expect(await call("current")).toBe("After: " + saved);
      expect(await call("echo", "old")).toBe("old");
      await expect(call("echo", 1)).rejects.toThrow();
      expect(await call("lookup", h.hostId)).toBe(expectedName);
      expect(await cli()).toMatchObject({
        exitCode: 0,
        stdout: "After: " + saved,
      });
      if (version === app || version === server)
        expect(await read()).toBe("After: " + saved);
      else await expect(read()).rejects.toThrow();
      saved = "value-" + trace.length;
      trace.push(version + " write " + saved);
      expect(await call("save", saved)).toBe("After: " + saved);
      expect(JSON.parse(getPluginKvValue(h.db, pluginId, "message")!)).toBe(
        saved,
      );
      if (version === app || version === server)
        expect(await read()).toBe("After: " + saved);
      await plugins.disable({ pluginId });
      await expect(call("echo", "retired")).rejects.toThrow();
      await expect(read()).rejects.toThrow();
      await vi.waitFor(
        async () =>
          expect(
            (await events()).filter((x) => x.endsWith(" worker-stop")),
          ).toHaveLength(trace.length),
        { timeout: 10000 },
      );
      await rename(active, folder(version));
      const next = sequence[index + 1];
      if (next) {
        await rename(folder(next), active);
        await plugins.enable({ pluginId });
      }
    }
    const log = await events();
    expect(log.filter((x) => x.includes(" write "))).toEqual(trace);
    for (const event of ["start", "dispose"]) {
      expect(log.filter((line) => line.endsWith(" " + event))).toEqual(
        sequence.map((release) => release + " " + event),
      );
    }
    expect(log.filter((line) => line.endsWith(" install"))).toEqual([
      v1 + " install",
    ]);
    expect(
      log
        .filter((x) => x.endsWith(" worker-start"))
        .map((x) => x.split(" ")[0]),
    ).toEqual(["0.6.304", "0.6.324", "0.6.324", "0.6.324", "0.6.304"]);
    expect(await readFile(join(folder(v1), "server.mjs"))).toEqual(original);
  });
}, 90000);
