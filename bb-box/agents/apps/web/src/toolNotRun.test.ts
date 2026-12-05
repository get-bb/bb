// agents: a tool call that did nothing (`ToolPart.notRun`: refused, no computer, no such tool)
// shows as not run, not failed, and is not counted among the commands that ran.
import {
  aliasOf,
  createIdAliases,
  threadRunsOfAliases,
} from "@bb-box/agents-client/page/aliases";
import type {
  ChatMessage,
  MessagePart,
  ThreadState,
} from "@bb-box/agents-protocol";
import type { OrchestrationV2ProjectedTurnItem } from "@bb-box/agents-shared/types";
import { describe, expect, it } from "vite-plus/test";

import { liveWorkEntryLabel } from "./components/chat/MessagesTimeline.logic";
import { describeWork } from "./components/chat/workHeadline";
import {
  summarizeToolGroup,
  workEntryDisplayIndicatesToolFailure,
} from "./model/work-log/presentation";
import {
  deriveTimelineEntriesFromVisibleTurnItems,
  type WorkLogEntry,
} from "./session-logic";
import { createMessageItems } from "./threadTimeline";

const T0 = Date.UTC(2026, 11, 4);
const bash = (
  id: string,
  command: string,
  extra: Record<string, unknown> = {},
): MessagePart =>
  ({
    type: "tool",
    toolCallId: id,
    name: "bash",
    args: { command },
    status: "done",
    output: "ok",
    startedAt: T0 + 2_000,
    endedAt: T0 + 3_000,
    ...extra,
  }) as MessagePart;
const notRun = {
  status: "error",
  output: "Commands are switched off here.",
  notRun: true,
};

/** The work entries the timeline draws for one reply's calls, as the page makes them. */
function workOf(parts: MessagePart[]): WorkLogEntry[] {
  const messages: ChatMessage[] = [
    {
      id: "entry_u1",
      clientId: "u1",
      role: "user",
      parts: [{ type: "text", text: "go" }],
      status: "done",
      createdAt: T0,
    },
    {
      id: "a1",
      role: "assistant",
      parts,
      status: "done",
      createdAt: T0 + 1_000,
      endedAt: T0 + 4_000,
    },
  ];
  const state = {
    messages,
    busy: false,
    queued: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {},
    status: "idle",
    resources: [],
    requests: [],
    plans: [],
    panels: [],
  } as unknown as ThreadState;
  const summary = {
    id: "thr_1",
    createdAt: T0,
    updatedAt: T0,
    title: "t",
    parentId: null,
  } as never;
  const aliases = createIdAliases();
  const own = createMessageItems()({
    threadId: "thr_1",
    createdAt: T0,
    state,
    runs: threadRunsOfAliases(state, summary, aliases),
    idOf: (id) => aliasOf(aliases, id),
    answered: new Map(),
  });
  const rows: OrchestrationV2ProjectedTurnItem[] = parts.map((_, index) => ({
    position: index,
    visibility: "local",
    sourceThreadId: "thr_1" as never,
    sourceItemId: `a1:${index}` as never,
    item: own.get(`a1:${index}`)!,
  }));
  return deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: rows,
    optimisticMessages: [],
  }).flatMap((entry) => (entry.kind === "work" ? [entry.entry] : []));
}

describe("a tool call that did not run", () => {
  it("shows as not run, not failed", () => {
    const [entry] = workOf([bash("c1", "git push", notRun)]);
    expect(entry?.toolLifecycleStatus).toBe("notRun");
    expect(workEntryDisplayIndicatesToolFailure(entry!)).toBe(false);
    expect(liveWorkEntryLabel(entry!, undefined, false)).toBe(
      "Did not run git",
    );
    // One that ran and failed still fails.
    const [failed] = workOf([
      bash("c2", "git push", { status: "error", output: "rejected" }),
    ]);
    expect(failed?.toolLifecycleStatus).toBe("failed");
    expect(workEntryDisplayIndicatesToolFailure(failed!)).toBe(true);
    expect(liveWorkEntryLabel(failed!, undefined, false)).toBe("Failed git");
  });

  it("is not counted in Ran N commands", () => {
    const work = workOf([
      bash("c1", "ls"),
      bash("c2", "git push", notRun),
      bash("c3", "pwd"),
    ]);
    expect(describeWork(work)?.text).toBe("Ran 2 commands");
    expect(summarizeToolGroup(work)).toEqual({
      summary: "Ran 2 commands",
      hasFailure: false,
    });
    const none = workOf([bash("c1", "git push", notRun)]);
    expect(describeWork(none)?.text).toBe("Did not run 1 command");
    expect(summarizeToolGroup(none)).toEqual({
      summary: "Did not run 1 command",
      hasFailure: false,
    });
  });
});
