import { expect, it } from "vitest";
import { threadSchema } from "@bb/domain";
import { availableModelFixture } from "../helpers/available-models.js";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  registerHostRpcResponder,
} from "../helpers/host-rpc.js";
import { errorAnswer } from "../helpers/provider-model-catalogs.js";
import { getLastExecutionOptions } from "../../src/services/threads/thread-events.js";
import { readJson } from "../helpers/json.js";
import { seedModelCatalog } from "../helpers/provider-model-catalogs.js";
import { configuredAcpProvider } from "../helpers/provider-registry.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const providerId = "acp-reasoning";
const model = "second-model";

it.each([
  {
    requested: "high",
    levels: ["medium", "high"],
    expected: "high",
    probes: 1,
  },
  { requested: "high", levels: ["medium"], expected: undefined, probes: 1 },
  {
    requested: undefined,
    levels: ["medium", "high"],
    expected: undefined,
    probes: 0,
  },
] as const)(
  "spawns on an undiscovered ACP model with requested=$requested and supported=$levels",
  async ({ requested, levels, expected, probes }) => {
    await withTestHarness(
      {
        extraProviders: [
          await configuredAcpProvider({
            id: "reasoning",
            displayName: "Test ACP",
            command: "test-acp-agent",
          }),
        ],
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps);
        const workspacePath = "/tmp/first-acp-turn";
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: workspacePath,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
          path: workspacePath,
        });
        const defaultModel = availableModelFixture({
          model: "first-model",
          reasoningLevels: ["medium"],
          isDefault: true,
        });
        await seedModelCatalog(harness, {
          hostId: host.id,
          providerId,
          models: [
            defaultModel,
            {
              ...availableModelFixture({ model, reasoningLevels: [] }),
              reasoningDiscovery: "unknown",
            },
          ],
        });
        const responder = registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: ({ command }) => {
            switch (command.type) {
              case "provider.list_models":
                return {
                  ok: true,
                  result: {
                    models: [
                      defaultModel,
                      availableModelFixture({ model, reasoningLevels: levels }),
                    ],
                    selectedOnlyModels: [],
                  },
                };
              case "host.read_workspace_agent_context":
                return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
              case "thread.start":
                return {
                  ok: true,
                  result: { providerThreadId: "test-provider-session" },
                };
              default:
                return errorAnswer("unexpected_rpc");
            }
          },
        });

        const response = await harness.app.request("/api/v1/threads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            origin: "cli",
            projectId: project.id,
            providerId,
            model,
            ...(requested === undefined ? {} : { reasoningLevel: requested }),
            environment: { type: "reuse", environmentId: environment.id },
            input: [{ type: "text", text: "Start the first turn" }],
            title: "First ACP turn",
          }),
        });
        expect(response.status).toBe(201);
        const thread = threadSchema.parse(await readJson(response));
        const findStart = () =>
          responder.requests
            .map(({ command }) => command)
            .find(
              (command) =>
                command.type === "thread.start" &&
                command.threadId === thread.id,
            );
        await expect.poll(findStart).toBeDefined();
        const command = findStart();
        if (command?.type !== "thread.start") {
          throw new Error("Expected a thread.start command");
        }
        if (requested !== undefined) {
          expect(
            getLastExecutionOptions(harness.deps, thread.id)?.reasoningLevel,
          ).toBe(requested);
        }
        expect(command.options.model).toBe(model);
        expect(command.options.reasoningLevel).toBe(expected);
        expect(
          responder.requests
            .map(({ command }) => command)
            .filter((command) => command.type === "provider.list_models"),
        ).toEqual(
          probes === 0
            ? []
            : [
                expect.objectContaining({
                  type: "provider.list_models",
                  selectedModel: model,
                }),
              ],
        );
      },
    );
  },
);
