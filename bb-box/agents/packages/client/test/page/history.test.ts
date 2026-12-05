// A thread whose context was compacted: its state holds what came after, and the rest is read in
// pages of the backend's history (`@bb-box/agents-client`'s `Threads.loadPast`), which the page's view
// hands on (`ProjectedThread.past`); the web app draws them below the thread's own rows
// (apps/web/src/threadTimelineList.ts).
import type { MessagePart } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vitest";
import { hasPast } from "@bb-box/agents-client/thread";
import type { ChatMessage, ThreadState } from "@bb-box/agents-protocol";
import { emptyState, T0, text } from "./harness.ts";
import { openThread } from "./views-harness.ts";

const THREAD_ID = "thr_long";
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
const notice = (id: string, kind: "compaction" | "reset"): ChatMessage => ({
  id,
  role: "notice",
  parts: [
    {
      type: "notice",
      kind,
      text: "Earlier messages were summarized.",
    } as MessagePart,
  ],
  status: "done",
  createdAt: T0 + 6_800,
});

/**
 * Six turns, then a compaction that kept the sixth, then a seventh: the log as `threads.history`
 * reads it, oldest first, and the state, which begins with the notice and holds what was kept.
 */
const LOG = [1, 2, 3, 4, 5, 6]
  .flatMap((n) => [user(n), answer(n)])
  .concat([notice("c1", "compaction"), user(7), answer(7)]);
const STATE: ThreadState = {
  ...emptyState(),
  messages: [
    notice("c1", "compaction"),
    user(6),
    answer(6),
    user(7),
    answer(7),
  ],
};
const PAGE = 4;

/** The thread opened in the page, with the backend's history in pages of four. */
function opened(state: ThreadState = STATE, log: ChatMessage[] = LOG) {
  return openThread(THREAD_ID, {
    state,
    answer: (op, input) => {
      if (op !== "threads.history") return undefined;
      const end =
        input.before === undefined
          ? log.length
          : (JSON.parse(String(input.before)) as { at: number }).at;
      const start = Math.max(0, end - PAGE);
      return {
        messages: log.slice(start, end),
        before: start === 0 ? null : JSON.stringify({ at: start }),
      };
    },
  });
}

describe("a thread with a past", () => {
  it("is one whose context begins with the notice of a compaction or a reset", () => {
    expect(hasPast(STATE)).toBe(true);
    expect(hasPast({ messages: [notice("r1", "reset")] })).toBe(true);
    expect(hasPast({ messages: [user(1), notice("c1", "compaction")] })).toBe(
      false,
    );
    expect(hasPast({ messages: [] })).toBe(false);
  });

  it("says that there is earlier history, and shows the thread's own from its notice", async () => {
    const thread = opened();
    await expect.poll(() => thread.last().status).toBe("live");
    expect(thread.last().past).toMatchObject({ pages: [], more: true });
    expect(thread.last().state!.messages.map((message) => message.id)).toEqual([
      "c1",
      "u6",
      "a6",
      "u7",
      "a7",
    ]);
    thread.stop();
  });

  it("says it has none where its context was never compacted", async () => {
    const thread = opened({ ...emptyState(), messages: [user(1), answer(1)] });
    await expect.poll(() => thread.last().status).toBe("live");
    expect(thread.last().past.more).toBe(false);
    expect(await thread.views.loadPast(THREAD_ID)).toEqual({ _tag: "noop" });
    expect(thread.asked.some((made) => made.op === "threads.history")).toBe(
      false,
    );
    thread.stop();
  });

  it("pages in its earlier messages, newest first, back to its start, without what the state holds", async () => {
    const thread = opened();
    await expect.poll(() => thread.last().status).toBe("live");
    let pages = 0;
    while (thread.last().past.more && pages < 10) {
      expect(await thread.views.loadPast(THREAD_ID)).toEqual({
        _tag: "loaded",
      });
      pages += 1;
    }
    expect(pages).toBe(3);
    expect(
      thread
        .last()
        .past.pages.flat()
        .map((message) => message.id),
    ).toEqual(["u1", "a1", "u2", "a2", "u3", "a3", "u4", "a4", "u5", "a5"]);
    // The backend's newest page was all kept messages and the notice: read on to one that was not.
    expect(
      thread.asked
        .filter((made) => made.op === "threads.history")
        .map((made) => made.input.before),
    ).toEqual([
      undefined,
      JSON.stringify({ at: 11 }),
      JSON.stringify({ at: 7 }),
      JSON.stringify({ at: 3 }),
    ]);
    thread.stop();
  });

  it("keeps the pages it read as the thread goes on", async () => {
    const thread = opened();
    await expect.poll(() => thread.last().status).toBe("live");
    await thread.views.loadPast(THREAD_ID);
    const before = thread.last().past.pages;
    expect(before.flat().map((message) => message.id)).toEqual([
      "a4",
      "u5",
      "a5",
    ]);
    thread.say({ type: "message", message: user(8) });
    thread.say({ type: "busy", busy: true });
    await expect
      .poll(() => thread.last().state!.messages.length)
      .toBe(STATE.messages.length + 1);
    expect(thread.last().past.pages).toBe(before);
    thread.stop();
  });
});
