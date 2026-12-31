import type { ThreadEventBackgroundTaskItem, ThreadEventRow } from "@bb/domain";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
} from "@bb/domain";
import { describe, expect, it } from "vitest";
import {
  ThreadTimelineProjector,
  type ThreadEventWithMeta,
} from "../src/index.js";
import {
  expectProjectorMatchesFullBuild,
  fullBuild,
  projectorOptions,
} from "./projector-equivalence.js";
import {
  createTimelineEventFactory,
  fromRows,
  type TimelineEventFactory,
} from "./timeline-test-harness.js";

function commandTurn(commands: number) {
  const event = createTimelineEventFactory({ threadId: "thread-1" });
  const rows: ThreadEventRow[] = [event.turnStarted()];
  for (let index = 0; index < commands; index += 1) {
    const command = { command: `step ${index}`, itemId: `command-${index}` };
    rows.push(event.commandStarted(command));
    rows.push(event.commandCompleted({ ...command, exitCode: 0 }));
  }
  return { event, events: fromRows(rows) };
}

const requestId = (value: number) => encodeClientTurnRequestIdNumber({ value });
const childTurn = { parentToolCallId: "call-1", turnId: "child-1" };
const secondChildTurn = { parentToolCallId: "call-1", turnId: "child-2" };
const agent = (itemId: string) => ({ childRef: itemId, itemId, label: itemId });

const scenarios: Record<
  string,
  (event: TimelineEventFactory) => ThreadEventRow[]
> = {
  "a command finishes behind a later command": (event) => [
    event.turnStarted(),
    event.commandStarted({ itemId: "first", command: "pwd" }),
    event.commandCompleted({ itemId: "second", command: "ls" }),
    event.commandCompleted({ itemId: "first", command: "pwd" }),
  ],
  "an interruption accompanies an error": (event) => [
    event.turnStarted(),
    event.providerError({ message: "Stopped", createdAt: 500 }),
    event.systemThreadInterrupted({ createdAt: 500 }),
  ],
  "a subagent's subagent keeps working": (event) => [
    event.turnStarted(),
    event.delegationStarted(agent("call-1")),
    event.turnStarted(childTurn),
    event.delegationStarted({ ...agent("call-2"), turnId: "child-1" }),
    event.turnStarted({ parentToolCallId: "call-2", turnId: "grandchild" }),
    event.commandCompleted({
      command: "ls",
      exitCode: 0,
      turnId: "grandchild",
    }),
  ],
  "two turns of one subagent use the same item id": (event) => [
    event.turnStarted(),
    event.delegationStarted(agent("call-1")),
    event.turnStarted(childTurn),
    event.turnStarted(secondChildTurn),
    ...["child-2", "child-1"].flatMap((turnId) => [
      event.commandStarted({ command: turnId, itemId: "same", turnId }),
      event.commandCompleted({ command: turnId, itemId: "same", turnId }),
    ]),
  ],
  "a subagent repeats an item of the thread": (event) => [
    event.turnStarted(),
    event.commandStarted({ command: "ls", itemId: "same" }),
    event.commandCompleted({ command: "ls", itemId: "same" }),
    event.delegationStarted(agent("call-1")),
    event.turnStarted(childTurn),
    event.commandStarted({
      command: "ls",
      itemId: "same",
      turnId: "child-1",
    }),
  ],
  "the call of a subagent that repeats an item arrives last": (event) => [
    event.turnStarted(),
    event.commandStarted({ command: "ls", itemId: "same" }),
    event.commandCompleted({ command: "ls", itemId: "same" }),
    event.turnStarted(childTurn),
    event.commandStarted({
      command: "ls",
      itemId: "same",
      turnId: "child-1",
    }),
    event.delegationStarted(agent("call-1")),
  ],
  "a prompt arrives while only a subagent's turn runs": (event) => [
    event.turnStarted(),
    event.delegationStarted(agent("call-1")),
    event.turnStarted(childTurn),
    event.commandCompleted({ command: "ls", turnId: "child-1" }),
    event.assistantCompleted({ text: "Started it" }),
    event.turnCompleted(),
    { ...event.providerWarning({ summary: "Slow" }), scope: threadScope() },
  ],
  "an item id is used again before its first use settled": (event) => [
    event.turnStarted(),
    event.commandCompleted({
      command: "ls",
      itemId: "same",
      status: "pending",
    }),
    event.turnCompleted(),
    event.turnStarted({ turnId: "turn-2" }),
    event.commandStarted({
      command: "ls",
      itemId: "same",
      turnId: "turn-2",
    }),
    event.commandOutputDelta({
      delta: "newer output",
      itemId: "same",
      turnId: "turn-2",
    }),
  ],
  "a message without content is taken in by a turn that has ended": (event) => [
    event.turnStarted(),
    event.commandCompleted({ command: "ls", exitCode: 0 }),
    event.assistantCompleted({ text: "Done" }),
    event.turnCompleted(),
    event.clientTurnRequested({
      requestId: requestId(1),
      target: { kind: "steer", expectedTurnId: "turn-1" },
      input: [],
      text: "",
    }),
    event.inputAccepted({ clientRequestId: requestId(1) }),
  ],
  "a refused message is taken in after all": (event) => [
    event.turnStarted(),
    event.clientTurnRequested({ requestId: requestId(1), text: "Next" }),
    event.clientTurnRejected({ requestId: requestId(1) }),
    event.inputAccepted({ clientRequestId: requestId(1) }),
  ],
  "a command fails well after another message was refused": (event) => [
    event.turnStarted(),
    ...[1, 2].map((value) =>
      event.clientTurnRequested({
        requestId: requestId(value),
        target: { kind: "steer", expectedTurnId: "turn-1" },
        text: `Steer ${value}`,
      }),
    ),
    event.clientTurnRejected({ requestId: requestId(2) }),
    event.assistantDelta({ delta: "Working", itemId: "reply" }),
    event.systemError({ code: "thread_command_failed", message: "Failed" }),
  ],
};

function backgroundTask(
  seq: number,
  type: "item/started" | "item/backgroundTask/completed",
  overrides: Partial<ThreadEventBackgroundTaskItem> = {},
): ThreadEventWithMeta {
  const isDone = type === "item/backgroundTask/completed";
  return {
    event: {
      type,
      threadId: "thread-1",
      providerThreadId: "provider-thread-1",
      scope: turnScope("turn-1"),
      item: {
        type: "backgroundTask",
        id: "task-1",
        taskType: "local_bash",
        description: "Watch the build",
        status: isDone ? "completed" : "pending",
        taskStatus: isDone ? "completed" : "running",
        skipTranscript: false,
        foreground: false,
        parentToolCallId: "call-1",
        ...overrides,
      },
    },
    meta: { id: `task-${seq}`, seq, createdAt: seq },
  };
}

describe("ThreadTimelineProjector", () => {
  describe.each(Object.entries(scenarios))("when %s", (_name, build) => {
    it.each([
      projectorOptions,
      { ...projectorOptions, threadStatus: "idle" },
      { ...projectorOptions, completedTurnDisplay: "flat" },
    ] as const)(
      "matches a full build ($threadStatus, $completedTurnDisplay)",
      (options) => {
        const event = createTimelineEventFactory({ threadId: "thread-1" });
        expectProjectorMatchesFullBuild(fromRows(build(event)), options);
      },
    );
  });

  it("settles an interrupted call once its background task ends", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const events = [
      ...fromRows([
        event.turnStarted(),
        event.toolCallStarted({ itemId: "call-1", tool: "Bash" }),
      ]),
      backgroundTask(3, "item/started"),
      ...fromRows([event.turnCompleted({ seq: 4, status: "interrupted" })]),
      backgroundTask(5, "item/backgroundTask/completed"),
    ];

    expectProjectorMatchesFullBuild(events, projectorOptions);
  });

  it("lists workflows, commands and thinking while they run", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const events = [
      ...fromRows([
        event.turnStarted(),
        event.toolCallStarted({ itemId: "call-1", tool: "Bash" }),
      ]),
      backgroundTask(3, "item/started"),
      backgroundTask(4, "item/started", {
        id: "workflow-1",
        parentToolCallId: undefined,
        taskType: "local_workflow",
      }),
      ...fromRows([
        event.reasoningDelta({ seq: 5, delta: "First", itemId: "thought" }),
        event.reasoningDelta({ seq: 6, delta: " then", itemId: "thought" }),
      ]),
    ];
    const projector = new ThreadTimelineProjector(projectorOptions);
    projector.append(events);

    expect(projector.liveStatus()).toMatchObject({
      activeThinking: { text: "First then" },
      activeWorkflows: [{ itemId: "workflow-1" }],
      activeBackgroundCommands: [{ itemId: "task-1" }],
    });
    projector.setThreadStatus("idle");
    expect(projector.liveStatus().activeThinking).toBeNull();
    expectProjectorMatchesFullBuild(
      [
        ...events,
        backgroundTask(7, "item/backgroundTask/completed"),
        backgroundTask(8, "item/backgroundTask/completed", {
          id: "workflow-1",
          parentToolCallId: undefined,
          taskType: "local_workflow",
        }),
      ],
      projectorOptions,
    );
  });

  it("shows a command of a subagent only while no agent above it runs", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const agentTask = { id: "agent-task", taskType: "local_agent" };
    const nestedCommand = { id: "nested", parentToolCallId: "call-2" };
    expectProjectorMatchesFullBuild(
      [
        ...fromRows([
          event.turnStarted(),
          event.delegationStarted(agent("call-1")),
          event.turnStarted(childTurn),
          event.toolCallStarted({
            itemId: "call-2",
            tool: "Bash",
            turnId: "child-1",
          }),
        ]),
        backgroundTask(5, "item/started", nestedCommand),
        backgroundTask(6, "item/started", agentTask),
        backgroundTask(7, "item/backgroundTask/completed", agentTask),
      ],
      projectorOptions,
    );
  });

  it("keeps a sent message pending until a turn takes it in", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const events = fromRows([
      event.turnStarted(),
      event.clientTurnRequested({
        requestId: requestId(1),
        target: { kind: "steer", expectedTurnId: "turn-1" },
        text: "Also this",
      }),
    ]);
    const projector = new ThreadTimelineProjector(projectorOptions);
    projector.append(events);
    expect(projector.liveStatus().pendingSteers).toHaveLength(1);

    projector.append(
      fromRows([event.inputAccepted({ clientRequestId: requestId(1) })]),
    );
    expect(projector.liveStatus().pendingSteers).toHaveLength(0);
  });

  it.each([50, 2_000])(
    "rebuilds one row for a finished command in a turn of %i commands",
    (commands) => {
      const { event, events } = commandTurn(commands);
      const projector = new ThreadTimelineProjector(projectorOptions);
      projector.append(events);
      projector.append(
        fromRows([event.commandStarted({ command: "last", itemId: "last" })]),
      );
      const before = new Set(projector.rows());

      const completed = event.commandCompleted({
        command: "last",
        exitCode: 0,
        itemId: "last",
      });
      expect(projector.append(fromRows([completed]))).toBe(true);
      const after = projector.rows();

      expect(after).toHaveLength(commands + 1);
      expect(after.filter((row) => !before.has(row))).toEqual([
        expect.objectContaining({ callId: "last", status: "completed" }),
      ]);
    },
  );

  it("keeps the snapshot when a reader repeats the current status", () => {
    const projector = new ThreadTimelineProjector(projectorOptions);
    projector.append(commandTurn(3).events);
    const before = projector.rows();
    projector.setThreadStatus(projectorOptions.threadStatus);
    expect(projector.rows()).toBe(before);
  });

  it.each(["collapse", "flat"] as const)(
    "does not reorder earlier rows on live tail changes (%s)",
    (completedTurnDisplay) => {
      const options = { ...projectorOptions, completedTurnDisplay };
      const { events } = commandTurn(48);
      const projector = new ThreadTimelineProjector(options);
      const history = events.slice(0, -32);
      const updates = events.slice(history.length);
      projector.append(history);
      const before = projector.rows();
      let reads = 0;
      for (const row of before) {
        const value = row.sourceSeqStart;
        Object.defineProperty(row, "sourceSeqStart", {
          get() {
            reads++;
            return value;
          },
        });
      }

      for (const event of updates) {
        projector.append([event]);
        projector.rows();
      }

      expect(reads).toBeLessThan(updates.length * 2);
      expect(before).toEqual(fullBuild(history, options).rows);
      expect(projector.rows()).toEqual(fullBuild(events, options).rows);
    },
  );

  it("coalesces a new reconnect without replacing the previous snapshot's tail", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const reconnect = (n: number) =>
      event.providerError({
        message: `Reconnecting... ${n}/5`,
        willRetry: true,
      });
    const events = fromRows([event.turnStarted(), reconnect(1), reconnect(2)]);
    const projector = new ThreadTimelineProjector(projectorOptions);
    projector.append(events.slice(0, 2));
    const before = projector.rows();
    projector.append(events.slice(2));
    expect(projector.rows()).toHaveLength(1);
    expect(projector.rows()).toEqual(fullBuild(events, projectorOptions).rows);
    expect(before).toEqual(
      fullBuild(events.slice(0, 2), projectorOptions).rows,
    );
  });

  it("hands out the same rows until something changes", () => {
    const { events } = commandTurn(3);
    const projector = new ThreadTimelineProjector(projectorOptions);
    projector.append(events);

    expect(projector.rows()).toBe(projector.rows());
  });

  it("refuses events it has or that come before the ones it has", () => {
    const { events } = commandTurn(2);
    const projector = new ThreadTimelineProjector(projectorOptions);

    expect(projector.append(events)).toBe(true);
    expect(projector.append(events.slice(-1))).toBe(false);
  });

  it("follows the thread's status in both directions", () => {
    const { event, events } = commandTurn(1);
    events.push(
      ...fromRows([
        event.commandStarted({ command: "sleep 9", itemId: "running" }),
        event.commandOutputDelta({ delta: "tick", itemId: "running" }),
        event.assistantDelta({ delta: "Half a", itemId: "reply" }),
      ]),
    );
    const projector = new ThreadTimelineProjector(projectorOptions);
    projector.append(events);
    const running = projector.rows();

    projector.setThreadStatus("idle");
    const stopped = projector.rows();
    expect(stopped).toEqual(
      fullBuild(events, { ...projectorOptions, threadStatus: "idle" }).rows,
    );
    expect(stopped).not.toEqual(running);

    projector.setThreadStatus("active");
    expect(projector.rows()).toEqual(running);
  });

  it("asks for a restart when a subagent's turn turns out to be the thread's own", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const events = fromRows([
      event.clientTurnRequested({ requestId: requestId(1), text: "Start" }),
      event.turnStarted({ parentToolCallId: "call-1" }),
      event.commandCompleted({ command: "ls", exitCode: 0 }),
      event.inputAccepted({ clientRequestId: requestId(1) }),
      event.assistantCompleted({ text: "Done" }),
    ]);

    expect(expectProjectorMatchesFullBuild(events, projectorOptions)).toBe(1);
  });

  it("moves a turn's messages when a second start gives it a parent", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const child = { turnId: "turn-2" };
    const events = fromRows([
      event.turnStarted(),
      event.delegationStarted({
        childRef: "child",
        itemId: "call-1",
        label: "Agent",
      }),
      event.turnStarted(child),
      event.commandCompleted({ ...child, command: "ls", exitCode: 0 }),
      event.turnStarted({ ...child, parentToolCallId: "call-1" }),
    ]);

    expect(expectProjectorMatchesFullBuild(events, projectorOptions)).toBe(0);
  });

  it("splits a finished turn again when a message inside it changes turns", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const events = fromRows([
      event.turnStarted(),
      event.commandCompleted({ command: "one", exitCode: 0 }),
      event.clientTurnRequested({
        requestId: requestId(1),
        target: { kind: "steer", expectedTurnId: "turn-1" },
        text: "Also this",
      }),
      event.commandCompleted({ command: "two", exitCode: 0 }),
      event.assistantCompleted({ text: "Done" }),
      event.turnCompleted(),
      event.turnStarted({ turnId: "turn-2" }),
      event.inputAccepted({ clientRequestId: requestId(1), turnId: "turn-2" }),
    ]);

    expect(expectProjectorMatchesFullBuild(events, projectorOptions)).toBe(0);
  });
});
