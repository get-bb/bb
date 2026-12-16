import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { skillListResponseSchema } from "@bb/server-contract";
import { createNodeBbSdk } from "@bb/sdk";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ServiceClient } from "@get-bb/plugin";
import type { Skills } from "@get-bb/plugin/skills";
import { it, expect, vi } from "vitest";
import entry from "../fixtures/skills.js";
import { buildServiceFixture } from "../helpers/service-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import {
  createProjectFixture,
  createReadyHostThread,
} from "../helpers/fixtures.js";
import { withHarness } from "../helpers/harness.js";

it("reads, edits and removes workspace skills through installed V1 and service callers and enforces old revisions", () =>
  withHarness(async (h) => {
    const root = h.server.config.dataDir;
    const { plugins } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: createIntegrationFetch(h.server.localAuthorization),
    });
    const project = await createProjectFixture(h, { name: "Editing skills" });
    const { environment } = await createReadyHostThread(h, {
      projectId: project.id,
      workspace: { type: "unmanaged", path: h.repoDir },
    });
    const pluginId = "skills-pilot";
    const dir = await buildServiceFixture(
      root,
      pluginId,
      "skills",
      entry.services,
    );
    const v1Dir = await buildServiceFixture(
      root,
      "skill-comparison",
      "skills-v1",
    );
    const previous: PluginBbSdk["skills"][] = [];
    vi.stubGlobal("__bbTestV1Skills", (skills: PluginBbSdk["skills"]) =>
      previous.push(skills),
    );
    const clients: ServiceClient<typeof Skills>[] = [];
    vi.stubGlobal("__bbTestSkills", (client: ServiceClient<typeof Skills>) =>
      clients.push(client),
    );
    const markdown = (name: string, description: string) =>
      "---\nname: " + name + "\ndescription: " + description + "\n---\n";
    const seed = async (name: string) => {
      const folder = join(root, "skills", name);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "SKILL.md"), markdown(name, "Initial"));
      await writeFile(join(folder, "appendix.md"), "Example");
    };
    try {
      await seed("release-summary");
      await seed("draft-summary");
      const v1 = await plugins.install({ source: "path:" + v1Dir });
      expect(v1.status, v1.statusDetail ?? "legacy").toBe("running");
      const installed = await plugins.install({ source: "path:" + dir });
      expect(installed.status, installed.statusDetail ?? pluginId).toBe(
        "running",
      );
      const client = clients[0]!;
      const legacy = previous[0]!;
      for (const environmentId of [null, environment.id]) {
        const location = { projectId: project.id, environmentId };
        const original = await legacy.list(location);
        expect(
          original.skills.some((item) => Object.hasOwn(item, "provider")),
        ).toBe(true);
        const expected = skillListResponseSchema.parse(original);
        expect(await client.list(project.id, { environmentId })).toEqual(
          expected,
        );
      }
      const location = { projectId: project.id, environmentId: environment.id };
      const { skills } = await client.list(project.id, {
        environmentId: environment.id,
      });
      const find = (name: string) => {
        const item = skills.find((s) => s.name === name);
        if (!item) throw Error("Missing skill: " + name);
        expect(item).toMatchObject({ scope: "bb-user", manageable: true });
        return item;
      };
      const { id, filePath } = find("release-summary");
      const input = { skillId: id, ...location };
      const files = await client.files(id, location);
      expect(files).toEqual(await legacy.listFiles(input));
      expect(files.files).toContain("appendix.md");
      for (const path of files.files) {
        expect(await client.read(id, { ...location, path })).toEqual(
          await legacy.getContent({ ...input, path }),
        );
      }
      const read = () => client.read(id, { ...location, path: "SKILL.md" });
      const original = await read();
      const content = markdown("release-summary", "Updated");
      const saved = await client.update(id, {
        ...location,
        content,
        revision: original.revision,
      });
      expect(saved.filePath).toBe(filePath);
      expect(saved.revision).not.toBe(original.revision);
      expect(await legacy.getContent({ ...input, path: "SKILL.md" })).toEqual({
        content,
        revision: saved.revision,
      });
      await expect(
        legacy.update({
          ...input,
          content: original.content,
          revision: original.revision,
        }),
      ).rejects.toMatchObject({ status: 409, code: "conflict" });
      const restored = await legacy.update({
        ...input,
        content: original.content,
        revision: saved.revision,
      });
      await expect(
        client.update(id, { ...location, content, revision: saved.revision }),
      ).rejects.toMatchObject({ status: 409, code: "conflict" });
      expect(await read()).toEqual({
        content: original.content,
        revision: restored.revision,
      });
      expect(await readFile(filePath, "utf8")).toBe(original.content);
      await expect(
        client.read(id, { ...location, path: "../outside" }),
      ).rejects.toThrow();
      await plugins.disable({ pluginId });
      expect(() => client.remove(id, location)).toThrow();
      expect(await readFile(filePath, "utf8")).toBe(original.content);
      expect((await plugins.enable({ pluginId })).status).toBe("running");
      const live = clients[1]!;
      const result = await live.remove(id, location);
      const old = await legacy.remove({
        ...location,
        skillId: find("draft-summary").id,
      });
      expect(
        result.deletedPath.replace("release-summary", "draft-summary"),
      ).toEqual(old.deletedPath);
      await expect(readFile(filePath)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(live.remove(id, location)).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  }));
