import { upsertProjectExecutionDefaults } from "@bb/db";
import {
  projectSchema,
  threadSchema,
  type AvailableModel,
  type ProjectDefaultModel,
} from "@bb/domain";
import { describe, expect, it } from "vitest";
import { availableModelFixture } from "../helpers/available-models.js";
import { waitForQueuedCommand } from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { seedModelCatalog } from "../helpers/provider-model-catalogs.js";
import {
  seedEnvironment,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const PROJECT_DEFAULT: ProjectDefaultModel = {
  providerId: "codex",
  model: "gpt-5",
  reasoningLevel: "low",
};

const CATALOG: AvailableModel[] = [
  availableModelFixture({ model: "gpt-5", reasoningLevels: ["low", "high"] }),
  availableModelFixture({
    model: "gpt-5-mini",
    reasoningLevels: ["low", "high"],
  }),
];

interface DefaultModelFixture {
  environmentId: string;
  hostId: string;
  projectId: string;
}

async function seedDefaultModelFixture(
  harness: TestAppHarness,
  models: AvailableModel[] = CATALOG,
): Promise<DefaultModelFixture> {
  const { host } = seedHostSession(harness.deps);
  seedPrimaryHost(harness.deps, host.id);
  await seedModelCatalog(harness, {
    hostId: host.id,
    providerId: "codex",
    models,
  });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/project-default-model",
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: "/tmp/project-default-model",
  });
  upsertProjectExecutionDefaults(harness.db, {
    projectId: project.id,
    providerId: "codex",
    model: "gpt-5-mini",
    serviceTier: "default",
    reasoningLevel: "high",
    permissionMode: "auto",
  });
  return {
    environmentId: environment.id,
    hostId: host.id,
    projectId: project.id,
  };
}

async function patchDefaultModel(
  harness: TestAppHarness,
  projectId: string,
  defaultModel: ProjectDefaultModel | null,
): Promise<Response> {
  return harness.app.request(`/api/v1/projects/${projectId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ defaultModel }),
  });
}

async function createThreadAndReadStartOptions(
  harness: TestAppHarness,
  fixture: DefaultModelFixture,
  execution: Record<string, unknown>,
): Promise<unknown> {
  const response = await harness.app.request("/api/v1/threads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      projectId: fixture.projectId,
      input: [{ type: "text", text: "Start" }],
      environment: { type: "reuse", environmentId: fixture.environmentId },
      ...execution,
    }),
  });
  expect(response.status).toBe(201);
  const thread = threadSchema.parse(await readJson(response));
  const queuedStart = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "thread.start" && command.threadId === thread.id,
  );
  return queuedStart.command;
}

async function readProjectDefaultModel(
  harness: TestAppHarness,
  projectId: string,
): Promise<ProjectDefaultModel | null> {
  const response = await harness.app.request(`/api/v1/projects/${projectId}`);
  return projectSchema.parse(await readJson(response)).defaultModel;
}

async function patchProject(
  harness: TestAppHarness,
  projectId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return harness.app.request(`/api/v1/projects/${projectId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("project default model", () => {
  it("sets, reads and clears the default through the project route", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedDefaultModelFixture(harness);

      const setResponse = await patchDefaultModel(
        harness,
        fixture.projectId,
        PROJECT_DEFAULT,
      );
      expect(setResponse.status).toBe(200);
      expect(
        projectSchema.parse(await readJson(setResponse)).defaultModel,
      ).toEqual(PROJECT_DEFAULT);
      expect(await readProjectDefaultModel(harness, fixture.projectId)).toEqual(
        PROJECT_DEFAULT,
      );

      const clearResponse = await patchDefaultModel(
        harness,
        fixture.projectId,
        null,
      );
      expect(clearResponse.status).toBe(200);
      expect(
        await readProjectDefaultModel(harness, fixture.projectId),
      ).toBeNull();
    });
  });

  it.each([
    {
      name: "an unknown provider",
      defaultModel: { ...PROJECT_DEFAULT, providerId: "not-a-provider" },
      message: /Unknown provider "not-a-provider"/u,
    },
    {
      name: "a model the provider does not offer",
      defaultModel: { ...PROJECT_DEFAULT, model: "gpt-0" },
      message: /does not offer model "gpt-0"/u,
    },
    {
      name: "a reasoning level the model does not support",
      defaultModel: { ...PROJECT_DEFAULT, reasoningLevel: "xhigh" },
      message: /does not support the "xhigh" reasoning level/u,
    },
  ])("rejects $name", async ({ defaultModel, message }) => {
    await withTestHarness(async (harness) => {
      const fixture = await seedDefaultModelFixture(harness);

      const response = await patchDefaultModel(
        harness,
        fixture.projectId,
        defaultModel,
      );

      expect(response.status).toBe(400);
      expect(await readJson(response)).toMatchObject({
        code: "invalid_request",
        message: expect.stringMatching(message),
      });
      expect(
        await readProjectDefaultModel(harness, fixture.projectId),
      ).toBeNull();
    });
  });

  it("starts new threads with the default instead of the last-used choice", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedDefaultModelFixture(harness);
      await patchDefaultModel(harness, fixture.projectId, PROJECT_DEFAULT);

      const command = await createThreadAndReadStartOptions(harness, fixture, {
        origin: "cli",
      });

      expect(command).toMatchObject({
        options: { model: "gpt-5", reasoningLevel: "low" },
      });
    });
  });

  it.each([
    {
      name: "an explicit CLI model",
      execution: {
        origin: "cli",
        model: "gpt-5-mini",
        reasoningLevel: "high",
      },
      expected: { model: "gpt-5-mini", reasoningLevel: "high" },
    },
    {
      name: "a one-off app pick",
      execution: {
        origin: "app",
        providerId: "codex",
        model: "gpt-5-mini",
        reasoningLevel: "high",
        executionInputSources: {
          providerId: "explicit",
          model: "explicit",
          reasoningLevel: "explicit",
        },
      },
      expected: { model: "gpt-5-mini", reasoningLevel: "high" },
    },
  ])(
    "lets $name override one thread without changing the default",
    async ({ execution, expected }) => {
      await withTestHarness(async (harness) => {
        const fixture = await seedDefaultModelFixture(harness);
        await patchDefaultModel(harness, fixture.projectId, PROJECT_DEFAULT);

        const overridden = await createThreadAndReadStartOptions(
          harness,
          fixture,
          execution,
        );
        const next = await createThreadAndReadStartOptions(harness, fixture, {
          origin: "cli",
        });

        expect(overridden).toMatchObject({ options: expected });
        expect(next).toMatchObject({
          options: { model: "gpt-5", reasoningLevel: "low" },
        });
        expect(
          await readProjectDefaultModel(harness, fixture.projectId),
        ).toEqual(PROJECT_DEFAULT);
      });
    },
  );

  it("keeps last-used behaviour for a project without a default", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedDefaultModelFixture(harness);

      const command = await createThreadAndReadStartOptions(harness, fixture, {
        origin: "cli",
      });

      expect(command).toMatchObject({
        options: { model: "gpt-5-mini", reasoningLevel: "high" },
      });
    });
  });

  it("falls back to the last-used choice once the default model leaves the catalog", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedDefaultModelFixture(harness);
      await patchDefaultModel(harness, fixture.projectId, PROJECT_DEFAULT);
      await seedModelCatalog(harness, {
        hostId: fixture.hostId,
        providerId: "codex",
        models: [
          availableModelFixture({
            model: "gpt-5-mini",
            reasoningLevels: ["low", "high"],
          }),
        ],
      });

      const command = await createThreadAndReadStartOptions(harness, fixture, {
        origin: "cli",
      });

      expect(command).toMatchObject({
        options: { model: "gpt-5-mini", reasoningLevel: "high" },
      });
    });
  });

  it("does not apply one project's default to another project", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedDefaultModelFixture(harness);
      await patchDefaultModel(harness, fixture.projectId, PROJECT_DEFAULT);
      const { project: other } = seedProjectWithSource(harness.deps, {
        hostId: fixture.hostId,
        path: "/tmp/project-default-model-other",
      });
      const otherEnvironment = seedEnvironment(harness.deps, {
        hostId: fixture.hostId,
        projectId: other.id,
        path: "/tmp/project-default-model-other",
      });
      upsertProjectExecutionDefaults(harness.db, {
        projectId: other.id,
        providerId: "codex",
        model: "gpt-5-mini",
        serviceTier: "default",
        reasoningLevel: "high",
        permissionMode: "auto",
      });

      const command = await createThreadAndReadStartOptions(
        harness,
        {
          environmentId: otherEnvironment.id,
          hostId: fixture.hostId,
          projectId: other.id,
        },
        { origin: "cli" },
      );

      expect(command).toMatchObject({
        options: { model: "gpt-5-mini", reasoningLevel: "high" },
      });
      expect(await readProjectDefaultModel(harness, other.id)).toBeNull();
    });
  });
});

describe("project default permission mode", () => {
  it("starts new threads with the default instead of the last-used mode", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedDefaultModelFixture(harness);
      const response = await patchProject(harness, fixture.projectId, {
        defaultPermissionMode: "full",
      });
      expect(response.status).toBe(200);
      expect(
        projectSchema.parse(await readJson(response)).defaultPermissionMode,
      ).toBe("full");

      const command = await createThreadAndReadStartOptions(harness, fixture, {
        origin: "cli",
      });

      expect(command).toMatchObject({ options: { permissionMode: "full" } });
    });
  });

  it("lets an explicit mode override one thread without changing the default", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedDefaultModelFixture(harness);
      await patchProject(harness, fixture.projectId, {
        defaultPermissionMode: "full",
      });

      const overridden = await createThreadAndReadStartOptions(
        harness,
        fixture,
        { origin: "cli", permissionMode: "accept-edits" },
      );
      const next = await createThreadAndReadStartOptions(harness, fixture, {
        origin: "cli",
      });

      expect(overridden).toMatchObject({
        options: { permissionMode: "accept-edits" },
      });
      expect(next).toMatchObject({ options: { permissionMode: "full" } });
    });
  });

  it("keeps the last-used mode once the default is cleared", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedDefaultModelFixture(harness);
      await patchProject(harness, fixture.projectId, {
        defaultPermissionMode: "full",
      });
      await patchProject(harness, fixture.projectId, {
        defaultPermissionMode: null,
      });

      const command = await createThreadAndReadStartOptions(harness, fixture, {
        origin: "cli",
      });

      expect(command).toMatchObject({ options: { permissionMode: "auto" } });
    });
  });
});
