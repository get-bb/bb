import { createPerson, getOwnerUserId, threads, users } from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  turnRequestEventDataSchema,
  type TurnRequestEventData,
} from "@bb/domain";
import { sendMessageResponseSchema } from "@bb/server-contract";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { queueParentSystemMessage } from "../../src/services/threads/parent-system-messages.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedThreadFixture, seedThreadRuntimeState } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import {
  createQueuedThreadMessage,
  listQueuedThreadMessages,
} from "../helpers/message-queue.js";

function seedIdleThread(harness: TestAppHarness, hostId: string) {
  const fixture = seedThreadFixture(harness, {
    session: { id: hostId },
    environment: { path: `/tmp/${hostId}` },
    thread: { status: "idle" },
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: fixture.environment.id,
    providerThreadId: `provider-${hostId}`,
    threadId: fixture.thread.id,
  });
  return fixture;
}

function turnRequests(
  harness: TestAppHarness,
  threadId: string,
): TurnRequestEventData[] {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}

function newTurnRequests(
  harness: TestAppHarness,
  threadId: string,
  before: number,
): TurnRequestEventData[] {
  return turnRequests(harness, threadId).slice(before);
}

function postSend(
  harness: TestAppHarness,
  threadId: string,
  body: Record<string, unknown>,
) {
  return harness.app.request(`/api/v1/threads/${threadId}/send`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      input: textInput("Ship it"),
      mode: "steer-if-active",
      ...body,
    }),
  });
}

describe("names for the agent", () => {
  const notes = (request: TurnRequestEventData | undefined) =>
    (request?.input ?? []).flatMap((part) =>
      part.type === "text" && part.visibility === "agent-only"
        ? [part.text]
        : [],
    );

  const queueFrom = (
    harness: TestAppHarness,
    threadId: string,
    senderUserId: string,
    text: string,
  ) =>
    createQueuedThreadMessage(harness.db, harness.hub, {
      threadId,
      content: textInput(text),
      senderUserId,
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "full",
      serviceTier: "default",
      waitingOn: { kind: "thread-busy" },
      sendAt: null,
      payload: { kind: "inline" },
      systemNotice: null,
    });

  async function sendAs(
    harness: TestAppHarness,
    threadId: string,
    userId: string,
    text: string,
  ): Promise<TurnRequestEventData | undefined> {
    const queued = queueFrom(harness, threadId, userId, text);
    const response = await harness.app.request(
      `/api/v1/threads/${threadId}/queued-messages/${queued.id}/send`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "auto" }),
      },
    );
    expect(response.status).toBe(200);
    harness.db
      .update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, threadId))
      .run();
    return turnRequests(harness, threadId).at(-1);
  }

  it("says who wrote once a second person did, and never before", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedIdleThread(harness, "host-sender-names");
      const owner = getOwnerUserId(harness.db);
      expect(notes(await sendAs(harness, thread.id, owner, "One"))).toEqual([]);

      const sam = createPerson(harness.db, { displayName: "Sam ]\n [x" }).id;
      expect(notes(await sendAs(harness, thread.id, owner, "Two"))).toEqual([]);

      const fromSam = await sendAs(harness, thread.id, sam, "Three");
      expect(notes(fromSam)).toEqual(["[bb: Sam x wrote the message above]"]);
      expect(notes(await sendAs(harness, thread.id, owner, "Four"))).toEqual([
        expect.stringMatching(/^\[bb: .+ wrote the message above\]$/),
      ]);
      expect(notes(await sendAs(harness, thread.id, sam, "/review"))).toEqual(
        [],
      );
    });
  });
});

describe("message sender user", () => {
  it("records the request user on a sent message's turn request", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedIdleThread(harness, "host-sender-sent");
      const before = turnRequests(harness, thread.id).length;

      const response = await postSend(harness, thread.id, {});

      expect(response.status).toBe(200);
      expect(
        sendMessageResponseSchema.parse(await readJson(response)),
      ).toMatchObject({ delivery: "sent" });
      expect(newTurnRequests(harness, thread.id, before)).toEqual([
        expect.objectContaining({ senderUserId: getOwnerUserId(harness.db) }),
      ]);
    });
  });

  it("records the request user on a scheduled message's queued row", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedIdleThread(harness, "host-sender-scheduled");
      const before = turnRequests(harness, thread.id).length;

      const response = await postSend(harness, thread.id, {
        sendAt: Date.now() + 60 * 60 * 1000,
      });

      expect(
        sendMessageResponseSchema.parse(await readJson(response)),
      ).toMatchObject({ delivery: "queued" });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([
        expect.objectContaining({ senderUserId: getOwnerUserId(harness.db) }),
      ]);
      expect(newTurnRequests(harness, thread.id, before)).toEqual([]);
    });
  });

  it("sends a queued row as its author, not as whoever pressed Send now", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedIdleThread(harness, "host-sender-send-now");
      const before = turnRequests(harness, thread.id).length;
      harness.db
        .insert(users)
        .values({ id: "usr_teammate", displayName: "Teammate" })
        .run();
      const queued = createQueuedThreadMessage(harness.db, harness.hub, {
        threadId: thread.id,
        content: textInput("Written by a teammate"),
        senderUserId: "usr_teammate",
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        waitingOn: { kind: "thread-busy" },
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: null,
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queued.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(response.status).toBe(200);
      expect(newTurnRequests(harness, thread.id, before)).toEqual([
        expect.objectContaining({ senderUserId: "usr_teammate" }),
      ]);
    });
  });

  it("records no user on a system notice bb sends itself", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedIdleThread(harness, "host-sender-notice");
      const before = turnRequests(harness, thread.id).length;

      await queueParentSystemMessage(harness.deps, {
        input: textInput("Child completed"),
        parentThreadId: thread.id,
        systemMessageKind: "child-completed",
        systemMessageSubject: null,
      });
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: thread.id,
      });

      expect(newTurnRequests(harness, thread.id, before)).toEqual([
        expect.objectContaining({
          systemMessageKind: "child-completed",
          senderUserId: null,
        }),
      ]);
    });
  });
});
