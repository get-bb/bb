import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createNodeBbSdk } from "@bb/sdk";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ServiceClient } from "@get-bb/plugin";
import type {
  ProjectWorkspace,
  ProjectExecution,
  ProjectAttachments,
} from "@get-bb/plugin/projects";
import { it, expect, vi } from "vitest";
import entry from "../fixtures/project-workspace.js";
import { buildServiceFixture } from "../helpers/service-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import {
  createProjectFixture,
  createReadyHostThread,
} from "../helpers/fixtures.js";
import { withHarness } from "../helpers/harness.js";

type Clients = {
  workspace: ServiceClient<typeof ProjectWorkspace>;
  execution: ServiceClient<typeof ProjectExecution>;
  attachments: ServiceClient<typeof ProjectAttachments>;
};
it("compares project workspace reads, execution choices and binary attachments across installed callers", () =>
  withHarness(async (h) => {
    const { hostId, repoDir: path } = h;
    const root = h.server.config.dataDir;
    const { plugins } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: createIntegrationFetch(h.server.localAuthorization),
    });
    const pluginId = "project-workspace";
    const dir = await buildServiceFixture(
      root,
      pluginId,
      "project-workspace",
      entry.services,
    );
    const v1Dir = await buildServiceFixture(
      root,
      "workspace-comparison",
      "projects-v1",
    );
    const previous: PluginBbSdk["projects"][] = [];
    const clients: Clients[] = [];
    const { id: projectId } = await createProjectFixture(h, {
      name: "Workspace",
    });
    const other = join(root, "comparison-repo");
    await mkdir(other);
    const { id: copyId } = await createProjectFixture(h, {
      name: "Target",
      path: other,
    });
    const { thread, environment } = await createReadyHostThread(h, {
      projectId,
      workspace: { type: "unmanaged", path },
    });
    const environmentId = environment.id;
    try {
      vi.stubGlobal("__bbTestV1Projects", (projects: PluginBbSdk["projects"]) =>
        previous.push(projects),
      );
      vi.stubGlobal("__bbTestProjectWorkspace", (value: Clients) =>
        clients.push(value),
      );
      for (const source of [v1Dir, dir]) {
        const installed = await plugins.install({ source: "path:" + source });
        expect(installed.status, installed.statusDetail ?? source).toBe(
          "running",
        );
      }
      const legacy = previous[0]!;
      const { workspace, execution, attachments } = clients[0]!;
      const options = { query: "main", limit: 5, selectedBranch: "main" };
      const branches = await workspace.branches(hostId, projectId, options);
      expect(branches).toEqual(
        await legacy.branches({ hostId, projectId, ...options }),
      );
      expect(branches.checkout).toMatchObject({
        kind: "branch",
        branchName: "main",
      });
      const file = { path: "alpha.txt" };
      for (const scope of [{}, { hostId }, { environmentId }]) {
        const files = { ...scope, query: "alpha", limit: 5 };
        const list = await workspace.files(projectId, files);
        expect(list).toEqual(await legacy.files({ projectId, ...files }));
        expect(list.files.map((item) => item.name)).toContain("alpha.txt");
        const paths = {
          ...files,
          includeFiles: true,
          includeDirectories: false,
        };
        const matches = await workspace.paths(projectId, paths);
        expect(matches).toEqual(await legacy.paths({ projectId, ...paths }));
        expect(matches.paths.map((item) => item.name)).toContain("alpha.txt");
        const content = await workspace.read(projectId, { ...file, ...scope });
        expect(content).toEqual(
          await legacy.fileContent({ projectId, ...file, ...scope }),
        );
        expect(content.content.trim()).toBe("alpha");
      }
      const extra = join(root, "extra");
      await mkdir(extra);
      await writeFile(join(extra, "manual.txt"), "pages");
      const sourceId = (await legacy.get({ projectId })).sources[0]!.id;
      await legacy.sources.experimental_folders.add({
        projectId,
        sourceId,
        path: extra,
      });
      const query = {
        hostId,
        folders: "extra" as const,
        includeFiles: true,
        includeDirectories: false,
      };
      const extraFiles = await workspace.paths(projectId, query);
      expect(extraFiles).toEqual(await legacy.paths({ projectId, ...query }));
      expect(extraFiles.paths.map((item) => item.name)).toEqual(["manual.txt"]);
      await expect(
        workspace.read(copyId, { environmentId, ...file }),
      ).rejects.toThrow("another project");
      await expect(
        workspace.read(projectId, { path: "../other" }),
      ).rejects.toThrow();
      await expect(
        workspace.read(projectId, file, AbortSignal.abort()),
      ).rejects.toThrow();
      await expect(
        Reflect.apply(workspace.files, null, [
          projectId,
          { hostId, environmentId },
        ]),
      ).rejects.toThrow();
      const skill = join(root, "skills", "service-notes");
      await mkdir(skill, { recursive: true });
      await writeFile(
        join(skill, "SKILL.md"),
        "---\nname: service-notes\ndescription: Review the notes\n---\n",
      );
      const provider = { environmentId, provider: "fake" };
      const commands = await workspace.commands(projectId, provider);
      expect(commands).toEqual(
        await legacy.commands({ projectId, ...provider }),
      );
      expect(commands.commands).toContainEqual(
        expect.objectContaining({
          name: "service-notes",
          source: "skill",
          description: "Review the notes",
        }),
      );
      const defaults = await execution.defaults(projectId);
      expect(defaults).toEqual(
        await legacy.defaultExecutionOptions({ projectId }),
      );
      const inherit = { parentThreadId: thread.id, environmentId };
      const choice = await execution.forNewThread(projectId, inherit);
      expect(choice).toEqual(
        await legacy.newThreadExecution({ projectId, ...inherit }),
      );
      expect(choice.providerId).toBe("fake");
      await expect(
        execution.forNewThread(projectId, {
          hostId,
          providerId: "missing-provider",
        }),
      ).rejects.toThrow();
      expect(workspace).not.toHaveProperty("upload");
      expect(attachments).not.toHaveProperty("commands");
      await expect(
        Reflect.apply(attachments.upload, null, [
          projectId,
          { filename: "missing.bin", bytes: [1, 2] },
        ]),
      ).rejects.toThrow();
      await expect(
        attachments.copy(projectId, { sourceProjectId: copyId, paths: [] }),
      ).rejects.toThrow();
      const bytes = Uint8Array.of(0, 255, 3, 90);
      const filename = "draft.bin";
      const mimeType = "application/octet-stream";
      const saved = await attachments.upload(projectId, {
        filename,
        bytes,
        mimeType,
      });
      expect(saved).toMatchObject({ name: filename, sizeBytes: bytes.length });
      expect(
        await legacy.attachments.read({ projectId, path: saved.path }),
      ).toEqual({ bytes, sizeBytes: bytes.length, mimeType });
      await expect(attachments.read(copyId, saved.path)).rejects.toMatchObject({
        status: 404,
      });
      const target = { sourceProjectId: projectId, paths: [saved.path] };
      expect(await attachments.copy(copyId, target)).toEqual({
        ok: true,
        progress: "complete",
      });
      expect((await attachments.read(copyId, saved.path)).bytes).toEqual(bytes);
      const old = await legacy.attachments.upload({
        projectId: copyId,
        filename: "first.txt",
        clientFile: new TextEncoder().encode("example"),
      });
      await legacy.attachments.copy({
        projectId,
        sourceProjectId: copyId,
        paths: [old.path],
      });
      const text = await attachments.read(projectId, old.path);
      expect(new TextDecoder().decode(text.bytes)).toBe("example");
      await plugins.disable({ pluginId });
      expect(() => attachments.copy(copyId, target)).toThrow();
      expect(() => execution.defaults(projectId)).toThrow();
      expect(() => workspace.files(projectId, {})).toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  }));
