// A thread's stream applied with `reduceThread`: its own snapshot, and the snapshot of its chat
// alone that a compaction sends.
import { describe, expect, it } from "vitest";
import { reduceThread, type ThreadState } from "../src/thread.ts";

const state = {
  messages: [
    {
      id: "m1",
      role: "user",
      parts: [{ type: "text", text: "hello" }],
      status: "done",
    },
  ],
  busy: false,
  queued: [],
  usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
  info: { id: "thr_1" },
  status: "idle",
  resources: [],
  requests: [
    {
      id: "r1",
      plugin: "ask",
      kind: "question",
      title: "Which?",
      createdAt: 1,
    },
  ],
  plans: [],
  panels: [],
} as unknown as ThreadState;

describe("a thread's stream", () => {
  it("is replaced by the thread's own snapshot", () => {
    const next = { ...state, messages: [] };
    expect(reduceThread(state, { type: "snapshot", state: next })).toBe(next);
  });

  it("keeps what is not the chat's when a snapshot of its chat alone comes, as after a compaction", () => {
    const chat = {
      messages: [
        {
          id: "n1",
          role: "notice" as const,
          parts: [
            {
              type: "notice" as const,
              kind: "compaction" as const,
              text: "Summarized",
            },
          ],
          status: "done" as const,
        },
      ],
      busy: false,
      queued: [],
      usage: state.usage,
    };
    const next = reduceThread(state, { type: "snapshot", state: chat })!;
    expect(next.messages).toBe(chat.messages);
    expect(next.requests).toBe(state.requests);
    expect(next.info).toBe(state.info);
    // Before the thread's own snapshot there is nothing to keep it in.
    expect(
      reduceThread(undefined, { type: "snapshot", state: chat }),
    ).toBeUndefined();
  });
});
