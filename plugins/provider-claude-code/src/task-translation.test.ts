import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ThreadEvent,
  ThreadEventBackgroundTaskItem,
  ThreadEventItem,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import {
  TURN_1,
  TURN_2,
  createClaudeDeltaHarness,
  loadFixture,
  loadSessionFixture,
  spawningToolUseFor,
  spawningToolUseMessage,
  threadScope,
  turnScope,
} from "./delta-test-harness.js";

const PROGRESS_THROTTLE_MS = 500;

function isBackgroundTaskItem(
  item: ThreadEventItem,
): item is ThreadEventBackgroundTaskItem {
  return item.type === "backgroundTask";
}

function backgroundTaskItem(event: ThreadEvent): ThreadEventBackgroundTaskItem {
  if (
    (event.type === "item/started" ||
      event.type === "item/backgroundTask/progress" ||
      event.type === "item/backgroundTask/completed") &&
    isBackgroundTaskItem(event.item)
  ) {
    return event.item;
  }
  throw new Error(`Event ${event.type} did not carry a backgroundTask item`);
}

const TASK_EVENT_TYPES = [
  "item/backgroundTask/progress",
  "item/backgroundTask/completed",
] as const;

function collectTaskEvents(events: ThreadEvent[]): ThreadEvent[] {
  return events.filter(
    (event) =>
      (TASK_EVENT_TYPES as readonly string[]).includes(event.type) ||
      (event.type === "item/started" && isBackgroundTaskItem(event.item)),
  );
}

describe("claude-code background task translation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function advanceClock(ms: number): void {
    vi.setSystemTime(Date.now() + ms);
  }

  it("translates a captured workflow session into one started/progress/completed lifecycle", () => {
    const harness = createClaudeDeltaHarness();
    const allEvents: ThreadEvent[] = [];

    for (const message of loadSessionFixture("workflow-mini.ndjson")) {
      advanceClock(PROGRESS_THROTTLE_MS + 1);
      allEvents.push(
        ...harness.translate(message, {
          threadId: "bb-thread-1",
        }),
      );
    }

    const taskEvents = collectTaskEvents(allEvents);
    const started = taskEvents.filter((e) => e.type === "item/started");
    const progress = taskEvents.filter(
      (e) => e.type === "item/backgroundTask/progress",
    );
    const completed = taskEvents.filter(
      (e) => e.type === "item/backgroundTask/completed",
    );

    expect(started).toHaveLength(1);
    expect(progress.length).toBeGreaterThanOrEqual(1);
    expect(completed).toHaveLength(1);

    const startedItem = backgroundTaskItem(started[0]!);
    expect(startedItem).toMatchObject({
      id: harness.itemId("task:wu7ol9ras", "bb-thread-1"),
      taskType: "local_workflow",
      workflowName: "fixture-mini",
      status: "pending",
      taskStatus: "running",
      skipTranscript: false,
      parentToolCallId: harness.itemId(
        "toolu_012BkJCmbBgNqL6SXPKNfPvE",
        "bb-thread-1",
      ),
    });
    expect(started[0]!.scope.kind).toBe("turn");
    for (const event of [...progress, ...completed]) {
      expect(event.scope).toEqual(threadScope());
    }

    const finalItem = backgroundTaskItem(completed[0]!);
    expect(finalItem.status).toBe("completed");
    expect(finalItem.taskStatus).toBe("completed");
    expect(finalItem.summary).toBe(
      'Dynamic workflow "Tiny fixture workflow for BB capture" completed',
    );
    expect(finalItem.usage).toEqual({
      totalTokens: 26674,
      toolUses: 0,
      durationMs: 3277,
    });
    expect(finalItem.workflow?.agents.map((a) => a.label)).toEqual([
      "alpha",
      "bravo",
      "combine",
    ]);
    expect(finalItem.workflow?.agents.map((a) => a.state)).toEqual([
      "done",
      "done",
      "done",
    ]);
    expect(finalItem.workflow?.phases.map((p) => p.title)).toEqual([
      "Scan",
      "Summarize",
    ]);
  });

  it("folds delta batches: agents from earlier batches survive later partial batches", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseFor(loadFixture("task-started-workflow.json")),
      context,
    );
    harness.translate(loadFixture("task-started-workflow.json"), context);

    advanceClock(PROGRESS_THROTTLE_MS + 1);
    const batch1 = harness.translate(
      loadFixture("task-progress-workflow-batch1.json"),
      context,
    );
    const batch1Item = backgroundTaskItem(batch1[0]!);
    expect(batch1Item.workflow?.agents).toHaveLength(2);

    advanceClock(PROGRESS_THROTTLE_MS + 1);
    const batch2 = harness.translate(
      loadFixture("task-progress-workflow-delta.json"),
      context,
    );
    const batch2Item = backgroundTaskItem(batch2[0]!);
    expect(batch2Item.workflow?.agents.map((a) => a.label)).toEqual([
      "alpha",
      "bravo",
    ]);
    expect(batch2Item.workflow?.agents[0]).toMatchObject({
      state: "running",
      tokens: 8886,
    });
    expect(batch2Item.workflow?.agents[1]).toMatchObject({
      state: "running",
      label: "bravo",
    });
    expect(batch2Item.workflow?.agents[1]?.tokens).toBeUndefined();
    expect(batch2Item.workflow?.phases).toHaveLength(2);
  });

  it("throttles progress events but flushes status transitions immediately", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseFor(loadFixture("task-started-workflow.json")),
      context,
    );
    harness.translate(loadFixture("task-started-workflow.json"), context);

    advanceClock(100);
    const throttled = harness.translate(
      loadFixture("task-progress-workflow-batch1.json"),
      context,
    );
    expect(collectTaskEvents(throttled)).toHaveLength(0);

    advanceClock(100);
    const updated = harness.translate(
      {
        type: "system",
        subtype: "task_updated",
        task_id: "wu7ol9ras",
        patch: { status: "paused" },
        uuid: "u-1",
        session_id: "s-1",
      },
      context,
    );
    const updatedTaskEvents = collectTaskEvents(updated);
    expect(updatedTaskEvents).toHaveLength(1);
    const pausedItem = backgroundTaskItem(updatedTaskEvents[0]!);
    expect(pausedItem.taskStatus).toBe("paused");
    expect(pausedItem.status).toBe("pending");
    expect(pausedItem.workflow?.agents).toHaveLength(2);

    advanceClock(PROGRESS_THROTTLE_MS + 1);
    const flushed = harness.translate(
      loadFixture("task-progress-workflow-delta.json"),
      context,
    );
    expect(collectTaskEvents(flushed)).toHaveLength(1);
  });

  it("maps killed to a failed item and stopped to an interrupted item", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseFor(loadFixture("task-started-workflow.json")),
      context,
    );
    harness.translate(loadFixture("task-started-workflow.json"), context);
    const killed = harness.translate(
      {
        type: "system",
        subtype: "task_updated",
        task_id: "wu7ol9ras",
        patch: { status: "killed", error: "killed by user" },
        uuid: "u-1",
        session_id: "s-1",
      },
      context,
    );
    const killedItem = backgroundTaskItem(collectTaskEvents(killed)[0]!);
    expect(killedItem.status).toBe("failed");
    expect(killedItem.taskStatus).toBe("killed");
    expect(killedItem.error).toBe("killed by user");

    const stopped = harness.translate(
      {
        type: "system",
        subtype: "task_notification",
        task_id: "wu7ol9ras",
        status: "stopped",
        output_file: "",
        summary: "Dynamic workflow stopped",
        uuid: "u-2",
        session_id: "s-1",
      },
      context,
    );
    const stoppedEvents = collectTaskEvents(stopped);
    expect(stoppedEvents[0]?.type).toBe("item/backgroundTask/completed");
    const stoppedItem = backgroundTaskItem(stoppedEvents[0]!);
    expect(stoppedItem.status).toBe("interrupted");
    expect(stoppedItem.taskStatus).toBe("stopped");
    expect(stoppedItem.outputFile).toBeUndefined();
  });

  it("materializes subagent tasks while preserving the delegation tool call", () => {
    const harness = createClaudeDeltaHarness();
    const allEvents: ThreadEvent[] = [];

    for (const message of loadSessionFixture("subagent-foreground.ndjson")) {
      advanceClock(PROGRESS_THROTTLE_MS + 1);
      allEvents.push(
        ...harness.translate(message, {
          threadId: "bb-thread-1",
        }),
      );
    }

    const taskEvents = collectTaskEvents(allEvents);
    expect(taskEvents.map((event) => event.type)).toEqual([
      "item/started",
      "item/backgroundTask/completed",
    ]);
    const taskItemId = harness.itemId("task:a35aa0d9e98a8e8e6", "bb-thread-1");
    expect(backgroundTaskItem(taskEvents[0]!)).toMatchObject({
      id: taskItemId,
      taskType: "local_agent",
      description: "Single subagent reply test",
      status: "pending",
      taskStatus: "running",
      parentToolCallId: harness.itemId(
        "toolu_01W1cLr7AsTRvbya9LM5LSAV",
        "bb-thread-1",
      ),
    });
    expect(backgroundTaskItem(taskEvents[1]!)).toMatchObject({
      id: taskItemId,
      taskType: "local_agent",
      status: "completed",
      taskStatus: "completed",
      summary: "Single subagent reply test",
    });
    expect(
      allEvents.some(
        (event) =>
          event.type === "item/started" && event.item.type === "toolCall",
      ),
    ).toBe(true);
  });

  it("marks a foreground subagent until it moves to the background", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseMessage({
        toolUseId: "toolu_agent_fg",
        toolName: "Agent",
        input: {
          description: "Find the dialog",
          prompt: "Find the dialog",
          subagent_type: "Explore",
          run_in_background: false,
        },
      }),
      context,
    );
    const started = collectTaskEvents(
      harness.translate(
        {
          type: "system",
          subtype: "task_started",
          task_id: "agent-fg",
          tool_use_id: "toolu_agent_fg",
          description: "Find the dialog",
          subagent_type: "Explore",
          is_backgrounded: false,
          task_type: "local_agent",
          uuid: "u-1",
          session_id: "s-1",
        },
        context,
      ),
    );
    expect(started.map((event) => event.type)).toEqual(["item/started"]);
    expect(backgroundTaskItem(started[0]!)).toMatchObject({
      id: harness.itemId("task:agent-fg", "bb-thread-1"),
      taskType: "local_agent",
      status: "pending",
      foreground: true,
    });

    const moved = collectTaskEvents(
      harness.translate(
        {
          type: "system",
          subtype: "task_updated",
          task_id: "agent-fg",
          patch: { is_backgrounded: true },
          uuid: "u-2",
          session_id: "s-1",
        },
        context,
      ),
    );
    expect(moved.map((event) => event.type)).toEqual([
      "item/backgroundTask/progress",
    ]);
    expect(backgroundTaskItem(moved[0]!)).toMatchObject({
      id: harness.itemId("task:agent-fg", "bb-thread-1"),
      status: "pending",
      foreground: false,
    });
  });

  it("ignores progress for unknown task ids (daemon restarted mid-run)", () => {
    const harness = createClaudeDeltaHarness();
    const events = harness.translate(
      loadFixture("task-progress-workflow-batch1.json"),
      { threadId: "bb-thread-1" },
    );
    expect(events).toHaveLength(0);
  });

  it("keeps monitors out of the timeline", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-monitor" };

    const started = harness.translate(
      {
        type: "system",
        subtype: "task_started",
        task_id: "monitor-1",
        description: "Watch the build",
        task_type: "monitor",
        uuid: "u-monitor-1",
        session_id: "s-monitor-1",
      },
      context,
    );

    expect(started).toEqual([]);

    const completed = harness.translate(
      {
        type: "system",
        subtype: "task_notification",
        task_id: "monitor-1",
        status: "completed",
        output_file: "",
        summary: "Build complete",
        uuid: "u-monitor-2",
        session_id: "s-monitor-1",
      },
      context,
    );

    expect(completed).toEqual([]);
  });

  it("preserves skip_transcript on the item", () => {
    const harness = createClaudeDeltaHarness();
    harness.translate(
      spawningToolUseFor(loadFixture("task-started-workflow.json")),
      { threadId: "bb-thread-1" },
    );
    const started = harness.translate(
      {
        ...loadFixture("task-started-workflow.json"),
        skip_transcript: true,
      },
      { threadId: "bb-thread-1" },
    );
    const item = backgroundTaskItem(collectTaskEvents(started)[0]!);
    expect(item.skipTranscript).toBe(true);
  });

  it("settles open tasks as interrupted when the thread resumes", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseFor(loadFixture("task-started-workflow.json")),
      context,
    );
    harness.translate(loadFixture("task-started-workflow.json"), context);
    harness.translate(
      {
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_012BkJCmbBgNqL6SXPKNfPvE",
              content: "Workflow started in the background",
              is_error: false,
            },
          ],
        },
        session_id: "sess-1",
      },
      context,
    );

    const events = harness.settleSession("bb-thread-1");

    const completed = events.filter(
      (event) => event.type === "item/backgroundTask/completed",
    );
    expect(completed).toHaveLength(1);
    const item = backgroundTaskItem(completed[0]!);
    expect(item).toMatchObject({
      id: harness.itemId("task:wu7ol9ras", "bb-thread-1"),
      status: "interrupted",
      taskStatus: "stopped",
    });
    expect(events[0]).toMatchObject({
      type: "turn/completed",
      status: "interrupted",
    });

    const repeat = harness.settleSession("bb-thread-1");
    expect(
      repeat.filter((event) => event.type === "item/backgroundTask/completed"),
    ).toHaveLength(0);
  });

  it("settling preserves an already-completed status reported before the terminal notification", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseFor(loadFixture("task-started-workflow.json")),
      context,
    );
    harness.translate(loadFixture("task-started-workflow.json"), context);
    harness.translate(
      {
        type: "system",
        subtype: "task_updated",
        task_id: "wu7ol9ras",
        patch: { status: "completed" },
        uuid: "u-1",
        session_id: "s-1",
      },
      context,
    );

    const events = harness.settleSession("bb-thread-1");

    const completed = events.filter(
      (event) => event.type === "item/backgroundTask/completed",
    );
    expect(completed).toHaveLength(1);
    expect(backgroundTaskItem(completed[0]!)).toMatchObject({
      id: harness.itemId("task:wu7ol9ras", "bb-thread-1"),
      status: "completed",
      taskStatus: "completed",
    });
  });

  it("preserves the parent link when a settled Claude task restarts", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseFor(loadFixture("task-started-workflow.json")),
      context,
    );
    harness.translate(loadFixture("task-started-workflow.json"), context);
    harness.translate(loadFixture("task-notification-workflow.json"), context);

    advanceClock(PROGRESS_THROTTLE_MS + 1);
    const late = harness.translate(
      loadFixture("task-progress-workflow-batch1.json"),
      context,
    );
    expect(collectTaskEvents(late)).toHaveLength(0);

    const reopened = harness.translate(
      {
        ...loadFixture("task-started-workflow.json"),
        tool_use_id: "toolu_send_message_1",
      },
      context,
    );
    const reopenedStarted = collectTaskEvents(reopened).filter(
      (event) => event.type === "item/started",
    );
    expect(reopenedStarted).toHaveLength(1);
    const secondGenerationId = harness.itemId(
      "task:wu7ol9ras#2",
      "bb-thread-1",
    );
    expect(secondGenerationId).not.toBe("");
    expect(secondGenerationId).not.toBe(
      harness.itemId("task:wu7ol9ras", "bb-thread-1"),
    );
    expect(backgroundTaskItem(reopenedStarted[0]!)).toMatchObject({
      id: secondGenerationId,
      familyId: "wu7ol9ras",
      parentToolCallId: harness.itemId("toolu_send_message_1", "bb-thread-1"),
    });
  });

  it("materializes a backgrounded shell command (task_type local_bash)", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseMessage({
        toolUseId: "toolu_bash_1",
        toolName: "Bash",
        input: {
          command: "for i in 1 2 3 4 5 6; do echo $i; sleep 1; done",
          run_in_background: true,
        },
      }),
      context,
    );
    const started = harness.translate(
      {
        type: "system",
        subtype: "task_started",
        task_id: "bmn5wv33k",
        tool_use_id: "toolu_bash_1",
        description: "Count ticks from 1 to 6 with 1 second delays",
        task_type: "local_bash",
        uuid: "u-1",
        session_id: "s-1",
      },
      context,
    );
    const startedTask = collectTaskEvents(started);
    expect(startedTask).toHaveLength(1);
    expect(startedTask[0]!.type).toBe("item/started");
    const startedItem = backgroundTaskItem(startedTask[0]!);
    expect(startedItem).toMatchObject({
      id: harness.itemId("task:bmn5wv33k", "bb-thread-1"),
      familyId: "bmn5wv33k",
      taskType: "local_bash",
      description: "Count ticks from 1 to 6 with 1 second delays",
      status: "pending",
      taskStatus: "running",
      stoppable: true,
      skipTranscript: false,
      parentToolCallId: harness.itemId("toolu_bash_1", "bb-thread-1"),
    });
    expect(startedItem.workflow).toBeUndefined();
    expect(startedItem.workflowName).toBeUndefined();

    const notified = harness.translate(
      {
        type: "system",
        subtype: "task_notification",
        task_id: "bmn5wv33k",
        tool_use_id: "toolu_bash_1",
        status: "completed",
        output_file: "/tmp/tasks/bmn5wv33k.output",
        summary:
          'Background command "Count ticks from 1 to 6 with 1 second delays" completed (exit code 0)',
        uuid: "u-2",
        session_id: "s-1",
      },
      context,
    );
    const completed = notified.filter(
      (event) => event.type === "item/backgroundTask/completed",
    );
    expect(completed).toHaveLength(1);
    expect(backgroundTaskItem(completed[0]!)).toMatchObject({
      id: harness.itemId("task:bmn5wv33k", "bb-thread-1"),
      taskType: "local_bash",
      status: "completed",
      taskStatus: "completed",
      summary:
        'Background command "Count ticks from 1 to 6 with 1 second delays" completed (exit code 0)',
    });
    expect(backgroundTaskItem(completed[0]!).stoppable).toBeUndefined();
  });

  it("keeps a foreground shell command out of background tasks", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseMessage({
        toolUseId: "toolu_bash_fg",
        toolName: "Bash",
        input: { command: "pnpm test", timeout: 400000 },
      }),
      context,
    );
    const lifecycle = [
      {
        type: "system",
        subtype: "task_started",
        task_id: "bfg1",
        tool_use_id: "toolu_bash_fg",
        description: "Run tests",
        task_type: "local_bash",
        is_backgrounded: false,
        uuid: "u-1",
        session_id: "s-1",
      },
      {
        type: "system",
        subtype: "task_updated",
        task_id: "bfg1",
        patch: { status: "completed" },
        uuid: "u-2",
        session_id: "s-1",
      },
      {
        type: "system",
        subtype: "task_notification",
        task_id: "bfg1",
        tool_use_id: "toolu_bash_fg",
        status: "completed",
        output_file: "",
        summary: "Run tests completed",
        uuid: "u-3",
        session_id: "s-1",
      },
    ];
    const events = lifecycle.flatMap((message) =>
      harness.translate(message, context),
    );

    expect(events).toEqual([]);
    expect(harness.itemId("task:bfg1", "bb-thread-1")).toBe("");
  });

  it("materializes a foreground shell command once it moves to the background", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseMessage({
        toolUseId: "toolu_bash_moved",
        toolName: "Bash",
        input: { command: "pnpm build" },
      }),
      context,
    );
    const started = harness.translate(
      {
        type: "system",
        subtype: "task_started",
        task_id: "bmoved",
        tool_use_id: "toolu_bash_moved",
        description: "Build",
        task_type: "local_bash",
        is_backgrounded: false,
        uuid: "u-1",
        session_id: "s-1",
      },
      context,
    );
    expect(collectTaskEvents(started)).toEqual([]);

    const backgrounded = harness.translate(
      {
        type: "system",
        subtype: "task_updated",
        task_id: "bmoved",
        patch: { is_backgrounded: true },
        uuid: "u-2",
        session_id: "s-1",
      },
      context,
    );
    const backgroundedTask = collectTaskEvents(backgrounded);
    expect(backgroundedTask.map((event) => event.type)).toEqual([
      "item/started",
    ]);
    expect(backgroundTaskItem(backgroundedTask[0]!)).toMatchObject({
      id: harness.itemId("task:bmoved", "bb-thread-1"),
      taskType: "local_bash",
      description: "Build",
      status: "pending",
      taskStatus: "running",
      foreground: false,
      parentToolCallId: harness.itemId("toolu_bash_moved", "bb-thread-1"),
    });

    const notified = collectTaskEvents(
      harness.translate(
        {
          type: "system",
          subtype: "task_notification",
          task_id: "bmoved",
          tool_use_id: "toolu_bash_moved",
          status: "completed",
          output_file: "/tmp/tasks/bmoved.output",
          summary: 'Background command "Build" completed (exit code 0)',
          uuid: "u-3",
          session_id: "s-1",
        },
        context,
      ),
    );
    expect(notified.map((event) => event.type)).toEqual([
      "item/backgroundTask/completed",
    ]);
    expect(backgroundTaskItem(notified[0]!)).toMatchObject({
      id: harness.itemId("task:bmoved", "bb-thread-1"),
      status: "completed",
      outputFile: "/tmp/tasks/bmoved.output",
    });
  });

  it("ignores tasks spawned by an unforwarded child (workflow agent)", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      spawningToolUseFor(loadFixture("task-started-workflow.json")),
      context,
    );
    harness.translate(loadFixture("task-started-workflow.json"), context);
    const settled = harness.translate(
      { type: "result", subtype: "end_turn", session_id: "sess-1" },
      context,
    );
    expect(settled).toContainEqual(
      expect.objectContaining({ type: "turn/completed" }),
    );

    const childCommand = harness.translate(
      {
        type: "system",
        subtype: "task_started",
        task_id: "b0blaygur",
        tool_use_id: "toolu_workflow_child_bash",
        description: "Gate runner progress",
        task_type: "local_bash",
        is_backgrounded: true,
        uuid: "u-child-1",
        session_id: "s-1",
      },
      context,
    );
    expect(childCommand).toEqual([]);
    expect(harness.itemId("toolu_workflow_child_bash", "bb-thread-1")).toBe("");

    const childAgent = harness.translate(
      {
        type: "system",
        subtype: "task_started",
        task_id: "a-child-agent",
        tool_use_id: "toolu_workflow_child_agent",
        description: "Review one file",
        task_type: "local_agent",
        subagent_type: "general-purpose",
        uuid: "u-child-2",
        session_id: "s-1",
      },
      context,
    );
    expect(childAgent).toEqual([]);

    const notified = harness.translate(
      {
        type: "system",
        subtype: "task_notification",
        task_id: "b0blaygur",
        tool_use_id: "toolu_workflow_child_bash",
        status: "completed",
        output_file: "/tmp/tasks/b0blaygur.output",
        summary:
          'Background command "Gate runner progress" completed (exit code 0)',
        uuid: "u-child-3",
        session_id: "s-1",
      },
      context,
    );
    expect(notified).toEqual([]);

    harness.translate(
      spawningToolUseMessage({
        toolUseId: "toolu_parent_bash",
        toolName: "Bash",
        input: { command: "sleep 30", run_in_background: true },
      }),
      context,
    );
    const parentCommand = harness.translate(
      {
        type: "system",
        subtype: "task_started",
        task_id: "parent-bash",
        tool_use_id: "toolu_parent_bash",
        description: "Sleep",
        task_type: "local_bash",
        uuid: "u-parent-1",
        session_id: "s-1",
      },
      context,
    );
    expect(collectTaskEvents(parentCommand)).toHaveLength(1);
    expect(
      backgroundTaskItem(collectTaskEvents(parentCommand)[0]!),
    ).toMatchObject({
      taskType: "local_bash",
      parentToolCallId: harness.itemId("toolu_parent_bash", "bb-thread-1"),
    });
  });

  it("materializes background subagents with legacy task_type local_subagent", () => {
    const harness = createClaudeDeltaHarness();
    harness.translate(
      spawningToolUseMessage({
        toolUseId: "toolu_sub_1",
        toolName: "Agent",
        input: {
          description: "background subagent",
          prompt: "background subagent",
          subagent_type: "Explore",
          run_in_background: true,
        },
      }),
      { threadId: "bb-thread-1" },
    );
    const events = harness.translate(
      {
        type: "system",
        subtype: "task_started",
        task_id: "sub-1",
        tool_use_id: "toolu_sub_1",
        description: "background subagent",
        task_type: "local_subagent",
        subagent_type: "Explore",
        uuid: "u-1",
        session_id: "s-1",
      },
      { threadId: "bb-thread-1" },
    );

    const taskEvents = collectTaskEvents(events);
    expect(taskEvents).toHaveLength(1);
    expect(backgroundTaskItem(taskEvents[0]!)).toMatchObject({
      id: harness.itemId("task:sub-1", "bb-thread-1"),
      taskType: "local_subagent",
      description: "background subagent",
      status: "pending",
      taskStatus: "running",
      parentToolCallId: harness.itemId("toolu_sub_1", "bb-thread-1"),
    });
  });

  it("keeps one logical turn open across Claude background-agent reinvocations", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };

    harness.translate(
      {
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "I will wait for the agent." }],
        },
        session_id: "sess-1",
      },
      context,
    );
    harness.translate(
      spawningToolUseFor(loadFixture("task-started-subagent.json")),
      context,
    );
    harness.translate(loadFixture("task-started-subagent.json"), context);

    const intermediateResult = harness.translate(
      {
        type: "result",
        subtype: "end_turn",
        session_id: "sess-1",
      },
      context,
    );
    expect(intermediateResult).not.toContainEqual(
      expect.objectContaining({ type: "turn/completed" }),
    );
    expect(intermediateResult).toContainEqual(
      expect.objectContaining({
        type: "turn/mainRun/updated",
        scope: turnScope(TURN_1),
        state: "idle",
      }),
    );
    expect(
      harness.translate(
        { type: "result", subtype: "end_turn", session_id: "sess-1" },
        context,
      ),
    ).not.toContainEqual(
      expect.objectContaining({ type: "turn/mainRun/updated" }),
    );

    const notification = harness.translate(
      loadFixture("task-notification-subagent.json"),
      context,
    );
    expect(notification).not.toContainEqual(
      expect.objectContaining({ type: "turn/mainRun/updated" }),
    );
    const resumed = harness.translate(
      {
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "The agent finished." }],
        },
        session_id: "sess-1",
      },
      context,
    );
    expect(resumed).not.toContainEqual(
      expect.objectContaining({ type: "turn/started" }),
    );
    expect(resumed[0]).toMatchObject({
      type: "turn/mainRun/updated",
      scope: turnScope(TURN_1),
      state: "running",
    });
    expect(resumed).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(TURN_1),
        item: expect.objectContaining({
          type: "agentMessage",
          text: "The agent finished.",
        }),
      }),
    );

    const finalResult = harness.translate(
      {
        type: "result",
        subtype: "end_turn",
        session_id: "sess-1",
      },
      context,
    );
    expect(finalResult).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
    expect(finalResult).not.toContainEqual(
      expect.objectContaining({ type: "turn/mainRun/updated" }),
    );
  });

  it("keeps a held turn's main run idle while only a sub-agent streams", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };
    const subagentToolUseId = "toolu_01W1cLr7AsTRvbya9LM5LSAV";
    const sdkMessage = (message: Record<string, unknown>) => ({
      jsonrpc: "2.0",
      method: "sdk/message",
      params: { threadId: "bb-thread-1", message },
    });

    harness.translate(
      {
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "I will wait for the agent." }],
        },
        session_id: "sess-1",
      },
      context,
    );
    harness.translate(
      spawningToolUseFor(loadFixture("task-started-subagent.json")),
      context,
    );
    harness.translate(loadFixture("task-started-subagent.json"), context);
    expect(
      harness.translate(
        { type: "result", subtype: "end_turn", session_id: "sess-1" },
        context,
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/mainRun/updated",
        state: "idle",
      }),
    );

    const subagentAssistant = harness.translate(
      sdkMessage({
        type: "assistant",
        parent_tool_use_id: subagentToolUseId,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "beta" }],
        },
        session_id: "sess-1",
      }),
      context,
    );
    const subagentStream = harness.translate(
      sdkMessage({
        type: "stream_event",
        parent_tool_use_id: subagentToolUseId,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "beta" },
        },
        session_id: "sess-1",
      }),
      context,
    );
    const contextScopedStream = harness.translate(
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "beta" },
        },
        session_id: "sess-1",
      },
      { ...context, parentToolCallId: subagentToolUseId },
    );
    for (const events of [
      subagentAssistant,
      subagentStream,
      contextScopedStream,
    ]) {
      expect(events).not.toContainEqual(
        expect.objectContaining({ type: "turn/mainRun/updated" }),
      );
    }

    const resumed = harness.translate(
      sdkMessage({
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "The agent finished." }],
        },
        session_id: "sess-1",
      }),
      context,
    );
    expect(resumed[0]).toMatchObject({
      type: "turn/mainRun/updated",
      scope: turnScope(TURN_1),
      state: "running",
    });
  });

  it("treats legacy subagents as completion-blocking", () => {
    const blockingTasks = [
      {
        type: "system",
        subtype: "task_started",
        task_id: "subagent-1",
        tool_use_id: "tool-subagent-1",
        description: "Legacy subagent",
        task_type: "local_subagent",
        subagent_type: "Explore",
        uuid: "uuid-subagent-1",
        session_id: "sess-1",
      },
    ];

    for (const [index, task] of blockingTasks.entries()) {
      const harness = createClaudeDeltaHarness();
      const context = { threadId: `bb-thread-${index}` };
      harness.translate(
        {
          type: "assistant",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "waiting" }],
          },
          session_id: "sess-1",
        },
        context,
      );
      harness.translate(spawningToolUseFor(task), context);
      harness.translate(task, context);

      const events = harness.translate(
        {
          type: "result",
          subtype: "end_turn",
          session_id: "sess-1",
        },
        context,
      );
      expect(events).not.toContainEqual(
        expect.objectContaining({ type: "turn/completed" }),
      );
    }
  });

  it("does not let detached or ambient tasks block turn completion", () => {
    for (const task of [
      {
        task_id: "bash-1",
        task_type: "local_bash",
        description: "Run a detached server",
      },
      {
        task_id: "ambient-agent-1",
        task_type: "local_agent",
        description: "Ambient agent",
        skip_transcript: true,
      },
    ]) {
      const harness = createClaudeDeltaHarness();
      const context = { threadId: `bb-thread-${task.task_id}` };
      harness.translate(
        {
          type: "assistant",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "done" }],
          },
          session_id: "sess-1",
        },
        context,
      );
      harness.translate(
        spawningToolUseFor({ tool_use_id: `tool-${task.task_id}`, ...task }),
        context,
      );
      harness.translate(
        {
          type: "system",
          subtype: "task_started",
          tool_use_id: `tool-${task.task_id}`,
          uuid: `uuid-${task.task_id}`,
          session_id: "sess-1",
          ...task,
        },
        context,
      );

      const events = harness.translate(
        {
          type: "result",
          subtype: "end_turn",
          session_id: "sess-1",
        },
        context,
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "turn/completed",
          scope: turnScope(TURN_1),
          status: "completed",
        }),
      );
    }
  });

  it("opens a fresh turn when a settled workflow reinvokes the model", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-workflow-settle" };
    harness.translate(
      {
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "started the workflow" }],
        },
        session_id: "sess-1",
      },
      context,
    );
    harness.translate(
      spawningToolUseFor(loadFixture("task-started-workflow.json")),
      context,
    );
    harness.translate(loadFixture("task-started-workflow.json"), context);
    harness.translate(
      { type: "result", subtype: "end_turn", session_id: "sess-1" },
      context,
    );

    harness.translate(loadFixture("task-notification-workflow.json"), context);
    const reinvoked = harness.translate(
      {
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "The workflow finished." }],
        },
        session_id: "sess-1",
      },
      context,
    );

    expect(reinvoked).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(TURN_2),
      }),
    );
    expect(
      harness.translate(
        { type: "result", subtype: "end_turn", session_id: "sess-1" },
        context,
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_2),
        status: "completed",
      }),
    );
  });

  it("closes a failed result even while a background agent is open", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-1" };
    harness.translate(
      {
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text: "x" }] },
        session_id: "sess-1",
      },
      context,
    );
    harness.translate(
      spawningToolUseFor(loadFixture("task-started-subagent.json")),
      context,
    );
    harness.translate(loadFixture("task-started-subagent.json"), context);

    const events = harness.translate(
      {
        type: "result",
        subtype: "error",
        session_id: "sess-1",
      },
      context,
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "failed",
      }),
    );
  });

  it("propagates the child assistant model onto the matching background task and preserves it across progress and completion", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-model-1" };

    harness.translate(
      {
        type: "assistant",
        message: {
          role: "assistant",
          model: "claude-fable-5-1",
          content: [
            {
              type: "tool_use",
              id: "toolu_agent_1",
              name: "Agent",
              input: {
                description: "Inspect part 1",
                prompt: "Inspect part 1",
                run_in_background: true,
              },
            },
            {
              type: "tool_use",
              id: "toolu_agent_2",
              name: "Agent",
              input: {
                description: "Inspect part 2",
                prompt: "Inspect part 2",
                run_in_background: true,
              },
            },
          ],
        },
        session_id: "sess-1",
      },
      context,
    );

    harness.translate(
      {
        type: "system",
        subtype: "task_started",
        task_id: "task_1",
        tool_use_id: "toolu_agent_1",
        description: "Inspect part 1",
        subagent_type: "Explore",
        is_backgrounded: true,
        task_type: "local_agent",
        uuid: "u-start-1",
        session_id: "sess-1",
      },
      context,
    );
    harness.translate(
      {
        type: "system",
        subtype: "task_started",
        task_id: "task_2",
        tool_use_id: "toolu_agent_2",
        description: "Inspect part 2",
        subagent_type: "Explore",
        is_backgrounded: true,
        task_type: "local_agent",
        uuid: "u-start-2",
        session_id: "sess-1",
      },
      context,
    );

    const child1Events = collectTaskEvents(
      harness.translate(
        {
          type: "assistant",
          message: {
            role: "assistant",
            model: "claude-opus-5",
            content: [{ type: "text", text: "Reading files" }],
          },
          session_id: "sess-1",
        },
        { ...context, parentToolCallId: "toolu_agent_1" },
      ),
    );
    expect(child1Events.map((event) => event.type)).toEqual([
      "item/backgroundTask/progress",
    ]);
    expect(backgroundTaskItem(child1Events[0]!)).toMatchObject({
      familyId: "task_1",
      model: "claude-opus-5",
    });

    const child2SyntheticEvents = collectTaskEvents(
      harness.translate(
        {
          type: "assistant",
          message: {
            role: "assistant",
            model: "<synthetic>",
            content: [{ type: "text", text: "Synthetic" }],
          },
          session_id: "sess-1",
        },
        { ...context, parentToolCallId: "toolu_agent_2" },
      ),
    );
    expect(child2SyntheticEvents).toEqual([]);

    vi.advanceTimersByTime(1000);
    const child2ProgressEvents = collectTaskEvents(
      harness.translate(
        {
          type: "system",
          subtype: "task_progress",
          task_id: "task_2",
          tool_use_id: "toolu_agent_2",
          description: "Still running",
          usage: { total_tokens: 100, tool_uses: 1, duration_ms: 50 },
          uuid: "u-prog-2",
          session_id: "sess-1",
        },
        context,
      ),
    );
    expect(child2ProgressEvents).toHaveLength(1);
    expect(
      (backgroundTaskItem(child2ProgressEvents[0]!) as { model?: string })
        .model,
    ).toBeUndefined();

    vi.advanceTimersByTime(1000);
    const child1ProgressEvents = collectTaskEvents(
      harness.translate(
        {
          type: "system",
          subtype: "task_progress",
          task_id: "task_1",
          tool_use_id: "toolu_agent_1",
          description: "Still inspecting",
          usage: { total_tokens: 200, tool_uses: 2, duration_ms: 100 },
          uuid: "u-prog-1",
          session_id: "sess-1",
        },
        context,
      ),
    );
    expect(backgroundTaskItem(child1ProgressEvents[0]!)).toMatchObject({
      familyId: "task_1",
      model: "claude-opus-5",
    });

    const child1CompletedEvents = collectTaskEvents(
      harness.translate(
        {
          type: "system",
          subtype: "task_notification",
          task_id: "task_1",
          tool_use_id: "toolu_agent_1",
          status: "completed",
          output_file: "",
          summary: "Done",
          uuid: "u-done-1",
          session_id: "sess-1",
        },
        context,
      ),
    );
    expect(child1CompletedEvents.map((event) => event.type)).toEqual([
      "item/backgroundTask/completed",
    ]);
    expect(backgroundTaskItem(child1CompletedEvents[0]!)).toMatchObject({
      familyId: "task_1",
      model: "claude-opus-5",
    });

    const postCompletionEvents = collectTaskEvents(
      harness.translate(
        {
          type: "assistant",
          message: {
            role: "assistant",
            model: "claude-sonnet-5-5",
            content: [{ type: "text", text: "Late message" }],
          },
          session_id: "sess-1",
        },
        { ...context, parentToolCallId: "toolu_agent_1" },
      ),
    );
    expect(postCompletionEvents).toEqual([]);
  });

  it("applies a child assistant model observed before task_started", () => {
    const harness = createClaudeDeltaHarness();
    const context = { threadId: "bb-thread-model-early" };

    harness.translate(
      {
        type: "assistant",
        message: {
          role: "assistant",
          model: "claude-fable-5-1",
          content: [
            {
              type: "tool_use",
              id: "toolu_agent_early",
              name: "Agent",
              input: {
                description: "Early child",
                prompt: "Early child",
                run_in_background: true,
              },
            },
          ],
        },
        session_id: "sess-1",
      },
      context,
    );

    harness.translate(
      {
        type: "assistant",
        message: {
          role: "assistant",
          model: "claude-sonnet-5-5",
          content: [{ type: "text", text: "Early child output" }],
        },
        session_id: "sess-1",
      },
      { ...context, parentToolCallId: "toolu_agent_early" },
    );

    const started = collectTaskEvents(
      harness.translate(
        {
          type: "system",
          subtype: "task_started",
          task_id: "task_early",
          tool_use_id: "toolu_agent_early",
          description: "Early child",
          subagent_type: "Explore",
          is_backgrounded: true,
          task_type: "local_agent",
          uuid: "u-start-early",
          session_id: "sess-1",
        },
        context,
      ),
    );
    expect(started.map((event) => event.type)).toEqual(["item/started"]);
    expect(backgroundTaskItem(started[0]!)).toMatchObject({
      familyId: "task_early",
      model: "claude-sonnet-5-5",
    });
  });
});
