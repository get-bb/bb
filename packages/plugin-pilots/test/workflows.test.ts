import { ServiceGraph } from "@bb/plugin-runtime";
import { testFactory } from "@get-bb/plugin-sdk/next";
import {
  createFakePluginHost,
  makeThreadResponse,
  makeTurnFailedEvent,
} from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { createProvider } from "../retry/provider.js";
import { createWorkflows } from "../retry/workflows.js";
import workflowEntry from "../../../plugins/workflows/src/server.js";
import retryEntry from "../../../plugins/provider-retry/server.js";
import {
  getCall,
  getRunRequired,
} from "../../../plugins/workflows/src/data.js";
import { source } from "./source.js";

it.each(["preview", "services"])(
  "stops the %s workflow after a final decision without spawning another child",
  async (mode) => {
    const current = mode === "services";
    const graph = new ServiceGraph(vi.fn());
    const provider = createProvider();
    const consumer = createWorkflows();
    const retry = createFakePluginHost({ pluginId: "provider-retry" });
    const child = makeThreadResponse({ id: "worker", status: "error" });
    const requestId = "creq_2222222222";
    const providerId = "test-provider";
    const { bb, harness } = createFakePluginHost({
      pluginId: "workflows",
      agentSkillIds: ["workflows"],
      sdk: {
        threads: {
          get: async ({ threadId }) =>
            threadId === child.id
              ? child
              : makeThreadResponse({
                  id: threadId,
                  providerId,
                  environmentId: "workspace",
                }),
          defaultExecutionOptions: async () => ({
            model: "test",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "default",
            source: "default",
          }),
          spawn: async () => child,
          send: async () => ({ ok: true }),
          archive: async () => ({ ok: true }),
          stop: async () => ({ ok: true }),
          queue: { list: async () => [] },
          events: { list: async () => [{ data: { requestId } }] },
        },
        providers: {
          list: async () => [
            {
              id: providerId,
              displayName: "Test",
              logoUrl: null,
              available: true,
              capabilities: {
                supportsThreadArchive: true,
                supportsThreadRename: true,
                supportsServiceTier: true,
                supportsNativeUserQuestion: false,
                supportsFork: true,
                permissionModes: ["full"],
              },
              composerActions: [],
            },
          ],
          models: async () => ({
            providers: [],
            selectedOnlyModels: [],
            modelLoadError: null,
            models: [
              {
                id: "test",
                model: "test",
                displayName: "Test",
                description: "fixture",
                supportedReasoningEfforts: [
                  { reasoningEffort: "medium", description: "test" },
                ],
                defaultReasoningEffort: "medium",
                isDefault: true,
              },
            ],
          }),
        },
        plugins: {
          experimental_discoverRpc: async () => [
            {
              pluginId: "provider-retry",
              displayName: "Provider Retry",
              method: "decision.get",
            },
          ],
          callRpc: async ({ input }) =>
            retry.harness.callRpc("decision.get", input),
        },
      },
    });
    try {
      await testFactory(current ? consumer.preview : workflowEntry)(bb);
      await testFactory(current ? provider.preview : retryEntry)(retry.bb);
      if (current) await graph.install(source("workflows", consumer.service));
      const result = await harness.callAgentTool("bb_workflow_run", {
        source:
          'export const meta = {name:"worker", description:"Retry test"};return await agent("test");',
      });
      if (typeof result !== "string") throw Error(JSON.stringify(result));
      const { runId } = JSON.parse(result);
      const worker = harness.runService("workflow-worker");
      const db = bb.storage.database();
      try {
        await vi.waitFor(
          () => expect(getCall(db, runId, 0)?.childThreadId).toBe(child.id),
          { timeout: 3000 },
        );
        if (current)
          await graph.install(source("provider-retry", provider.service));
        const { errors } = await retry.harness.behavior.emitThreadEvent(
          "turn.failed",
          makeTurnFailedEvent({
            threadId: child.id,
            requestId,
            attemptNumber: 5,
          }),
        );
        expect(errors).toEqual([]);
        const error = "HTTP 503: Service unavailable";
        await harness.emitThreadEvent("experimental_thread.settled", {
          outcome: "failed",
          thread: child,
          error,
        });
        await vi.waitFor(
          () =>
            expect(getRunRequired(db, runId)).toMatchObject({
              status: "failed",
              error,
            }),
          { timeout: 3000 },
        );
        expect(getCall(db, runId, 0)).toMatchObject({
          status: "failed",
          providerRetryAttempts: 0,
        });
        expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1);
        expect(harness.sdk.callsTo("plugins.callRpc")).toHaveLength(
          current ? 0 : 1,
        );
        expect(
          harness.sdk.callsTo("plugins.experimental_discoverRpc"),
        ).toHaveLength(current ? 0 : 1);
        expect(retry.harness.sdk.callsTo("threads.retry")).toHaveLength(0);
      } finally {
        worker.controller.abort();
        await worker.done;
      }
    } finally {
      await graph.stop();
      await harness.dispose();
      await retry.harness.dispose();
    }
  },
  10000,
);
