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
import { afterEach, describe, expect, it, vi } from "vitest";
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
  seedQueuedMessage,
  seedThreadFixture,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import {
  withTestHarness,
  startTestServer,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { installServiceReader } from "../helpers/service-reader.js";
import { QueuedMessages, WorkspaceQueue } from "@get-bb/plugin/queue";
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

it("keeps workspace visibility separate from message edits and dispatches one explicit group", async () => {
  const server = await startTestServer();
  try {
    const {
      project,
      thread: { id: threadId },
    } = seedThreadFixture(server);
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const pluginId = "message-editor";
    const { client: messages, refused } = await installServiceReader(
      server,
      pluginId,
      QueuedMessages,
      (c) => c.create(threadId, { input: textInput("draft") }),
    );
    expect(refused).toContain("active plugin");
    const { client: workspace } = await installServiceReader(
      server,
      "queue-view",
      WorkspaceQueue,
      (c) => c.list(),
    );
    expect(workspace).not.toHaveProperty("send");
    const legacy = server.pluginService.getApi(pluginId)?.sdk.threads;
    if (!legacy) throw Error("Missing thread SDK");
    const queue = legacy.queuedMessages;
    const create = vi.spyOn(queue, "create");
    const send = vi.spyOn(queue, "send");
    const input = {
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "full" as const,
      serviceTier: "default",
    };
    const add = (text: string) =>
      messages.create(threadId, { ...input, input: [{ type: "text", text }] });
    await expect(
      Reflect.apply(messages.create, null, [
        threadId,
        { threadId: "other", input: textInput("skip") },
      ]),
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    const peer = seedThread(server.deps, { projectId: project.id });
    const held = seedQueuedMessage(server.deps, {
      threadId: peer.id,
      content: textInput("Held"),
      waitingOn: { kind: "plugin", pluginId, reason: "Review" },
    });
    const holder = { waitHolder: "plugin:message-editor" as const };
    const matches = await workspace.list(holder);
    expect(matches).toEqual(await legacy.queue.list(holder));
    expect(matches).toMatchObject([
      {
        threadId: peer.id,
        id: held.id,
        waitingOn: { kind: "plugin", pluginId, reason: "Review" },
      },
    ]);
    expect(await workspace.list({ ...holder, threadId })).toEqual([]);
    await expect(messages.delete(threadId, held.id)).rejects.toMatchObject({
      status: 404,
    });
    await messages.delete(peer.id, held.id);
    const first = await add("First");
    const second = await queue.create({
      threadId,
      ...input,
      input: textInput("Second"),
    });
    const third = await add("Third");
    expect(create).toHaveBeenCalledTimes(3);
    expect(first).toMatchObject({
      threadId,
      editable: true,
      payload: { kind: "inline" },
    });
    expect(await messages.list(threadId)).toEqual(
      await queue.list({ threadId }),
    );
    expect(await workspace.list()).toEqual(await legacy.queue.list());
    expect(await workspace.list({ threadId })).toEqual(
      await messages.list(threadId),
    );
    expect(await workspace.list({ waitHolder: "plugin:unrelated" })).toEqual(
      [],
    );
    await expect(
      messages.list(threadId, AbortSignal.abort()),
    ).rejects.toThrow();
    const reordered = await messages.reorder(threadId, third.id, {
      previousQueuedMessageId: null,
      nextQueuedMessageId: first.id,
    });
    expect(reordered.map((row) => row.id)).toEqual([
      third.id,
      first.id,
      second.id,
    ]);
    const grouping = {
      expectedGroupedPrefixQueuedMessageIds: [third.id, first.id],
      groupBoundaryQueuedMessageId: first.id,
    };
    await expect(
      messages.setGroupBoundary(threadId, {
        ...grouping,
        expectedGroupedPrefixQueuedMessageIds: [first.id, third.id],
      }),
    ).rejects.toMatchObject({ status: 409 });
    const grouped = await messages.setGroupBoundary(threadId, grouping);
    expect(grouped.map((row) => row.groupWithNext)).toEqual([
      true,
      false,
      false,
    ]);
    const tail = grouped[2]!;
    const stale = {
      threadId,
      queuedMessageId: tail.id,
      expectedUpdatedAt: tail.updatedAt - 1,
      input: textInput("stale"),
    };
    await expect(queue.update(stale)).rejects.toMatchObject({ status: 409 });
    const updated = await messages.update(threadId, tail.id, {
      expectedUpdatedAt: tail.updatedAt,
      input: textInput("Revised"),
    });
    expect(updated.content).toEqual(textInput("Revised"));
    await expect(
      messages.update(threadId, tail.id, {
        expectedUpdatedAt: tail.updatedAt - 1,
        input: textInput("stale"),
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await messages.delete(threadId, tail.id)).toMatchObject({
      ok: true,
    });
    expect(await messages.send(threadId, third.id, "auto")).toEqual({
      ok: true,
      delivery: "sent",
    });
    const queued = await waitForQueuedCommand(
      server,
      ({ command }) =>
        command.type === "thread.start" && command.threadId === threadId,
      5000,
    );
    expect(queued.command).toMatchObject({
      inputGroups: [textInput("Third"), textInput("First")],
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await workspace.list()).toEqual([]);
    expect(turnRequestTexts(server, threadId)).toHaveLength(1);
    const correction = await add("Correction");
    const reply = await messages.send(threadId, correction.id, "steer");
    expect(reply).toMatchObject({
      ok: true,
      delivery: "queued",
      queuedMessage: {
        id: correction.id,
        waitingOn: { kind: "turn-starting" },
      },
    });
    if (reply.delivery !== "queued") throw Error("Expected pending edit");
    expect(await workspace.list({ threadId })).toEqual([reply.queuedMessage]);
    expect(turnRequestTexts(server, threadId)).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await messages.delete(threadId, correction.id)).toMatchObject({
      ok: true,
    });
    await server.pluginService.setEnabled(pluginId, false);
    expect(() =>
      messages.create(threadId, { input: textInput("retired") }),
    ).toThrow();
    expect(await workspace.list()).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

it("round trips scheduled edits through a live lease and never sends the scheduled message early", async () => {
  const server = await startTestServer();
  try {
    const thread = seedIdleThread(server, "host-queue-lease");
    const prior = turnRequestTexts(server, thread.id);
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const pluginId = "lease-reader";
    const { client } = await installServiceReader(
      server,
      pluginId,
      QueuedMessages,
      (c) => c.list(thread.id),
    );
    const legacy =
      server.pluginService.getApi(pluginId)?.sdk.threads.queuedMessages;
    if (!legacy) throw Error("Missing queue");
    const row = await scheduleMessage(
      server,
      thread.id,
      "Later",
      Date.now() + HOUR_MS,
    );
    const key = { threadId: thread.id, queuedMessageId: row.id };
    const lease = await client.holdForEdit(thread.id, row.id);
    expect(lease.leaseMs).toBeGreaterThan(0);
    const before = getQueuedThreadMessage(server.db, row.id)?.editHeldUntil;
    expect(before).toBeTypeOf("number");
    const sendAt = Date.now() + 2 * HOUR_MS;
    expect(
      await client.update(thread.id, row.id, {
        expectedUpdatedAt: row.updatedAt,
        sendAt,
      }),
    ).toMatchObject({ sendAt, waitingOn: { kind: "time" } });
    expect(getQueuedThreadMessage(server.db, row.id)?.editHeldUntil).toBe(
      before,
    );
    expect(await legacy.experimental_releaseEditHold(key)).toMatchObject({
      ok: true,
    });
    expect(await legacy.experimental_holdForEdit(key)).toEqual(lease);
    expect(await client.releaseEditHold(thread.id, row.id)).toMatchObject({
      ok: true,
    });
    expect(getQueuedThreadMessage(server.db, row.id)?.editHeldUntil).toBeNull();
    expect(turnRequestTexts(server, thread.id)).toEqual(prior);
    expect(await legacy.delete(key)).toMatchObject({ ok: true });
    await expect(client.holdForEdit(thread.id, row.id)).rejects.toMatchObject({
      status: 404,
    });
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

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
