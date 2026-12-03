import {
  MessageId,
  RunId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
} from "@do-code/shared/types";
import * as DateTime from "effect/DateTime";

import type { ChatMessage, Thread } from "./types";
import { draftThreadShellOf } from "./threadShell";

const DEFAULT_TIMESTAMP = "2026-01-01T00:00:00.000Z";

export type ThreadFixtureOverrides = Partial<Thread> & {
  readonly messages?: ReadonlyArray<ChatMessage>;
  readonly proposedPlans?: ReadonlyArray<unknown>;
};

export function makeThreadProjectionFixture(): OrchestrationV2ThreadProjection {
  const now = DateTime.makeUnsafe(DEFAULT_TIMESTAMP);
  const id = ThreadId.make("thread-test");
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    thread: {
      id,
      title: "Thread",
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: now,
  };
}

export function makeThreadFixture(overrides: ThreadFixtureOverrides = {}): Thread {
  const id = overrides.id ?? ThreadId.make("thread-test");
  const model = overrides.model ?? { model: "gpt-5.4" };
  const draft = draftThreadShellOf({
    id,
    model,
    interactionMode: overrides.interactionMode ?? "default",
    branch: overrides.branch ?? null,
    worktreePath: overrides.worktreePath ?? null,
    createdAt: DEFAULT_TIMESTAMP,
  });
  // A thread that has run has a runtime: idle unless it says.
  const hasRuntime = overrides.latestRun != null;
  const shell: Thread = {
    ...draft,
    title: overrides.title ?? "Thread",
    lineage: overrides.lineage ?? draft.lineage,
    runtime: hasRuntime
      ? {
          status: overrides.runtime?.status ?? "idle",
          activeRunId: overrides.runtime?.activeRunId ?? null,
          lastError: null,
          lastErrorClass: null,
          usageLimitResetAt: null,
          updatedAt: DEFAULT_TIMESTAMP,
        }
      : null,
    latestUserMessageAt: overrides.latestUserMessageAt ?? null,
    hasActionableProposedPlan: overrides.hasActionableProposedPlan ?? false,
    itemCount: overrides.itemCount ?? 0,
    visibleItemCount: overrides.visibleItemCount ?? 0,
    archivedAt: overrides.archivedAt ?? null,
    settledOverride: overrides.settledOverride ?? null,
    settledAt: overrides.settledAt ?? null,
  };

  return { ...shell, ...overrides };
}

export function makeStreamingTimelineFixture(text = "") {
  const threadId = ThreadId.make("streaming-thread");
  const runId = RunId.make("live-run");
  const historyRunId = RunId.make("history-run");
  const time = (second: number) => new Date(Date.UTC(2026, 8, 4, 0, 0, second)).toISOString();
  const base = (id: string, run: typeof runId, second: number) => ({
    id: TurnItemId.make(id),
    threadId,
    runId: run,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: second,
    status: "completed" as const,
    title: null,
    startedAt: DateTime.makeUnsafe(time(second)),
    completedAt: DateTime.makeUnsafe(time(second)),
    updatedAt: DateTime.makeUnsafe(time(second)),
  });
  const items: OrchestrationV2TurnItem[] = [
    {
      ...base("history-user-item", historyRunId, 0),
      type: "user_message",
      messageId: MessageId.make("history-user"),
      text: "Inspect",
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
    },
    {
      ...base("history-work", historyRunId, 1),
      type: "command_execution",
      status: "failed",
      input: "vp test",
      output: "Test failed",
      exitCode: 1,
    },
    {
      ...base("history-assistant-item", historyRunId, 3),
      type: "assistant_message",
      messageId: MessageId.make("history-assistant"),
      text: "Done",
      streaming: false,
      updatedAt: DateTime.makeUnsafe(time(4)),
    },
    {
      ...base("live-user-item", runId, 5),
      type: "user_message",
      messageId: MessageId.make("live-user"),
      text: "Continue",
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
    },
    {
      ...base("live-work", runId, 6),
      type: "dynamic_tool",
      toolName: "read_file",
      input: { path: "/repo/src/index.ts" },
      output: "Contents",
    },
    {
      ...base("live-assistant-item", runId, 7),
      type: "assistant_message",
      messageId: MessageId.make("live-assistant"),
      text,
      streaming: true,
      status: "running",
      completedAt: null,
    },
  ];
  const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = items.map((item, position) => ({
    position,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  }));
  return { threadId, runId, historyRunId, visibleTurnItems, time };
}
