import { describe, expect, it, vi } from "vitest";
import { getThreadExecutionOverride } from "@bb/db";
import { threadListEntrySchema } from "@bb/domain";
import { appendClientTurnEvent } from "../../src/services/threads/thread-events.js";
import { registerProviderHostRpcResponder } from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import type { TestAppHarness } from "../helpers/test-app.js";

function stubProviderCatalog(
  harness: TestAppHarness,
  hostId: string,
  sessionId: string,
  providerId: string,
  model: string,
): void {
  registerProviderHostRpcResponder(harness, {
    hostId,
    sessionId,
    modelsByProviderId: {
      [providerId]: {
        models: [
          {
            id: model,
            model,
            displayName: model,
            description: "",
            reasoningDiscovery: "known" as const,
            supportedReasoningEfforts: [
              { reasoningEffort: "low", description: "" },
              { reasoningEffort: "medium", description: "" },
              { reasoningEffort: "high", description: "" },
              { reasoningEffort: "xhigh", description: "" },
              { reasoningEffort: "max", description: "" },
            ],
            defaultReasoningEffort: "medium",
            isDefault: true,
          },
        ],
        selectedOnlyModels: [],
      },
    },
  });
}

function seedProviderThread(
  harness: TestAppHarness,
  providerId = "claude-code",
) {
  const { host, session } = seedHostSession(harness.deps, {
    id: `host-override-${providerId}`,
  });
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
  });
  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    providerId,
  });
  return { host, session, thread };
}

function patchThread(harness: TestAppHarness, threadId: string, body: unknown) {
  return harness.app.request(`/api/v1/threads/${threadId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PATCH /threads/:id execution override", () => {
  for (const provider of [
    { id: "codex", model: "gpt-5.6-sol" },
    { id: "claude-code", model: "claude-opus-4-8" },
    { id: "pi", model: "openai/gpt-5.4" },
    { id: "acp-grok", model: "gpt-5.3-codex" },
  ]) {
    it(`persists a catalog-scoped model + reasoning override for ${provider.id}`, async () => {
      await withTestHarness(async (harness) => {
        const { host, session, thread } = seedProviderThread(
          harness,
          provider.id,
        );
        stubProviderCatalog(
          harness,
          host.id,
          session.id,
          provider.id,
          provider.model,
        );

        const response = await patchThread(harness, thread.id, {
          model: provider.model,
          reasoningLevel: "high",
        });

        expect(response.status).toBe(200);
        expect(getThreadExecutionOverride(harness.db, thread.id)).toEqual({
          modelOverride: provider.model,
          reasoningLevelOverride: "high",
        });
      });
    });
  }

  it("lists the model of the last turn, then the one chosen for the thread", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedProviderThread(harness, "codex");
      stubProviderCatalog(harness, host.id, session.id, "codex", "gpt-5.6-sol");
      const listedModel = async () => {
        const response = await harness.app.request(
          `/api/v1/threads?projectId=${thread.projectId}`,
        );
        const entries = threadListEntrySchema
          .array()
          .parse(await readJson(response));
        return entries.find((entry) => entry.id === thread.id)?.model;
      };
      const notifyThread = vi.spyOn(harness.hub, "notifyThread");
      const requestTurn = (model: string) =>
        appendClientTurnEvent(harness.deps, {
          type: "client/turn/requested",
          threadId: thread.id,
          environmentId: thread.environmentId,
          input: textInput("Go"),
          execution: {
            model,
            serviceTier: "default",
            reasoningLevel: "medium",
            permissionMode: "full",
            source: "client/turn/requested",
          },
          initiator: "user",
          originPluginId: null,
          senderThreadId: null,
          senderUserId: null,
          requestMethod: "turn/start",
          source: "tell",
          target: { kind: "new-turn" },
        });

      expect(await listedModel()).toBeNull();
      requestTurn("gpt-5");
      expect(await listedModel()).toBe("gpt-5");
      expect(notifyThread.mock.lastCall?.[1]).toContain("title-changed");
      requestTurn("gpt-5");
      expect(notifyThread.mock.lastCall?.[1]).not.toContain("title-changed");

      const response = await patchThread(harness, thread.id, {
        model: "gpt-5.6-sol",
      });
      expect(response.status).toBe(200);
      expect(await listedModel()).toBe("gpt-5.6-sol");
      expect(notifyThread).toHaveBeenLastCalledWith(
        thread.id,
        ["title-changed"],
        { projectId: thread.projectId },
      );
    });
  });

  it("rejects a model that is not in the provider's catalog", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedProviderThread(harness);
      stubProviderCatalog(
        harness,
        host.id,
        session.id,
        "claude-code",
        "claude-opus-4-8",
      );

      const response = await patchThread(harness, thread.id, {
        model: "gpt-5",
      });

      expect(response.status).toBe(400);
      const body = await readJson(response);
      expect(JSON.stringify(body)).toContain(
        "not available in this thread's claude-code model catalog",
      );
      expect(getThreadExecutionOverride(harness.db, thread.id)).toEqual({
        modelOverride: null,
        reasoningLevelOverride: null,
      });
    });
  });
});
