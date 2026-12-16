import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createNodeBbSdk } from "@bb/sdk";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ServiceClient } from "@get-bb/plugin";
import type {
  FileBrowser,
  FilePreviews,
  FileEdits,
} from "@get-bb/plugin/workspace";
import { it, expect, vi } from "vitest";
import entry from "../fixtures/files.js";
import { buildServiceFixture } from "../helpers/service-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { withHarness } from "../helpers/harness.js";

type Clients = {
  browse: ServiceClient<typeof FileBrowser>;
  edits: ServiceClient<typeof FileEdits>;
  previews: ServiceClient<typeof FilePreviews>;
};
it("preserves file revisions, conflict results and previews through installed V1 and addressed services", () =>
  withHarness(async (h) => {
    const { hostId, repoDir: rootPath } = h;
    const root = h.server.config.dataDir;
    const request = createIntegrationFetch(h.server.localAuthorization);
    const { plugins } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: request,
    });
    const pluginId = "file-pilot";
    const dir = await buildServiceFixture(
      root,
      pluginId,
      "files",
      entry.services,
    );
    const v1Dir = await buildServiceFixture(
      root,
      "file-comparison",
      "files-v1",
    );
    const previous: PluginBbSdk["files"][] = [];
    const clients: Clients[] = [];
    vi.stubGlobal("__bbTestV1Files", (files: PluginBbSdk["files"]) =>
      previous.push(files),
    );
    vi.stubGlobal("__bbTestFiles", (value: Clients) => clients.push(value));
    try {
      for (const source of [v1Dir, dir]) {
        const installed = await plugins.install({ source: "path:" + source });
        expect(installed.status, installed.statusDetail ?? source).toBe(
          "running",
        );
      }
      const legacy = previous[0]!;
      const { browse, edits, previews } = clients[0]!;
      expect(Object.keys(browse).sort()).toEqual(["list", "listPaths", "read"]);
      expect(edits).not.toHaveProperty("create");
      expect(previews).not.toHaveProperty("read");
      const tracked = join(rootPath, "alpha.txt");
      const original = await browse.read(hostId, { path: tracked });
      expect(original).toEqual(await legacy.read({ hostId, path: tracked }));
      expect(original.content.trim()).toBe("alpha");
      await writeFile(tracked, "local change");
      const head = { path: tracked, rootPath, ref: "HEAD" };
      const committed = await browse.read(hostId, head);
      expect(committed).toEqual(await legacy.read({ hostId, ...head }));
      expect(committed.content.trim()).toBe("alpha");
      expect((await browse.read(hostId, { path: tracked })).content).toBe(
        "local change",
      );
      const folder = join(rootPath, "reports");
      const target = { rootPath, path: folder };
      expect(await edits.mkdir(hostId, target)).toEqual({
        ok: true,
        progress: "complete",
      });
      const path = join(folder, "daily.txt");
      const file = { rootPath, path };
      const content = "Progress";
      const digest = createHash("sha256").update(content).digest("hex");
      const fresh = { ...file, content, expectedSha256: null };
      const result = await edits.write(hostId, fresh);
      expect(result).toEqual({
        outcome: "written",
        sha256: digest,
        sizeBytes: content.length,
      });
      const conflict = { outcome: "conflict", currentSha256: digest };
      expect(await legacy.write({ hostId, ...fresh, content: "old" })).toEqual(
        conflict,
      );
      expect(await edits.write(hostId, { ...fresh, content: "new" })).toEqual(
        conflict,
      );
      expect(await readFile(path, "utf8")).toBe(content);
      const filter = {
        path: folder,
        includeHidden: true,
        excludeNames: ["scratch"],
        limit: 5,
      };
      const directory = join(folder, "archive");
      expect(await legacy.mkdir({ hostId, rootPath, path: directory })).toEqual(
        { ok: true, progress: "complete" },
      );
      const all = await browse.list(hostId, filter);
      expect(all).toEqual(await legacy.list({ hostId, ...filter }));
      expect(all.files.map((item) => item.name)).toEqual(["daily.txt"]);
      const query = { ...filter, includeFiles: true, includeDirectories: true };
      const paths = await browse.listPaths(hostId, query);
      expect(paths).toEqual(await legacy.listPaths({ hostId, ...query }));
      expect(paths.paths.map((item) => item.name).sort()).toEqual([
        "archive",
        "daily.txt",
      ]);
      const lease = { rootPath: folder, ttlMs: 60000 };
      const now = Date.now();
      const created = await previews.create(hostId, lease);
      const other = await legacy.createPreview({ hostId, ...lease });
      expect(created.baseUrl).not.toBe(other.baseUrl);
      for (const { expiresAtMs, baseUrl } of [created, other]) {
        expect(expiresAtMs).toBeGreaterThanOrEqual(now + lease.ttlMs);
        expect(expiresAtMs).toBeLessThanOrEqual(Date.now() + lease.ttlMs);
        const response = await request(
          new URL(baseUrl + "/daily.txt", h.serverUrl),
        );
        expect(response.status).toBe(200);
        expect(await response.text()).toBe(content);
      }
      await expect(
        previews.create(hostId, { ...lease, ttlMs: 5 }),
      ).rejects.toThrow();
      const update = await legacy.write({
        hostId,
        ...file,
        content: "updated",
        expectedSha256: digest,
      });
      expect(update.outcome).toBe("written");
      expect(
        await edits.write(hostId, { ...fresh, expectedSha256: digest }),
      ).toMatchObject({ outcome: "conflict" });
      const moved = join(directory, "daily.txt");
      expect(
        await edits.move(hostId, {
          sourcePath: path,
          destinationPath: moved,
          rootPath,
        }),
      ).toEqual({ ok: true, progress: "complete" });
      await expect(browse.read(hostId, file)).rejects.toMatchObject({
        status: 404,
      });
      expect((await browse.read(hostId, { path: moved })).content).toBe(
        "updated",
      );
      expect(
        await legacy.move({
          hostId,
          sourcePath: moved,
          destinationPath: path,
          rootPath,
        }),
      ).toEqual({ ok: true, progress: "complete" });
      await expect(
        edits.write(hostId, { ...fresh, mode: 0o1000 }),
      ).rejects.toThrow();
      await expect(
        edits.remove(hostId, { ...file, ...{ hostId } }),
      ).rejects.toThrow("first argument");
      await expect(
        browse.read(hostId, file, AbortSignal.abort()),
      ).rejects.toThrow();
      await expect(browse.read("missing-host", file)).rejects.toThrow();
      expect(await readFile(path, "utf8")).toBe("updated");
      expect(await legacy.remove({ hostId, ...file })).toEqual({
        ok: true,
        progress: "complete",
      });
      const bytes = Buffer.from([0, 255, 4, 137]);
      const nested = join(directory, "nested", "file.bin");
      expect(
        await edits.write(hostId, {
          rootPath,
          path: nested,
          content: bytes.toString("base64"),
          contentEncoding: "base64",
          expectedSha256: null,
          createParents: true,
        }),
      ).toMatchObject({ outcome: "written", sizeBytes: bytes.length });
      expect(await readFile(nested)).toEqual(bytes);
      await plugins.disable({ pluginId });
      expect(() =>
        edits.remove(hostId, { ...target, recursive: true }),
      ).toThrow();
      expect(() => browse.list(hostId, filter)).toThrow();
      expect(() => previews.create(hostId, lease)).toThrow();
      expect((await plugins.enable({ pluginId })).status).toBe("running");
      expect(
        await clients[1]!.edits.remove(hostId, { ...target, recursive: true }),
      ).toEqual({ ok: true, progress: "complete" });
      await expect(readFile(nested)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      vi.unstubAllGlobals();
    }
  }));
