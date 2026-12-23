import { describe, expect, it } from "vitest";
import {
  STEER_CANCELED_REJECTION_REASON,
  STEER_EDITED_REJECTION_REASON,
  STEER_FORCE_SENT_REJECTION_REASON,
  THREAD_CONTEXT_CLEAR_OPERATION,
  threadScope,
  turnScope,
} from "@bb/domain";
import {
  buildPendingSteerMessagesFromEvents,
  buildThreadTimelineFromEvents,
} from "../src/build-thread-timeline.js";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT } from "../src/accepted-client-request-context.js";
import type { ThreadEventWithMeta } from "../src/group-event-projection-turns.js";

function steerRequested(
  seq: number,
  requestId: string,
  expectedTurnId: string,
  text: string,
): ThreadEventWithMeta {
  return {
    event: {
      type: "client/turn/requested",
      threadId: "thr_1",
      scope: threadScope(),
      direction: "outbound",
      requestId,
      source: "tell",
      initiator: "user",
      senderThreadId: null,
      senderUserId: "usr_1",
      systemMessageKind: "unlabeled",
      systemMessageSubject: null,
      input: [{ type: "text", text, mentions: [] }],
      target: { kind: "steer", expectedTurnId },
      request: { method: "turn/start", params: {} },
      execution: {
        model: "gemini-4-neon",
        serviceTier: "default",
        reasoningLevel: "medium",
        permissionMode: "auto",
        source: "client/turn/requested",
      },
    },
    meta: { id: `evt_${seq}`, seq, createdAt: seq * 1000 },
  };
}

function threadInterrupted(seq: number): ThreadEventWithMeta {
  return {
    event: {
      type: "system/thread/interrupted",
      threadId: "thr_1",
      scope: threadScope(),
      reason: "manual-stop",
    },
    meta: { id: `evt_${seq}`, seq, createdAt: seq * 1000 },
  };
}

function turnCompleted(seq: number, turnId: string): ThreadEventWithMeta {
  return {
    event: {
      type: "turn/completed",
      threadId: "thr_1",
      providerThreadId: "pthr_1",
      scope: turnScope(turnId),
      status: "completed",
    },
    meta: { id: `evt_${seq}`, seq, createdAt: seq * 1000 },
  };
}

function turnStarted(seq: number, turnId: string): ThreadEventWithMeta {
  return {
    event: {
      type: "turn/started",
      threadId: "thr_1",
      providerThreadId: "pthr_1",
      scope: turnScope(turnId),
    },
    meta: { id: `evt_${seq}`, seq, createdAt: seq * 1000 },
  };
}

function steerRejected(
  seq: number,
  requestId: string,
  reason: string,
): ThreadEventWithMeta {
  return {
    event: {
      type: "client/turn/rejected",
      threadId: "thr_1",
      scope: threadScope(),
      requestId,
      reason,
      message: reason,
    },
    meta: { id: `evt_${seq}`, seq, createdAt: seq * 1000 },
  };
}

describe("stale and silently rejected pending steers", () => {
  it("retires unresolved steers after manual stop so they do not reappear on later active turns", () => {
    const events: ThreadEventWithMeta[] = [
      turnStarted(1, "turn-1"),
      steerRequested(2, "creq_1111111111", "turn-1", "stuck steer 1"),
      steerRequested(3, "creq_2222222222", "turn-1", "stuck steer 2"),
      threadInterrupted(4),
      turnStarted(5, "turn-2"),
      steerRequested(6, "creq_3333333333", "turn-2", "live steer"),
    ];

    const pending = buildPendingSteerMessagesFromEvents(
      EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      events,
      { threadName: "Test thread", threadStatus: "active" },
    );

    expect(pending.map((message) => message.text)).toEqual(["live steer"]);
  });

  it("retires unresolved steers once their target turn completes", () => {
    const events: ThreadEventWithMeta[] = [
      turnStarted(1, "turn-1"),
      steerRequested(2, "creq_1111111111", "turn-1", "missed steer"),
      turnCompleted(3, "turn-1"),
      steerRequested(4, "creq_2222222222", "turn-2", "still active steer"),
    ];

    const pending = buildPendingSteerMessagesFromEvents(
      EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      events,
      { threadName: "Test thread", threadStatus: "active" },
    );

    expect(pending.map((message) => message.text)).toEqual([
      "still active steer",
    ]);
  });

  it("keeps a live root steer pending when a nested delegated turn starts", () => {
    const events: ThreadEventWithMeta[] = [
      turnStarted(1, "turn-1"),
      steerRequested(2, "creq_1111111111", "turn-1", "live root steer"),
      {
        event: {
          type: "turn/started",
          threadId: "thr_1",
          providerThreadId: "pthr_1",
          parentToolCallId: "tool-call-1",
          scope: turnScope("sub-turn-1"),
        },
        meta: { id: "evt_3", seq: 3, createdAt: 3000 },
      },
    ];

    const pending = buildPendingSteerMessagesFromEvents(
      EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      events,
      { threadName: "Test thread", threadStatus: "active" },
    );

    expect(pending.map((message) => message.text)).toEqual(["live root steer"]);
  });

  it("retires unresolved steers after a completed context clear operation", () => {
    const events: ThreadEventWithMeta[] = [
      turnStarted(1, "turn-1"),
      steerRequested(2, "creq_1111111111", "turn-1", "before clear"),
      {
        event: {
          type: "system/operation",
          threadId: "thr_1",
          scope: threadScope(),
          operationId: "op_1",
          operation: THREAD_CONTEXT_CLEAR_OPERATION,
          status: "completed",
          message: "Cleared context",
        },
        meta: { id: "evt_3", seq: 3, createdAt: 3000 },
      },
    ];

    const pending = buildPendingSteerMessagesFromEvents(
      EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      events,
      { threadName: "Test thread", threadStatus: "active" },
    );

    expect(pending).toEqual([]);
  });

  it("does not treat a steer accepted after turn/completed as pending or failed", () => {
    const events: ThreadEventWithMeta[] = [
      turnStarted(1, "turn-1"),
      steerRequested(2, "creq_1111111111", "turn-1", "late accepted steer"),
      turnCompleted(3, "turn-1"),
      turnStarted(4, "turn-2"),
      {
        event: {
          type: "turn/input/accepted",
          threadId: "thr_1",
          providerThreadId: "pthr_1",
          scope: turnScope("turn-2"),
          clientRequestId: "creq_1111111111",
        },
        meta: { id: "evt_5", seq: 5, createdAt: 5000 },
      },
      {
        event: {
          type: "system/error",
          threadId: "thr_1",
          scope: threadScope(),
          code: "thread_command_failed",
          message: "late command error",
        },
        meta: { id: "evt_6", seq: 6, createdAt: 6000 },
      },
    ];

    const timeline = buildThreadTimelineFromEvents({
      acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      contextWindowEvents: [],
      events,
      options: {
        completedTurnDisplay: "flat",
        includeDiagnosticOperations: false,
        includeNestedRows: true,
        isLatestPage: true,
        omitSettledDelegationChildRows: false,
        providerId: "antigravity-plus",
        summarizeShellCommands: false,
        threadName: "Test thread",
        threadStatus: "active",
        workspaceRoot: null,
      },
    });

    expect(timeline.pendingSteers).toEqual([]);
    const rejectedUserRows = timeline.rows.filter(
      (row) =>
        row.kind === "conversation" &&
        row.role === "user" &&
        row.turnRequest.status === "rejected",
    );
    expect(rejectedUserRows).toEqual([]);
  });

  it("hides canceled, edited, and force-sent steers without showing Steer failed", () => {
    const events: ThreadEventWithMeta[] = [
      turnStarted(1, "turn-1"),
      steerRequested(2, "creq_1111111111", "turn-1", "canceled steer"),
      steerRejected(3, "creq_1111111111", STEER_CANCELED_REJECTION_REASON),
      steerRequested(4, "creq_2222222222", "turn-1", "edited steer"),
      steerRejected(5, "creq_2222222222", STEER_EDITED_REJECTION_REASON),
      steerRequested(6, "creq_3333333333", "turn-1", "forced steer"),
      steerRejected(7, "creq_3333333333", STEER_FORCE_SENT_REJECTION_REASON),
      steerRequested(8, "creq_4444444444", "turn-1", "still pending"),
    ];

    const timeline = buildThreadTimelineFromEvents({
      acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      contextWindowEvents: [],
      events,
      options: {
        completedTurnDisplay: "flat",
        includeDiagnosticOperations: false,
        includeNestedRows: true,
        isLatestPage: true,
        omitSettledDelegationChildRows: false,
        providerId: "antigravity-plus",
        summarizeShellCommands: false,
        threadName: "Test thread",
        threadStatus: "active",
        workspaceRoot: null,
      },
    });

    expect(timeline.pendingSteers.map((row) => row.text)).toEqual([
      "still pending",
    ]);
    const userRowTexts = timeline.rows
      .filter((row) => row.kind === "conversation" && row.role === "user")
      .map((row) => row.text);
    expect(userRowTexts).toEqual([]);
  });
});
