// agents: a thread's queue, read from its own runs (threadQueue.ts): the run at work, the queued
// messages in order with their words and attachments, and which of the person's messages are
// heard; and whether the composer offers its provider handoff (a thread nothing ran in). Each
// case's snapshot is what the composer's queue strip read of Agents' projection (`projectThread`,
// its `deriveThreadQueueWorkflowState` and `threadSupportsProviderHandoff`), taken while that was
// still made; it was deleted with step 2.3.
import {
  createIdAliases,
  threadRunsOfAliases,
} from "@bb-box/agents-client/page/aliases";
import type {
  ChatMessage,
  QueuedInput,
  ThreadState,
} from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import { NO_QUEUE, threadQueueOf } from "./threadQueue";

const T0 = Date.UTC(2026, 10, 10);
const at = (seconds: number) => T0 + seconds * 1_000;
const user = (
  id: string,
  s: number,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id: `entry_${id}`,
  clientId: id,
  role: "user",
  parts: [{ type: "text", text: `said ${id}` }],
  status: "done",
  createdAt: at(s),
  ...extra,
});
const reply = (
  id: string,
  s: number,
  status: ChatMessage["status"] = "done",
): ChatMessage => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text: "ok" }],
  status,
  createdAt: at(s),
  ...(status === "streaming" ? {} : { endedAt: at(s + 1) }),
});
const queued = (
  id: string,
  position: number,
  extra: Partial<QueuedInput> = {},
): QueuedInput => ({
  id,
  mode: "followUp",
  text: `queued ${id}`,
  createdAt: at(50 + position),
  position,
  ...extra,
});
const stateOf = (
  messages: ChatMessage[],
  queue: QueuedInput[],
  busy: boolean,
) =>
  ({
    messages,
    busy,
    queued: queue,
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {},
    status: busy ? "running" : "idle",
    resources: [],
    requests: [],
    plans: [],
    panels: [],
  }) as unknown as ThreadState;
const summary = {
  id: "thr_1",
  createdAt: T0,
  updatedAt: T0,
  model: "echo/echo-1",
  thinking: "medium",
  title: "t",
  parentId: null,
} as never;
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

type Case = {
  name: string;
  state: ThreadState;
  /** Queued inputs the page saw (and showed), which left the queue since. */
  seen?: QueuedInput[];
};

const CASES: Case[] = [
  { name: "an empty thread", state: stateOf([], [], false) },
  {
    name: "at rest, nothing queued",
    state: stateOf([user("u1", 1), reply("a1", 2)], [], false),
  },
  {
    name: "at work, two queued out of order",
    state: stateOf(
      [user("u1", 1), reply("a1", 2, "streaming")],
      [queued("q2", 1), queued("q1", 0)],
      true,
    ),
  },
  {
    name: "at work, a steer waiting and one queued",
    state: stateOf(
      [user("u1", 1), reply("a1", 2, "streaming")],
      [queued("s1", 0, { mode: "steer" }), queued("q1", 1)],
      true,
    ),
  },
  {
    name: "at rest with a held queue",
    state: stateOf(
      [user("u1", 1), reply("a1", 2)],
      [queued("q1", 0, { held: true }), queued("q2", 1, { held: true })],
      false,
    ),
  },
  {
    name: "a queued message the chat already holds",
    state: stateOf(
      [
        user("u1", 1),
        reply("a1", 2, "streaming"),
        user("q1", 3, {
          intent: "steer",
          parts: [
            { type: "text", text: "with a picture" },
            { type: "image", data: PNG, mimeType: "image/png" },
          ],
          files: [
            {
              id: "file_1",
              name: "notes.txt",
              mimeType: "text/plain",
              size: 12,
            },
          ],
        }),
      ],
      [queued("q1", 0), queued("q2", 1, { text: "" })],
      true,
    ),
  },
  {
    name: "one left the queue undelivered",
    state: stateOf([user("u1", 1), reply("a1", 2)], [queued("q2", 0)], false),
    seen: [queued("q1", 0), queued("q2", 1)],
  },
  {
    name: "a run with no message of a person's (a wake) at work",
    state: stateOf(
      [
        user("u1", 1),
        reply("a1", 2),
        { ...reply("w1", 3, "streaming"), wake: true },
      ],
      [queued("q1", 0)],
      true,
    ),
  },
];

function both(one: Case) {
  const aliases = createIdAliases();
  for (const input of one.seen ?? []) {
    aliases.queued.set(input.id, input);
    aliases.shownQueued.add(input.id);
  }
  const runs = threadRunsOfAliases(one.state, summary, aliases);
  return { own: threadQueueOf("thr_1", one.state, runs), runs };
}

describe("threadQueueOf", () => {
  it.each(CASES)("says $name as the projection did", (one) => {
    const { own, runs } = both(one);
    expect({
      activeRunId: own.activeRunId,
      queued: own.queued,
      heard: [...own.heard].toSorted(),
      handoff: runs.runs.length === 0,
    }).toMatchSnapshot();
  });

  it("is made once for each moment of the thread", () => {
    const one = CASES[2]!;
    const runs = threadRunsOfAliases(one.state, summary, undefined);
    expect(threadQueueOf("thr_1", one.state, runs)).toBe(
      threadQueueOf("thr_1", one.state, runs),
    );
    expect(threadQueueOf("thr_1", undefined, runs)).toBe(NO_QUEUE);
    expect(threadQueueOf("thr_1", one.state, undefined)).toBe(NO_QUEUE);
  });
});
