import { mkdir, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { buildWorkflowFixture } from "../helpers/workflow-fixture.js";
import type { WorkflowInputs } from "@bb/plugin-pilots/workflow-inputs";
import { createNodeBbSdk } from "@bb/sdk";
import { expect, it, vi } from "vitest";
import reader from "../fixtures/workflow-inputs.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import {
  createProjectFixture,
  createReadyHostThread,
} from "../helpers/fixtures.js";
import { withHarness } from "../helpers/harness.js";

const pluginId = "workflow-inputs";
const source = `export const meta = { name: "review", description: "Check source" };
return agent("review", {provider: "fake", model: "fake-model", reasoningLevel: "medium"});`;

it("reads workflow files from the origin and validates literal model choices on both installed generations", () =>
  withHarness(async (h) => {
    const { plugins } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: createIntegrationFetch(h.server.localAuthorization),
    });
    const project = await createProjectFixture(h, { name: "Workflow inputs" });
    const { thread, environment } = await createReadyHostThread(h, {
      projectId: project.id,
      workspace: { type: "unmanaged", path: h.repoDir },
    });
    const context = { projectId: project.id, threadId: thread.id };
    const folder = join(h.repoDir, ".bb", "workflows");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "review.js"), source);
    const dir = join(h.server.config.dataDir, "input-reader");
    const next = join(h.server.config.dataDir, "service-reader");
    await buildWorkflowFixture(dir, pluginId, "workflow-inputs-preview");
    await buildWorkflowFixture(
      next,
      pluginId,
      "workflow-inputs",
      reader.services,
    );
    const starts = vi.fn(
      (_prepare: WorkflowInputs["prepare"], _inputs?: WorkflowInputs) => {},
    );
    vi.stubGlobal("__bbWorkflowInputs", starts);
    const compare = async (prepare: WorkflowInputs["prepare"]) => {
      const named = await prepare(context, { name: "review" });
      expect(named).toMatchObject({
        environmentId: environment.id,
        source,
        validation: {
          valid: true,
          literalSelections: [
            { provider: "fake", model: "fake-model", reasoningLevel: "medium" },
          ],
        },
      });
      const path = await prepare(context, {
        scriptPath: "review.js",
        scriptPathBase: folder,
      });
      expect(path.source).toBe(named.source);
      const inline = await prepare(
        { projectId: project.id, environmentId: environment.id },
        { script: source },
      );
      expect(inline.validation).toEqual(named.validation);
      await expect(
        prepare({ ...context, projectId: "another" }, { name: "review" }),
      ).rejects.toThrow("another project");
      await expect(
        prepare(context, { scriptPath: "../outside.js" }),
      ).rejects.toThrow("inside the origin folder");
      await expect(
        prepare(context, { script: source.replace("medium", "high") }),
      ).rejects.toThrow("Unsupported reasoning level");
      await expect(
        prepare(context, { script: source.replace("fake-model", "missing") }),
      ).rejects.toThrow("Model mismatch");
      await expect(
        prepare(context, { script: source.replace('"fake"', '"missing"') }),
      ).rejects.toThrow("Unavailable provider");
      return named;
    };
    try {
      const row = await plugins.install({ source: "path:" + dir });
      expect(row.status, row.statusDetail ?? "preview").toBe("running");
      const [preview] = starts.mock.calls[0]!;
      const expected = await compare(preview);
      await plugins.disable({ pluginId });
      await rename(dir, join(h.server.config.dataDir, "preview-reader"));
      await rename(next, dir);
      const current = await plugins.enable({ pluginId });
      expect(current.status, current.statusDetail ?? "services").toBe(
        "running",
      );
      expect(starts).toHaveBeenCalledTimes(2);
      const [prepare, inputs] = starts.mock.calls[1]!;
      expect(await compare(prepare)).toEqual(expected);
      if (!inputs) throw Error("Missing input services");
      const query = {
        environmentId: environment.id,
        providerId: "fake",
        selectedModel: "fake-model",
      };
      const catalog = await inputs.providers.models(query);
      expect(catalog.models[0]).not.toHaveProperty("displayName");
      expect(catalog.models[0]?.model).toBe("fake-model");
      await expect(
        inputs.providers.models({ ...query, signal: AbortSignal.abort() }),
      ).rejects.toThrow();
      await plugins.disable({ pluginId });
      await expect(prepare(context, { name: "review" })).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  }));
