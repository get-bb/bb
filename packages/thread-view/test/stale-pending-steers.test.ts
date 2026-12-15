import { describe, expect, it } from "vitest";
import {
  createTimelineEventFactory,
  renderTimelineFixture,
} from "./timeline-test-harness.js";
import type { TimelineEventFactory } from "./timeline-test-harness.js";

type TimelineFixtureEvent = ReturnType<
  TimelineEventFactory[keyof TimelineEventFactory]
>;

function renderActiveTimeline(events: TimelineFixtureEvent[]) {
  return renderTimelineFixture({
    events,
    projectionOptions: {
      threadStatus: "active",
      turnMessageDetail: "summary",
    },
  });
}

function pendingSteerTexts(events: TimelineFixtureEvent[]): string[] {
  return renderActiveTimeline(events).pendingSteers.flatMap((row) =>
    row.kind === "conversation" && row.role === "user" ? [row.text] : [],
  );
}

describe("pending steers from ended turns", () => {
  it.each(["completed", "interrupted", "failed"] as const)(
    "drops an unacknowledged steer once a later turn starts after a %s turn",
    (status) => {
      const event = createTimelineEventFactory({ threadId: "thread-1" });
      const texts = pendingSteerTexts([
        event.turnStarted({ turnId: "turn-1" }),
        event.clientTurnRequested({
          target: { kind: "steer", expectedTurnId: "turn-1" },
          text: "Steer for the first turn",
        }),
        event.turnCompleted({ turnId: "turn-1", status }),
        event.turnStarted({ turnId: "turn-2" }),
        event.assistantCompleted({
          itemId: "assistant-2",
          text: "Working on the next turn.",
          turnId: "turn-2",
        }),
      ]);

      expect(texts).toEqual([]);
    },
  );

  it("drops an unacknowledged steer once a stopped thread receives a new request", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const texts = pendingSteerTexts([
      event.turnStarted({ turnId: "turn-1" }),
      event.clientTurnRequested({
        target: { kind: "auto", expectedTurnId: "turn-1" },
        text: "Steer for the stopped turn",
      }),
      event.turnCompleted({ turnId: "turn-1", status: "interrupted" }),
      event.systemThreadInterrupted({ reason: "manual-stop" }),
      event.clientTurnRequested({
        target: { kind: "new-turn" },
        text: "Start over",
      }),
    ]);

    expect(texts).toEqual([]);
  });

  it("drops an unacknowledged steer when the thread was interrupted without a turn completion", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const texts = pendingSteerTexts([
      event.turnStarted({ turnId: "turn-1" }),
      event.clientTurnRequested({
        target: { kind: "steer", expectedTurnId: "turn-1" },
        text: "Steer before the host went away",
      }),
      event.systemThreadInterrupted({ reason: "host-daemon-restarted" }),
      event.clientTurnRequested({
        target: { kind: "new-turn" },
        text: "Continue",
      }),
    ]);

    expect(texts).toEqual([]);
  });

  it("does not resurrect steers from before a context clear", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const texts = pendingSteerTexts([
      event.turnStarted({ turnId: "turn-1" }),
      event.clientTurnRequested({
        target: { kind: "steer", expectedTurnId: "turn-1" },
        text: "Steer before the clear",
      }),
      event.turnCompleted({ turnId: "turn-1", status: "interrupted" }),
      event.systemOperation({
        message: "Context cleared",
        operation: "context_clear",
        operationId: "op-clear",
        status: "completed",
      }),
    ]);

    expect(texts).toEqual([]);
  });

  it("keeps showing a steer sent to the current turn after an earlier stale steer", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const texts = pendingSteerTexts([
      event.turnStarted({ turnId: "turn-1" }),
      event.clientTurnRequested({
        target: { kind: "steer", expectedTurnId: "turn-1" },
        text: "Stale steer",
      }),
      event.turnCompleted({ turnId: "turn-1", status: "interrupted" }),
      event.clientTurnRequested({
        target: { kind: "new-turn" },
        text: "Next task",
      }),
      event.turnStarted({ turnId: "turn-2" }),
      event.clientTurnRequested({
        target: { kind: "steer", expectedTurnId: "turn-2" },
        text: "Current steer",
      }),
    ]);

    expect(texts).toEqual(["Current steer"]);
  });

  it("keeps every unacknowledged steer for the running turn", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const texts = pendingSteerTexts([
      event.turnStarted({ turnId: "turn-1" }),
      event.clientTurnRequested({
        target: { kind: "steer", expectedTurnId: "turn-1" },
        text: "First steer",
      }),
      event.clientTurnRequested({
        target: { kind: "steer", expectedTurnId: "turn-1" },
        text: "Second steer",
      }),
    ]);

    expect(texts).toEqual(["First steer", "Second steer"]);
  });

  it("keeps a steer pending while its ended turn awaits redelivery", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const texts = pendingSteerTexts([
      event.turnStarted({ turnId: "turn-1" }),
      event.clientTurnRequested({
        target: { kind: "steer", expectedTurnId: "turn-1" },
        text: "Late steer",
      }),
      event.turnCompleted({ turnId: "turn-1" }),
    ]);

    expect(texts).toEqual(["Late steer"]);
  });

  it("keeps a steer pending across a nested delegated turn", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const texts = pendingSteerTexts([
      event.turnStarted({ turnId: "turn-1" }),
      event.clientTurnRequested({
        target: { kind: "steer", expectedTurnId: "turn-1" },
        text: "Steer during delegation",
      }),
      event.turnStarted({
        parentToolCallId: "delegation-call-1",
        turnId: "child-turn-1",
      }),
    ]);

    expect(texts).toEqual(["Steer during delegation"]);
  });

  it("renders a redelivered steer accepted by the next turn as accepted", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const request = event.clientTurnRequested({
      target: { kind: "steer", expectedTurnId: "turn-1" },
      text: "Redelivered steer",
    });
    const timeline = renderActiveTimeline([
      event.turnStarted({ turnId: "turn-1" }),
      request,
      event.turnCompleted({ turnId: "turn-1" }),
      event.turnStarted({ turnId: "turn-2" }),
      event.inputAccepted({
        clientRequestId: request.data.requestId,
        turnId: "turn-2",
      }),
    ]);

    expect(timeline.pendingSteers).toEqual([]);
    expect(timeline.text).toContain("Redelivered steer");
    expect(timeline.text).not.toContain("steer pending");
  });

  it("still renders a steer rejected after its turn ended as failed", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const request = event.clientTurnRequested({
      target: { kind: "steer", expectedTurnId: "turn-1" },
      text: "Rejected late steer",
    });
    const timeline = renderActiveTimeline([
      event.turnStarted({ turnId: "turn-1" }),
      request,
      event.turnCompleted({ turnId: "turn-1" }),
      event.turnStarted({ turnId: "turn-2" }),
      event.clientTurnRejected({ requestId: request.data.requestId }),
    ]);

    expect(timeline.pendingSteers).toEqual([]);
    expect(timeline.text).toContain("steer failed");
  });
});
