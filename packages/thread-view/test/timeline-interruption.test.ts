import { describe, expect, it } from "vitest";
import type { ThreadEventRow } from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import {
  createTimelineEventFactory,
  flattenTimelineRows,
  renderTimelineFixture,
} from "./timeline-test-harness.js";

type TimelineWorkRow = Extract<TimelineRow, { kind: "work" }>;
type TimelineSystemRow = Extract<TimelineRow, { kind: "system" }>;

function getOnlyWorkRowByCallId(
  rows: readonly TimelineRow[],
  callId: string,
): TimelineWorkRow {
  const matches = flattenTimelineRows(rows).filter(
    (row): row is TimelineWorkRow =>
      row.kind === "work" && "callId" in row && row.callId === callId,
  );
  expect(matches).toHaveLength(1);
  const row = matches[0];
  if (!row) {
    throw new Error(`Expected work row for ${callId}`);
  }
  return row;
}

function getTopLevelSystemRows(
  rows: readonly TimelineRow[],
): TimelineSystemRow[] {
  return rows.filter((row): row is TimelineSystemRow => row.kind === "system");
}

function renderIdleTimeline(events: ThreadEventRow[]) {
  return renderTimelineFixture({
    events,
    projectionOptions: {
      threadStatus: "idle",
      turnMessageDetail: "full",
    },
  });
}

describe("timeline interruption projection", () => {
  it("renders a completed reply after Stop without accepting late deltas", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const stoppedEvents = [
      event.turnStarted({ createdAt: 0 }),
      event.systemThreadInterrupted({ createdAt: 1_000 }),
      event.assistantDelta({
        itemId: "reply-after-stop",
        delta: "Discard this unfinished text.",
        createdAt: 2_000,
      }),
    ];

    expect(
      renderIdleTimeline(stoppedEvents).messages.filter(
        (message) => message.kind === "assistant-text",
      ),
    ).toEqual([]);

    const timeline = renderIdleTimeline([
      ...stoppedEvents,
      event.assistantCompleted({
        itemId: "reply-after-stop",
        text: "Persisted reply.",
        createdAt: 3_000,
      }),
      event.assistantDelta({
        itemId: "another-late-reply",
        delta: "This must not reopen the stopped turn.",
        createdAt: 4_000,
      }),
      event.assistantCompleted({
        itemId: "reply-after-stop",
        text: "Duplicate completion must not replace the reply.",
        createdAt: 5_000,
      }),
      event.turnCompleted({ status: "interrupted", createdAt: 6_000 }),
    ]);

    expect(
      timeline.messages.filter((message) => message.kind === "assistant-text"),
    ).toEqual([
      expect.objectContaining({
        text: "Persisted reply.",
        status: "completed",
      }),
    ]);
    expect(flattenTimelineRows(timeline.rows)).toContainEqual(
      expect.objectContaining({
        kind: "conversation",
        role: "assistant",
        text: "Persisted reply.",
      }),
    );
  });

  it("keeps post-turn automatic compaction pending while the thread is idle", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const events = [
      event.turnStarted({ createdAt: 0 }),
      event.turnCompleted({ createdAt: 1_000 }),
      event.contextCompactionStarted({ createdAt: 2_000 }),
    ];
    const timeline = renderIdleTimeline(events);

    expect(timeline.messages).toContainEqual(
      expect.objectContaining({
        kind: "operation",
        opType: "compaction",
        status: "pending",
        title: "Compacting context",
        completedAt: null,
      }),
    );

    const completedTimeline = renderIdleTimeline([
      ...events,
      event.threadCompacted({ createdAt: 3_000 }),
    ]);
    expect(completedTimeline.messages).toContainEqual(
      expect.objectContaining({
        kind: "operation",
        opType: "compaction",
        status: "completed",
        title: "Context compacted",
        completedAt: 3_000,
      }),
    );
  });

  it("settles a skipped manual compaction from the provider warning", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const timeline = renderIdleTimeline([
      event.turnStarted({ createdAt: 0 }),
      event.contextCompactionStarted({ createdAt: 1_000 }),
      event.providerWarning({
        category: "compaction-skipped",
        summary: "Context compaction skipped",
        details: "Compaction failed: Nothing to compact (session too small)",
        createdAt: 2_000,
      }),
      event.turnCompleted({ createdAt: 3_000 }),
    ]);

    expect(timeline.messages).toContainEqual(
      expect.objectContaining({
        kind: "operation",
        opType: "compaction",
        status: "completed",
        title: "Context compaction skipped",
        detail: "Compaction failed: Nothing to compact (session too small)",
        completedAt: 2_000,
      }),
    );
    expect(
      timeline.messages.some(
        (message) =>
          message.kind === "operation" && message.opType === "warning",
      ),
    ).toBe(false);
  });

  it("drops the skip reason when the compaction completes after all", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const timeline = renderTimelineFixture({
      events: [
        event.turnStarted({ createdAt: 0 }),
        event.contextCompactionStarted({ createdAt: 1_000 }),
        event.providerWarning({
          category: "compaction-skipped",
          summary: "Context compaction skipped",
          details: "Not enough messages to compact.",
          createdAt: 2_000,
        }),
        event.contextCompactionCompleted({ createdAt: 3_000 }),
      ],
      projectionOptions: {
        threadStatus: "active",
        turnMessageDetail: "full",
      },
    });

    const compaction = timeline.messages.find(
      (message) =>
        message.kind === "operation" && message.opType === "compaction",
    );
    expect(compaction).toMatchObject({
      status: "completed",
      title: "Context compacted",
    });
    expect(compaction).toHaveProperty("detail", undefined);
  });

  it("keeps a pending compaction and renders an unrelated warning in the same turn", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const timeline = renderTimelineFixture({
      events: [
        event.turnStarted({ createdAt: 0 }),
        event.contextCompactionStarted({ createdAt: 1_000 }),
        event.providerWarning({
          summary: "Model fallback",
          details: "Requested model unavailable; using a fallback.",
          createdAt: 2_000,
        }),
      ],
      projectionOptions: {
        threadStatus: "active",
        turnMessageDetail: "full",
      },
    });

    expect(timeline.messages).toContainEqual(
      expect.objectContaining({
        kind: "operation",
        opType: "compaction",
        status: "pending",
        title: "Compacting context",
        completedAt: null,
      }),
    );
    expect(timeline.messages).toContainEqual(
      expect.objectContaining({
        kind: "operation",
        opType: "warning",
        title: "Model fallback",
        detail: "Requested model unavailable; using a fallback.",
      }),
    );
  });

  it("interrupts post-turn compaction when the thread is explicitly interrupted", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const timeline = renderIdleTimeline([
      event.turnStarted({ createdAt: 0 }),
      event.turnCompleted({ createdAt: 1_000 }),
      event.contextCompactionStarted({ createdAt: 2_000 }),
      event.systemThreadInterrupted({ createdAt: 3_000 }),
    ]);

    expect(timeline.messages).toContainEqual(
      expect.objectContaining({
        kind: "operation",
        opType: "compaction",
        status: "interrupted",
        title: "Context compaction interrupted",
        completedAt: 3_000,
      }),
    );
  });

  it("does not apply an old thread interruption to a later compaction", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const timeline = renderIdleTimeline([
      event.turnStarted({ turnId: "turn-a", createdAt: 0 }),
      event.turnCompleted({
        turnId: "turn-a",
        status: "interrupted",
        createdAt: 1_000,
      }),
      event.systemThreadInterrupted({ createdAt: 1_100 }),
      event.turnStarted({ turnId: "turn-b", createdAt: 2_000 }),
      event.turnCompleted({ turnId: "turn-b", createdAt: 3_000 }),
      event.contextCompactionStarted({
        turnId: "turn-b",
        createdAt: 4_000,
      }),
    ]);

    expect(timeline.messages).toContainEqual(
      expect.objectContaining({
        kind: "operation",
        opType: "compaction",
        status: "pending",
        title: "Compacting context",
        completedAt: null,
      }),
    );
  });

  it("keeps each interruption time separate from the live command", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const startCommand = (turnId: string) => [
      event.turnStarted({ turnId }),
      event.commandStarted({
        turnId,
        itemId: `cmd-${turnId}`,
        command: "pnpm test",
      }),
    ];
    const timeline = renderTimelineFixture({
      events: [
        ...startCommand("a"),
        event.turnCompleted({
          turnId: "a",
          status: "interrupted",
          createdAt: 3,
        }),
        ...startCommand("b"),
        event.systemThreadInterrupted({ createdAt: 6 }),
        ...startCommand("c"),
      ],
      projectionOptions: { threadStatus: "active", turnMessageDetail: "full" },
    });

    expect(getOnlyWorkRowByCallId(timeline.rows, "cmd-a")).toMatchObject({
      status: "interrupted",
      completedAt: 3,
    });
    expect(getOnlyWorkRowByCallId(timeline.rows, "cmd-b")).toMatchObject({
      status: "interrupted",
      completedAt: 6,
    });
    expect(getOnlyWorkRowByCallId(timeline.rows, "cmd-c")).toMatchObject({
      status: "pending",
      completedAt: null,
    });
  });

  it("uses interrupted turn completion time for pending command and tool rows", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const timeline = renderIdleTimeline([
      event.turnStarted({ createdAt: 0 }),
      event.commandStarted({
        itemId: "cmd-1",
        command: "pnpm test",
        createdAt: 1_000,
      }),
      event.toolCallStarted({
        itemId: "tool-1",
        tool: "LookupTool",
        arguments: { query: "select:TodoWrite" },
        createdAt: 2_000,
      }),
      event.turnCompleted({
        status: "interrupted",
        createdAt: 6_000,
      }),
    ]);

    const commandRow = getOnlyWorkRowByCallId(timeline.rows, "cmd-1");
    const toolRow = getOnlyWorkRowByCallId(timeline.rows, "tool-1");

    expect(commandRow).toMatchObject({
      workKind: "command",
      status: "interrupted",
      startedAt: 1_000,
      completedAt: 6_000,
    });
    expect(toolRow).toMatchObject({
      workKind: "tool",
      status: "interrupted",
      startedAt: 2_000,
      completedAt: 6_000,
    });
  });

  it("uses system interruption time for pending command and web rows", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const timeline = renderIdleTimeline([
      event.turnStarted({ createdAt: 0 }),
      event.commandStarted({
        itemId: "cmd-1",
        command: "pnpm test",
        createdAt: 1_000,
      }),
      event.webSearchStarted({
        itemId: "web-1",
        queries: ["timeline renderer"],
        createdAt: 2_000,
      }),
      event.systemThreadInterrupted({ createdAt: 5_000 }),
    ]);

    const commandRow = getOnlyWorkRowByCallId(timeline.rows, "cmd-1");
    const webRow = getOnlyWorkRowByCallId(timeline.rows, "web-1");

    expect(commandRow).toMatchObject({
      workKind: "command",
      status: "interrupted",
      startedAt: 1_000,
      completedAt: 5_000,
    });
    expect(webRow).toMatchObject({
      workKind: "web-search",
      status: "interrupted",
      startedAt: 2_000,
      completedAt: 5_000,
    });
  });

  it("omits an interruption operation row when the preceding error already explains the failed turn", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const timeline = renderIdleTimeline([
      event.turnStarted({ createdAt: 0 }),
      event.commandStarted({
        itemId: "cmd-1",
        command: "pnpm test",
        createdAt: 1_000,
      }),
      event.turnCompleted({
        status: "interrupted",
        createdAt: 6_000,
      }),
      event.systemError({
        code: "thread_command_failed",
        message: "Thread interrupted because the host daemon disconnected",
        detail: "Please retry the thread to continue.",
        createdAt: 6_000,
      }),
      event.systemThreadInterrupted({
        reason: "host-daemon-restarted",
        createdAt: 6_000,
      }),
    ]);

    expect(getTopLevelSystemRows(timeline.rows)).toEqual([
      expect.objectContaining({
        systemKind: "error",
        title: "Thread interrupted because the host daemon disconnected",
        detail: "Please retry the thread to continue.",
      }),
    ]);
  });
});
