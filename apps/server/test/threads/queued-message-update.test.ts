import {
  claimQueuedThreadMessageGroup,
  createQueuedThreadMessage,
  getQueuedThreadMessage,
  getThread,
  setQueuedThreadMessageGroupBoundary,
} from "@bb/db";
import {
  threadQueuedMessageSchema,
  turnRequestEventDataSchema,
  type ThreadQueuedMessage,
  type TurnRequestEventData,
} from "@bb/domain";
import type {
  MessageDispatchHookContext,
  PluginHookName,
} from "@get-bb/plugin-sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-hook-registry.js";
import { setPluginThreadEventEmitter } from "../../src/services/plugins/plugin-thread-events.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { waitForQueuedCommand } from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

const WORKSPACE_PATH = "/tmp/queued-message-update";
const HOUR_MS = 3_600_000;

type HookRegistry = {
  [K in PluginHookName]: PluginHookRegistration<K>[];
};

afterEach(() => {
  setPluginHookProvider(undefined);
  setPluginThreadEventEmitter(undefined);
});

function recordDispatchHookCalls(): string[][] {
  const calls: string[][] = [];
  const registry: HookRegistry = {
    "thread.delete_finalize": [],
    "message.dispatch": [
      {
        pluginId: "send-time-test",
        handler: (context: MessageDispatchHookContext) => {
          calls.push(context.queuedMessages.map((row) => row.id));
          return { action: "proceed" };
        },
      },
    ],
  };
  setPluginHookProvider({
    listHooks: (hook) => registry[hook],
    invokeHook: (_pluginId, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: 10_000,
    isLoadingPlugins: () => false,
  });
  return calls;
}

function recordQueuedAnnouncements(): ThreadQueuedMessage[] {
  const announced: ThreadQueuedMessage[] = [];
  setPluginThreadEventEmitter({
    emitThreadEvents: () => {},
    emitTerminalInput: () => {},
    emitHostDeleted: () => {},
    emitEnvironmentRemoved: () => {},
    emitThreadCreated: () => {},
    emitThreadActive: () => {},
    emitThreadIdle: () => {},
    emitThreadFailed: () => {},
    emitThreadArchived: () => {},
    emitThreadDeleted: () => {},
    emitThreadRead: () => {},
    emitInteractionPending: () => {},
    emitMessageQueued: (entry) => announced.push(entry),
    emitMessageDispatched: () => {},
    emitMessageCancelled: () => {},
    emitThreadUnarchived: () => {},
    emitThreadParentChanged: () => {},
    emitTurnFailed: () => {},
  });
  return announced;
}

function seedIdleThread(harness: TestAppHarness, hostId: string) {
  const { host } = seedHostSession(harness.deps, { id: hostId });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: WORKSPACE_PATH,
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: WORKSPACE_PATH,
  });
  const thread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    status: "idle",
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId: `provider-${hostId}`,
    threadId: thread.id,
  });
  return thread;
}

async function scheduleMessage(
  harness: TestAppHarness,
  threadId: string,
  text: string,
  sendAt: number,
): Promise<ThreadQueuedMessage> {
  const thread = getThread(harness.db, threadId);
  if (!thread) throw new Error("expected a thread");
  const response = await acceptThreadSendRequest(harness.deps, {
    senderUserId: null,
    requestAuth: { kind: "local" },
    payload: { input: textInput(text), mode: "auto", sendAt },
    thread,
  });
  if (response.delivery !== "queued") throw new Error("expected a queued row");
  return response.queuedMessage;
}

function updateQueuedMessage(
  harness: TestAppHarness,
  row: { id: string; threadId: string },
  body: Record<string, unknown>,
) {
  return harness.app.request(
    `/api/v1/threads/${row.threadId}/queued-messages/${row.id}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

function turnRequestTexts(harness: TestAppHarness, threadId: string): string[] {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event): TurnRequestEventData =>
      turnRequestEventDataSchema.parse(JSON.parse(event.data)),
    )
    .map((request) => {
      const first = request.input[0];
      return first?.type === "text" ? first.text : "";
    });
}

describe("changing when a queued message sends", () => {
  it("dispatches a row moved earlier at its new time, through the dispatch hooks", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "host-send-time-earlier");
      const now = Date.now();
      const row = await scheduleMessage(
        harness,
        thread.id,
        "Later",
        now + HOUR_MS,
      );
      const announced = recordQueuedAnnouncements();
      const hookCalls = recordDispatchHookCalls();
      const newSendAt = now + 60_000;

      const response = await updateQueuedMessage(harness, row, {
        expectedUpdatedAt: row.updatedAt,
        sendAt: newSendAt,
      });

      expect(response.status).toBe(200);
      const updated = threadQueuedMessageSchema.parse(await readJson(response));
      expect(updated).toMatchObject({
        content: row.content,
        sendAt: newSendAt,
        state: "scheduled",
        waitingOn: { kind: "time" },
      });
      expect(announced.map((entry) => [entry.id, entry.sendAt])).toEqual([
        [row.id, newSendAt],
      ]);

      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: newSendAt - 1,
      });
      expect(turnRequestTexts(harness, thread.id)).not.toContain("Later");

      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: newSendAt + 1,
      });
      expect(turnRequestTexts(harness, thread.id)).toContain("Later");
      expect(hookCalls).toEqual([[row.id]]);
      expect(getQueuedThreadMessage(harness.db, row.id)).toBeNull();
    });
  });

  it("keeps a user's edit hold when only the time changes", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "host-send-time-held");
      const now = Date.now();
      const row = await scheduleMessage(
        harness,
        thread.id,
        "Held",
        now + HOUR_MS,
      );
      const hold = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${row.id}/edit-hold`,
        { method: "POST" },
      );
      expect(hold.status).toBe(200);
      const heldUntil = getQueuedThreadMessage(
        harness.db,
        row.id,
      )?.editHeldUntil;
      expect(heldUntil).not.toBeNull();

      const response = await updateQueuedMessage(harness, row, {
        expectedUpdatedAt: row.updatedAt,
        sendAt: now + 60_000,
      });
      expect(response.status).toBe(200);
      expect(getQueuedThreadMessage(harness.db, row.id)?.editHeldUntil).toBe(
        heldUntil,
      );

      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: now + 120_000,
      });
      expect(turnRequestTexts(harness, thread.id)).not.toContain("Held");
      expect(getQueuedThreadMessage(harness.db, row.id)).not.toBeNull();
    });
  });

  it("sends a row whose time is cleared once nothing else holds it", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "host-send-time-clear");
      const row = await scheduleMessage(
        harness,
        thread.id,
        "Whenever",
        Date.now() + HOUR_MS,
      );

      const response = await updateQueuedMessage(harness, row, {
        expectedUpdatedAt: row.updatedAt,
        sendAt: null,
      });

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        sendAt: null,
        waitingOn: null,
      });
      await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === thread.id,
      );
      expect(turnRequestTexts(harness, thread.id)).toContain("Whenever");
    });
  });

  it("refuses a time that has passed, an empty change, a claimed row and a stale version", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "host-send-time-refusals");
      const sendAt = Date.now() + HOUR_MS;
      const row = await scheduleMessage(harness, thread.id, "Pinned", sendAt);
      const claimed = await scheduleMessage(
        harness,
        thread.id,
        "Going",
        sendAt,
      );

      const past = await updateQueuedMessage(harness, row, {
        expectedUpdatedAt: row.updatedAt,
        sendAt: Date.now() - 1_000,
      });
      expect(past.status).toBe(400);

      const empty = await updateQueuedMessage(harness, row, {
        expectedUpdatedAt: row.updatedAt,
      });
      expect(empty.status).toBe(400);

      claimQueuedThreadMessageGroup(harness.db, harness.hub, claimed.id, {
        kind: "explicit-send",
      });
      const claimedResponse = await updateQueuedMessage(harness, claimed, {
        expectedUpdatedAt: claimed.updatedAt,
        sendAt: sendAt - 60_000,
      });
      expect(claimedResponse.status).toBe(409);
      await expect(readJson(claimedResponse)).resolves.toMatchObject({
        message: "Queued message is already being sent",
      });

      const moved = await updateQueuedMessage(harness, row, {
        expectedUpdatedAt: row.updatedAt,
        sendAt: sendAt + 60_000,
      });
      expect(moved.status).toBe(200);
      const stale = await updateQueuedMessage(harness, row, {
        expectedUpdatedAt: row.updatedAt,
        sendAt: sendAt - 60_000,
      });
      expect(stale.status).toBe(409);
      await expect(readJson(stale)).resolves.toMatchObject({
        message: "Queued message changed since editing began",
      });
      expect(getQueuedThreadMessage(harness.db, row.id)?.sendAt).toBe(
        sendAt + 60_000,
      );
    });
  });
});

describe("a queued bb notice", () => {
  it("reports its notice, is not editable, and refuses a rewrite", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "host-notice-not-editable");
      const notice = {
        kind: "child-outcome-batch" as const,
        subject: { kind: "thread-batch" as const, count: 2 },
      };
      const row = createQueuedThreadMessage(harness.db, harness.hub, {
        senderUserId: null,
        requestAuth: { kind: "local" },
        threadId: thread.id,
        content: textInput("[bb system]\n\nChild thread updates:"),
        senderThreadId: null,
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "auto",
        serviceTier: "default",
        waitingOn: { kind: "plugin", pluginId: "gate", reason: "Held" },
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: notice,
      });

      const listed = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
      );
      const [entry] = threadQueuedMessageSchema
        .array()
        .parse(await readJson(listed));
      expect(entry).toMatchObject({
        id: row.id,
        initiator: "system",
        systemNotice: notice,
        editable: false,
      });

      const rewrite = await updateQueuedMessage(harness, row, {
        expectedUpdatedAt: row.updatedAt,
        input: textInput("Edited by hand"),
      });
      expect(rewrite.status).toBe(409);
      await expect(readJson(rewrite)).resolves.toMatchObject({
        message: "bb system notices cannot be edited",
      });
      expect(getQueuedThreadMessage(harness.db, row.id)?.content).toBe(
        row.content,
      );
    });
  });
});

function turnRequests(
  harness: TestAppHarness,
  threadId: string,
): TurnRequestEventData[] {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}

describe("changing a queued message's execution options", () => {
  it("dispatches with the new options and keeps the ones left out", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "host-execution-change");
      const sendAt = Date.now() + HOUR_MS;
      const row = await scheduleMessage(harness, thread.id, "Switch", sendAt);

      const response = await updateQueuedMessage(harness, row, {
        expectedUpdatedAt: row.updatedAt,
        model: "gpt-5.1-codex",
        reasoningLevel: "high",
      });

      expect(response.status).toBe(200);
      const updated = threadQueuedMessageSchema.parse(await readJson(response));
      expect(updated).toMatchObject({
        content: row.content,
        model: "gpt-5.1-codex",
        permissionMode: row.permissionMode,
        reasoningLevel: "high",
        sendAt,
        serviceTier: row.serviceTier,
      });

      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: sendAt + 1,
      });
      expect(turnRequests(harness, thread.id).at(-1)?.execution).toMatchObject({
        model: "gpt-5.1-codex",
        reasoningLevel: "high",
      });
    });
  });

  it("refuses options that would split a grouped message from its group", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "host-execution-grouped");
      const sendAt = Date.now() + HOUR_MS;
      const first = await scheduleMessage(harness, thread.id, "One", sendAt);
      const second = await scheduleMessage(harness, thread.id, "Two", sendAt);
      setQueuedThreadMessageGroupBoundary({
        db: harness.db,
        expectedGroupedPrefixQueuedMessageIds: [first.id, second.id],
        groupBoundaryQueuedMessageId: second.id,
        notifier: harness.hub,
        threadId: thread.id,
      });
      const current = getQueuedThreadMessage(harness.db, second.id);

      const response = await updateQueuedMessage(harness, second, {
        expectedUpdatedAt: current?.updatedAt,
        model: "gpt-5.1-codex",
      });

      expect(response.status).toBe(409);
      expect(getQueuedThreadMessage(harness.db, second.id)?.model).toBe(
        second.model,
      );
    });
  });

  it("answers a stale version with the stale conflict, not a validation error", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedIdleThread(harness, "host-execution-stale");
      const row = await scheduleMessage(
        harness,
        thread.id,
        "Stale",
        Date.now() + HOUR_MS,
      );

      const response = await updateQueuedMessage(harness, row, {
        expectedUpdatedAt: row.updatedAt - 1,
        model: "gpt-5.1-codex",
      });

      expect(response.status).toBe(409);
      await expect(readJson(response)).resolves.toMatchObject({
        message: "Queued message changed since editing began",
      });
    });
  });
});
