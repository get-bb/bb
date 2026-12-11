import {
  getAppSettings,
  setAppSettings,
  updateProject,
  upsertProjectExecutionDefaults,
} from "@bb/db";
import { describe, expect, it } from "vitest";
import { availableModelFixture } from "../helpers/available-models.js";
import { registerProviderHostRpcResponder } from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

type CatalogState = "loaded" | "failed";

function setUpProject(
  harness: TestAppHarness,
  catalogs: { codex?: CatalogState } = {},
) {
  const { host, session } = seedHostSession(harness.deps);
  registerProviderHostRpcResponder(harness, {
    hostId: host.id,
    sessionId: session.id,
    modelsByProviderId: {
      "claude-code": {
        models: [
          availableModelFixture({
            model: "claude-provider-default",
            isDefault: true,
          }),
        ],
        selectedOnlyModels: [],
      },
      ...(catalogs.codex === "failed"
        ? {}
        : {
            codex: {
              models: [
                availableModelFixture({ model: "gpt-first" }),
                availableModelFixture({
                  model: "gpt-provider-default",
                  isDefault: true,
                }),
              ],
              selectedOnlyModels: [],
            },
          }),
    },
    modelErrorsByProviderId:
      catalogs.codex === "failed"
        ? {
            codex: {
              errorCode: "command_failed",
              errorMessage: "Codex model discovery failed",
            },
          }
        : {},
  });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/new-thread-execution",
  });
  return { project };
}

function seedParentThread(
  harness: TestAppHarness,
  args: { projectId: string; providerId: string; model: string },
) {
  const parent = seedThread(harness.deps, {
    projectId: args.projectId,
    providerId: args.providerId,
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: null,
    model: args.model,
    providerThreadId: `provider-${parent.id}`,
    threadId: parent.id,
  });
  return parent;
}

async function requestNewThreadExecution(
  harness: TestAppHarness,
  projectId: string,
  query: Record<string, string> = {},
) {
  const search = new URLSearchParams(query).toString();
  return harness.app.request(
    `/api/v1/projects/${projectId}/new-thread-execution${search ? `?${search}` : ""}`,
  );
}

describe("GET /projects/:id/new-thread-execution", () => {
  it("inherits the parent thread's provider and model over project defaults", async () => {
    await withTestHarness(async (harness) => {
      const { project } = setUpProject(harness);
      upsertProjectExecutionDefaults(harness.db, {
        projectId: project.id,
        providerId: "codex",
        model: "gpt-5-mini",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      });
      const parent = seedParentThread(harness, {
        projectId: project.id,
        providerId: "claude-code",
        model: "claude-parent-model",
      });

      const response = await requestNewThreadExecution(harness, project.id, {
        parentThreadId: parent.id,
      });

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toEqual({
        providerId: "claude-code",
        model: "claude-parent-model",
      });
    });
  });

  it("lets requested values win and keeps model inheritance within the chosen provider", async () => {
    await withTestHarness(async (harness) => {
      const { project } = setUpProject(harness);
      upsertProjectExecutionDefaults(harness.db, {
        projectId: project.id,
        providerId: "claude-code",
        model: "claude-project-model",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      });
      const parent = seedParentThread(harness, {
        projectId: project.id,
        providerId: "claude-code",
        model: "claude-parent-model",
      });

      const both = await requestNewThreadExecution(harness, project.id, {
        parentThreadId: parent.id,
        providerId: "codex",
        model: "gpt-first",
      });
      await expect(readJson(both)).resolves.toEqual({
        providerId: "codex",
        model: "gpt-first",
      });

      const providerOnly = await requestNewThreadExecution(
        harness,
        project.id,
        { parentThreadId: parent.id, providerId: "codex" },
      );
      await expect(readJson(providerOnly)).resolves.toEqual({
        providerId: "codex",
        model: "gpt-provider-default",
      });

      const modelOnly = await requestNewThreadExecution(harness, project.id, {
        parentThreadId: parent.id,
        model: "claude-requested-model",
      });
      await expect(readJson(modelOnly)).resolves.toEqual({
        providerId: "claude-code",
        model: "claude-requested-model",
      });
    });
  });

  it("uses project defaults without a parent, and falls back past a product default whose catalog fails", async () => {
    await withTestHarness(async (harness) => {
      const { project } = setUpProject(harness);
      upsertProjectExecutionDefaults(harness.db, {
        projectId: project.id,
        providerId: "codex",
        model: "gpt-5-mini",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      });

      const response = await requestNewThreadExecution(harness, project.id);
      await expect(readJson(response)).resolves.toEqual({
        providerId: "codex",
        model: "gpt-5-mini",
      });
    });

    await withTestHarness(async (harness) => {
      const { project } = setUpProject(harness, { codex: "failed" });
      upsertProjectExecutionDefaults(harness.db, {
        projectId: project.id,
        providerId: "unregistered-provider",
        model: "old-model",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      });

      const response = await requestNewThreadExecution(harness, project.id);
      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toEqual({
        providerId: "claude-code",
        model: "claude-provider-default",
      });
    });
  });

  it("fails instead of switching providers when a requested provider's catalog cannot load", async () => {
    await withTestHarness(async (harness) => {
      const { project } = setUpProject(harness, { codex: "failed" });

      const response = await requestNewThreadExecution(harness, project.id, {
        providerId: "codex",
      });

      expect(response.status).toBe(503);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "model_catalog_unavailable",
        details: { detail: "Codex model discovery failed" },
      });
    });
  });

  it("picks the user's default provider over provider order", async () => {
    await withTestHarness(async (harness) => {
      const { project } = setUpProject(harness);
      setAppSettings(harness.db, {
        ...getAppSettings(harness.db),
        defaultProviderId: "claude-code",
      });

      const response = await requestNewThreadExecution(harness, project.id);

      await expect(readJson(response)).resolves.toEqual({
        providerId: "claude-code",
        model: "claude-provider-default",
      });
    });
  });

  it("uses the project's saved default model over last-used, unless it left the catalog", async () => {
    await withTestHarness(async (harness) => {
      const { project } = setUpProject(harness);
      upsertProjectExecutionDefaults(harness.db, {
        projectId: project.id,
        providerId: "codex",
        model: "gpt-5-mini",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      });
      updateProject(harness.db, harness.deps.hub, project.id, {
        defaultModel: {
          providerId: "claude-code",
          model: "claude-provider-default",
          reasoningLevel: "low",
        },
      });

      const offered = await requestNewThreadExecution(harness, project.id);
      await expect(readJson(offered)).resolves.toEqual({
        providerId: "claude-code",
        model: "claude-provider-default",
      });

      updateProject(harness.db, harness.deps.hub, project.id, {
        defaultModel: {
          providerId: "claude-code",
          model: "claude-retired",
          reasoningLevel: "low",
        },
      });

      const retired = await requestNewThreadExecution(harness, project.id);
      await expect(readJson(retired)).resolves.toEqual({
        providerId: "codex",
        model: "gpt-5-mini",
      });
    });
  });
});
