import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createNodeBbSdk } from "@bb/sdk";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ServiceClient } from "@get-bb/plugin";
import type {
  Projects,
  ProjectEdits,
  ProjectSources,
} from "@get-bb/plugin/projects";
import { it, expect, vi } from "vitest";
import entry from "../fixtures/projects.js";
import { buildServiceFixture } from "../helpers/service-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { withHarness, startHarnessDaemon } from "../helpers/harness.js";

type Clients = {
  projects: ServiceClient<typeof Projects>;
  edits: ServiceClient<typeof ProjectEdits>;
  sources: ServiceClient<typeof ProjectSources>;
};
it("preserves project order, default checkout and source folders across two disposable machines and installed generations", () =>
  withHarness(async (h) => {
    const { hostId, repoDir: path } = h;
    const root = h.server.config.dataDir;
    const { plugins } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: createIntegrationFetch(h.server.localAuthorization),
    });
    const pluginId = "project-pilot";
    const dir = await buildServiceFixture(
      root,
      pluginId,
      "projects",
      entry.services,
    );
    const v1Dir = await buildServiceFixture(
      root,
      "project-comparison",
      "projects-v1",
    );
    const previous: PluginBbSdk["projects"][] = [];
    const clients: Clients[] = [];
    const peer = await startHarnessDaemon(
      join(root, "peer"),
      h.server,
      h.serverUrl,
    );
    try {
      vi.stubGlobal("__bbTestV1Projects", (projects: PluginBbSdk["projects"]) =>
        previous.push(projects),
      );
      vi.stubGlobal("__bbTestProjects", (value: Clients) =>
        clients.push(value),
      );
      for (const source of [v1Dir, dir]) {
        const installed = await plugins.install({ source: "path:" + source });
        expect(installed.status, installed.statusDetail ?? source).toBe(
          "running",
        );
      }
      const legacy = previous[0]!;
      const { projects, edits, sources } = clients[0]!;
      const other = join(root, "other");
      const extra = join(root, "extra");
      const moved = join(root, "moved");
      for (const folder of [other, extra, moved]) await mkdir(folder);
      const alpha = await edits.create(hostId, { name: "Alpha", path });
      const projectId = alpha.id;
      expect(alpha).toMatchObject({
        kind: "standard",
        name: "Alpha",
        sources: [{ hostId, isDefault: true }],
      });
      const sourceId = alpha.sources[0]!.id;
      const original = { type: "local_path" as const, hostId, path };
      expect(
        await legacy.create({ name: "Duplicate", source: original }),
      ).toEqual(alpha);
      const beta = await legacy.create({
        name: "Beta",
        source: { ...original, path: other },
      });
      expect(await projects.get(beta.id)).toEqual(beta);
      expect(await projects.list()).toEqual(await legacy.list());
      const personal = { includePersonal: true };
      const listing = await projects.list(personal);
      expect(listing).toEqual(await legacy.list(personal));
      const owner = listing.find((row) => row.kind === "personal");
      if (!owner) throw Error("Missing personal project");
      await expect(edits.delete(owner.id)).rejects.toMatchObject({
        status: 409,
      });
      expect(await edits.rename(projectId, "Renamed")).toMatchObject({
        id: projectId,
        name: "Renamed",
      });
      expect(await projects.get(projectId)).toEqual(
        await legacy.get({ projectId }),
      );
      const order = await edits.reorder(projectId, {
        previousProjectId: beta.id,
        nextProjectId: null,
      });
      expect(order.map((item) => item.id)).toEqual([beta.id, projectId]);
      expect(await legacy.list()).toEqual(order);
      await expect(sources.remove(projectId, sourceId)).rejects.toMatchObject({
        status: 409,
      });
      const local = { type: "local_path" as const, path };
      const secondary = await sources.add(peer.hostId, projectId, local);
      expect(secondary).toMatchObject({
        hostId: peer.hostId,
        isDefault: false,
      });
      await expect(
        sources.add(peer.hostId, projectId, { type: "clone" }),
      ).rejects.toMatchObject({ status: 409 });
      expect(
        await sources.update(projectId, secondary.id, { isDefault: true }),
      ).toMatchObject({ id: secondary.id, isDefault: true });
      expect(
        (await legacy.get({ projectId })).sources.find((item) => item.isDefault)
          ?.id,
      ).toBe(secondary.id);
      await legacy.sources.update({
        type: "local_path",
        projectId,
        sourceId,
        isDefault: true,
      });
      const folders = legacy.sources.experimental_folders;
      const key = { projectId, sourceId };
      const entry = await sources.addFolder(projectId, sourceId, extra);
      expect(await folders.list(key)).toEqual([entry]);
      await expect(folders.add({ ...key, path: extra })).rejects.toMatchObject({
        status: 409,
      });
      await expect(
        sources.addFolder(projectId, sourceId, path),
      ).rejects.toMatchObject({ status: 400 });
      await expect(sources.folders(beta.id, sourceId)).rejects.toMatchObject({
        status: 404,
      });
      expect(await sources.folders(projectId, secondary.id)).toEqual([]);
      const updated = await sources.updateFolder(
        projectId,
        sourceId,
        entry.id,
        moved,
      );
      expect(updated.id).toBe(entry.id);
      expect(updated.path).not.toBe(entry.path);
      expect(await folders.list(key)).toEqual([updated]);
      const done = { ok: true, progress: "complete" };
      expect(await sources.removeFolder(projectId, sourceId, entry.id)).toEqual(
        done,
      );
      expect(await folders.list(key)).toEqual([]);
      expect(await sources.remove(projectId, secondary.id)).toEqual(done);
      expect(
        (await projects.get(projectId)).sources.map((item) => item.id),
      ).toEqual([sourceId]);
      await expect(
        projects.list(undefined, AbortSignal.abort()),
      ).rejects.toThrow();
      await plugins.disable({ pluginId });
      expect(() => projects.list()).toThrow();
      expect(() => edits.delete(projectId)).toThrow();
      expect(() => sources.addFolder(projectId, sourceId, extra)).toThrow();
      expect((await plugins.enable({ pluginId })).status).toBe("running");
      expect(await clients[1]!.projects.get(projectId)).toEqual(
        await legacy.get({ projectId }),
      );
      expect(await clients[1]!.edits.delete(beta.id)).toEqual({
        ok: true,
        progress: "in-progress",
      });
      await expect(legacy.get({ projectId: beta.id })).rejects.toMatchObject({
        status: 404,
      });
    } finally {
      vi.unstubAllGlobals();
      await peer.daemon.shutdown("test-done", 0);
    }
  }));
