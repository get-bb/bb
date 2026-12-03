import { upsertProjectExecutionDefaults } from "@bb/db";
import {
  threadSchema,
  turnScope,
  type ClientTurnRequestId,
  type ThreadEvent,
  type ThreadEventRow,
} from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import { describe, expect, it, vi } from "vitest";
import { availableModelFixture } from "../helpers/available-models.js";
import {
  internalAuthHeaders,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { seedModelCatalog } from "../helpers/provider-model-catalogs.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

async function postProviderEvents(
  harness: TestAppHarness,
  hostId: string,
  sessionId: string,
  events: ThreadEvent[],
) {
  const response = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness, { hostId }),
    body: JSON.stringify({
      sessionId,
      eventGroups: groupHostDaemonEvents(
        events.map((event) => ({ threadId: event.threadId, event })),
      ),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

async function lastRequestedTurn(
  harness: TestAppHarness,
  threadId: string,
): Promise<{ permissionMode: string; requestId: ClientTurnRequestId } | null> {
  const response = await harness.app.request(
    `/api/v1/threads/${threadId}/events`,
  );
  expect(response.status, await response.clone().text()).toBe(200);
  const events = (await readJson(response)) as ThreadEventRow[];
  const requested = events.filter(
    (event) => event.type === "client/turn/requested",
  );
  const last = requested.at(-1);
  if (!last) return null;
  return {
    permissionMode: last.data.execution.permissionMode,
    requestId: last.data.requestId,
  };
}

async function completeTurn(args: {
  harness: TestAppHarness;
  hostId: string;
  sessionId: string;
  threadId: string;
  providerThreadId: string;
  turnId: string;
  ackCommand?: boolean;
}) {
  if (args.ackCommand) {
    const queued = await waitForQueuedCommand(
      args.harness,
      ({ command }) =>
        command.type === "turn.submit" && command.threadId === args.threadId,
    );
    await reportQueuedCommandSuccess(args.harness, queued, {
      trace: { spans: [] },
    });
  }
  const lastTurn = await lastRequestedTurn(args.harness, args.threadId);
  if (!lastTurn) {
    throw new Error("Expected a requested turn to complete");
  }
  await postProviderEvents(args.harness, args.hostId, args.sessionId, [
    {
      type: "turn/started",
      threadId: args.threadId,
      providerThreadId: args.providerThreadId,
      scope: turnScope(args.turnId),
    },
    {
      type: "turn/input/accepted",
      threadId: args.threadId,
      providerThreadId: args.providerThreadId,
      scope: turnScope(args.turnId),
      clientRequestId: lastTurn.requestId,
    },
    {
      type: "turn/completed",
      threadId: args.threadId,
      providerThreadId: args.providerThreadId,
      scope: turnScope(args.turnId),
      status: "completed",
    },
  ]);
}

async function lastRequestedPermissionMode(
  harness: TestAppHarness,
  threadId: string,
): Promise<string | null> {
  return (await lastRequestedTurn(harness, threadId))?.permissionMode ?? null;
}

describe("public thread permission mode resolution", () => {
  it("applies remembered project default permission mode across providers", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      await seedModelCatalog(harness, {
        hostId: host.id,
        providerId: "claude-code",
        models: [
          availableModelFixture({
            model: "claude-sonnet-4-6",
            reasoningLevels: ["medium"],
          }),
        ],
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/cross-provider-permission-default",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/cross-provider-permission-default",
      });
      upsertProjectExecutionDefaults(harness.db, {
        projectId: project.id,
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      });

      const response = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          origin: "cli",
          projectId: project.id,
          providerId: "claude-code",
          input: [{ type: "text", text: "Reply only with ok." }],
          environment: { type: "reuse", environmentId: environment.id },
        }),
      });

      expect(response.status).toBe(201);
      const thread = threadSchema.parse(await readJson(response));
      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === thread.id,
      );
      expect(start.command).toMatchObject({
        options: { permissionMode: "full" },
      });
      expect(await lastRequestedPermissionMode(harness, thread.id)).toBe(
        "full",
      );
    });
  });

  it("keeps user permission mode after an automation auto turn and flag-less tell", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/sticky-user-permission",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/sticky-user-permission",
        status: "ready",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "claude-code",
        status: "idle",
      });
      seedThreadRuntimeState(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-session-1",
        model: "claude-sonnet-4-6",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      });
      await completeTurn({
        harness,
        hostId: host.id,
        sessionId: session.id,
        threadId: thread.id,
        providerThreadId: "provider-session-1",
        turnId: "turn-seed-1",
      });

      const patchFull = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ permissionMode: "full" }),
        },
      );
      expect(patchFull.status).toBe(200);

      const automationSend = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Automation check" }],
            mode: "auto",
            permissionMode: "auto",
            originPluginId: "automations",
          }),
        },
      );
      expect(automationSend.status).toBe(200);
      const automationBody = (await readJson(automationSend)) as {
        delivery: string;
      };
      expect(automationBody, JSON.stringify(automationBody)).toMatchObject({
        delivery: "sent",
      });
      expect(await lastRequestedPermissionMode(harness, thread.id)).toBe(
        "auto",
      );

      await completeTurn({
        harness,
        hostId: host.id,
        sessionId: session.id,
        threadId: thread.id,
        providerThreadId: "provider-session-1",
        turnId: "turn-auto-2",
        ackCommand: true,
      });

      const defaultOptionsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/default-execution-options`,
      );
      expect(defaultOptionsResponse.status).toBe(200);
      expect(await readJson(defaultOptionsResponse)).toMatchObject({
        permissionMode: "full",
      });

      const userTell = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "status" }],
            mode: "auto",
          }),
        },
      );
      expect(userTell.status).toBe(200);
      const userTellBody = await readJson(userTell);
      expect(userTellBody, JSON.stringify(userTellBody)).toMatchObject({
        delivery: "sent",
      });
      expect(await lastRequestedPermissionMode(harness, thread.id)).toBe(
        "full",
      );
    });
  });

  it("resolves queued messages without explicit permissionMode at dispatch time", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/queued-permission-dispatch",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/queued-permission-dispatch",
        status: "ready",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "claude-code",
        status: "idle",
      });
      seedThreadRuntimeState(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-session-2",
        model: "claude-sonnet-4-6",
        reasoningLevel: "medium",
        permissionMode: "auto",
        serviceTier: "default",
      });

      const explicitFullSend = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "User sets full" }],
            mode: "auto",
            permissionMode: "full",
            executionInputSources: { permissionMode: "explicit" },
          }),
        },
      );
      expect(explicitFullSend.status).toBe(200);
      expect(await lastRequestedPermissionMode(harness, thread.id)).toBe(
        "full",
      );

      const queueResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Queued without mode" }],
          }),
        },
      );
      expect(queueResponse.status).toBe(201);

      await completeTurn({
        harness,
        hostId: host.id,
        sessionId: session.id,
        threadId: thread.id,
        providerThreadId: "provider-session-2",
        turnId: "turn-full-1",
      });

      await vi.waitFor(async () => {
        expect(await lastRequestedPermissionMode(harness, thread.id)).toBe(
          "full",
        );
      });
    });
  });

  it("preserves explicit permissionMode on a queued message at dispatch time", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/queued-explicit-permission",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/queued-explicit-permission",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "claude-code",
        status: "idle",
      });
      seedThreadRuntimeState(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-session-3",
        model: "claude-sonnet-4-6",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      });

      const queueResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Queued with accept-edits" }],
            permissionMode: "accept-edits",
          }),
        },
      );
      expect(queueResponse.status).toBe(201);
      const queued = (await readJson(queueResponse)) as { id: string };

      const sendQueuedResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queued.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "steer" }),
        },
      );
      expect(sendQueuedResponse.status).toBe(200);
      expect(await lastRequestedPermissionMode(harness, thread.id)).toBe(
        "accept-edits",
      );
    });
  });

  it("updates and clears sticky permissionMode via PATCH /threads/:id", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/patch-thread-permission-mode",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/patch-thread-permission-mode",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "claude-code",
        status: "idle",
      });
      seedThreadRuntimeState(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-session-4",
        model: "claude-sonnet-4-6",
        reasoningLevel: "medium",
        permissionMode: "auto",
        serviceTier: "default",
      });

      const patchFull = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ permissionMode: "full" }),
        },
      );
      expect(patchFull.status).toBe(200);

      const defaultOptions = await harness.app.request(
        `/api/v1/threads/${thread.id}/default-execution-options`,
      );
      expect(defaultOptions.status).toBe(200);
      expect(await readJson(defaultOptions)).toMatchObject({
        permissionMode: "full",
      });

      const patchClear = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ permissionMode: null }),
        },
      );
      expect(patchClear.status).toBe(200);

      const clearedOptions = await harness.app.request(
        `/api/v1/threads/${thread.id}/default-execution-options`,
      );
      expect(clearedOptions.status).toBe(200);
      expect(await readJson(clearedOptions)).toMatchObject({
        permissionMode: "auto",
      });
    });
  });
});
