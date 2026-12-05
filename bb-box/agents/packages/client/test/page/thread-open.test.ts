// Opening a thread in the page: its view is the thread's own state, with its runs and the order
// the page heard of its messages in. (A long thread's window is the web app's:
// apps/web/src/threadTimelineList.ts.)
import { describe, expect, it } from "vitest";
import type { ChatMessage, ThreadState } from "@bb-box/agents-protocol";
import { emptyState, T0, text } from "./harness.ts";
import { openThread } from "./views-harness.ts";

const THREAD_ID = "thr_open";
const user = (n: number): ChatMessage => ({
  id: `u${n}`,
  role: "user",
  parts: [text(`question ${n}`)],
  status: "done",
  createdAt: T0 + n * 1000,
});
const answer = (n: number): ChatMessage => ({
  id: `a${n}`,
  role: "assistant",
  parts: [text(`answer ${n}`)],
  status: "done",
  createdAt: T0 + n * 1000 + 500,
});
const STATE: ThreadState = {
  ...emptyState(),
  messages: [1, 2, 3].flatMap((n) => [user(n), answer(n)]),
};

describe("a thread opened in the page", () => {
  it("is its state, live once its stream said its snapshot, and asks nothing else of the thread", async () => {
    const thread = openThread(THREAD_ID, { state: STATE });
    await expect.poll(() => thread.last().status).toBe("live");
    expect(
      thread.last().state!.messages.map((message) => message.parts),
    ).toEqual(
      [
        "question 1",
        "answer 1",
        "question 2",
        "answer 2",
        "question 3",
        "answer 3",
      ].map((one) => [text(one)]),
    );
    expect(thread.last().messageCount).toBe(6);
    expect(thread.last().latestUserMessage).toMatchObject({
      id: "u3",
      user: true,
    });
    expect(thread.last().past).toMatchObject({ pages: [], more: false });
    expect(thread.asked.map((made) => made.op)).not.toContain("threads.state");
    thread.stop();
    // Let go of: its stream is closed.
    await expect.poll(() => thread.open.events).toBe(0);
  });

  it("keeps what did not change as it was, so that only what changed is drawn again", async () => {
    const thread = openThread(THREAD_ID, { state: STATE });
    await expect.poll(() => thread.last().status).toBe("live");
    const before = thread.last();
    thread.say({
      type: "message",
      message: {
        id: "a4",
        role: "assistant",
        parts: [text("more")],
        status: "done",
        createdAt: T0 + 9_000,
      },
    });
    await expect.poll(() => thread.last().messageCount).toBe(7);
    const after = thread.last();
    expect(
      after
        .state!.messages.slice(0, 6)
        .every((message, index) => message === before.state!.messages[index]),
    ).toBe(true);
    expect(after.summary).toBe(before.summary);
    expect(after.latestUserMessage).toBe(before.latestUserMessage);
    thread.stop();
  });

  it("lists a message queued during a run as its newest, where the views look for the latest one", async () => {
    const thread = openThread(THREAD_ID, {
      state: {
        ...STATE,
        busy: true,
        messages: [
          ...STATE.messages,
          user(4),
          {
            id: "a4",
            role: "assistant",
            parts: [text("work")],
            status: "streaming",
            createdAt: T0 + 4_500,
          },
        ],
      },
    });
    await expect.poll(() => thread.last().status).toBe("live");
    thread.say({
      type: "queued",
      queued: [
        {
          id: "q1",
          mode: "followUp",
          text: "later",
          createdAt: T0 + 5_000,
          position: 0,
        },
      ],
    });
    await expect
      .poll(() =>
        thread.last().runs!.runs.some((run) => run.status === "queued"),
      )
      .toBe(true);
    expect(thread.last().latestUserMessage).toMatchObject({
      id: "q1",
      user: true,
    });
    thread.stop();
  });

  it("is deleted where the thread is not there, with nothing of it held", async () => {
    let opened = 0;
    const thread = openThread(THREAD_ID, {
      answer: (op) => (op === "threads.list" ? { threads: [] } : undefined),
      // The thread's topic refuses it: not there.
      options: {
        threadEvents: async () => {
          opened += 1;
          return { status: 404 };
        },
      },
    });
    await expect
      .poll(() => thread.last().status, { timeout: 3_000 })
      .toBe("deleted");
    expect(thread.last().state).toBeUndefined();
    expect(thread.last().runs).toBeUndefined();
    // Not asked again: it is not there.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(opened).toBe(1);
    thread.stop();
  });
});
