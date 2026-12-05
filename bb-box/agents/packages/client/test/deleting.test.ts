// A thread read ahead (the sidebar's hover, `Threads.prefetch`) and deleted before that read is
// answered (K18, K25): the read is called off at the press, before the delete is sent, so the
// backend's "no such thread" to it is never taken, nor logged by the browser; and no read of it
// is made ahead while its delete is on its way. A delete heard from elsewhere calls off the same.
import type {
  MemberEvent,
  ThreadState,
  ThreadSummary,
} from "@bb-box/agents-protocol";
import { describe, expect, it } from "vitest";
import { createThreadViews } from "../src/page/threadViews.ts";
import { createThreads } from "../src/thread.ts";
import { createThreadRows } from "../src/threadRows.ts";

const T0 = 1_700_000_000_000;
const row = (id: string) =>
  ({
    id,
    title: "A thread",
    kind: "chat",
    status: "idle",
    private: false,
    createdBy: "me",
    parentId: null,
    place: null,
    model: "anthropic/claude",
    thinking: "medium",
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    unread: false,
    pinnedAt: null,
    ownerId: "me",
    settledAt: null,
    settledBy: null,
    autoSettleDisabledAt: null,
    viewer: {
      role: "owner",
      inboxAt: T0,
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      snoozedUntil: null,
      snoozedAt: null,
      lastSnoozeWakeAt: null,
      settledAt: null,
      unsettledAt: null,
      visitedAt: T0,
    },
  }) as ThreadSummary;

class Refused extends Error {
  constructor(readonly status: number) {
    super(`refused ${status}`);
  }
}

/**
 * A page's rows and threads as index.ts wires them, on a backend whose `threads.state` answers
 * wait to be let go. What is said of each call: its op, in order, and how it ended.
 */
function page() {
  const said: string[] = [];
  let send: ((event: MemberEvent) => void) | undefined;
  const states: { threadId: string; answer: () => void }[] = [];
  const deleted = new Set<string>();
  const threads = createThreads({
    call: (op, input, options) => {
      const threadId = String(input.threadId);
      said.push(`${op} ${threadId}`);
      if (op !== "threads.state") return Promise.resolve({ ok: true });
      return new Promise((resolve, reject) => {
        // As fetch does: a signal aborted rejects at once, and the answer is not taken.
        options?.signal?.addEventListener("abort", () => {
          said.push(`called off ${threadId}`);
          reject(new DOMException("Aborted", "AbortError"));
        });
        states.push({
          threadId,
          answer: () =>
            deleted.has(threadId)
              ? reject(new Refused(404))
              : resolve({ threadId, messages: [] } as unknown as ThreadState),
        });
      });
    },
    statusOf: (error) => (error instanceof Refused ? error.status : undefined),
    events: () => new Promise(() => {}),
  });
  const rows = createThreadRows({
    me: "me",
    call: async (op, input) => {
      if (op === "threads.list")
        return { threads: input.archived === true ? [] : [row("a")] };
      if (op === "threads.get") return row(String(input.threadId));
      said.push(`${op} ${String(input.threadId)}`);
      if (op === "threads.delete") deleted.add(String(input.threadId));
      return { ok: true };
    },
    statusOf: (error) => (error instanceof Refused ? error.status : undefined),
    follow: async (handlers) => {
      send = handlers.event;
      return () => {};
    },
    deleting: (threadId) => threads.deleting(threadId),
  });
  return {
    threads,
    rows,
    said,
    event: (event: MemberEvent) => send!(event),
    /** Let the backend answer the reads of state waiting, as it would now. */
    answer: () => {
      for (const one of states.splice(0)) one.answer();
    },
  };
}

describe("a thread read ahead and then deleted", () => {
  it("is called off at the press, before the delete is sent, and not read ahead again meanwhile", async () => {
    const { threads, rows, said, answer } = page();
    await rows.listed();
    const read = threads.prefetch("a");
    const deleting = rows.act("a", "threads.delete", {});
    // Pressed while it was on its way: the delete waits for nothing, the read goes first.
    expect(await read).toBe("skipped");
    await deleting;
    expect(said).toEqual([
      "threads.state a",
      "called off a",
      "threads.delete a",
    ]);
    answer();
    expect(rows.state().rows.has("a")).toBe(false);
  });

  it("is not read ahead while its delete is on its way", async () => {
    const { threads, rows, said } = page();
    await rows.listed();
    const release = threads.deleting("a");
    expect(await threads.prefetch("a")).toBe("skipped");
    expect(said).toEqual([]);
    // Its delete done or failed, it may be read ahead again.
    release();
    void threads.prefetch("a");
    expect(said).toEqual(["threads.state a"]);
  });

  it("is called off when its delete is heard from elsewhere", async () => {
    const { threads, rows, said, event } = page();
    await rows.listed();
    const read = threads.prefetch("a");
    event({ type: "thread.deleted", threadId: "a" });
    expect(await read).toBe("skipped");
    expect(said).toEqual(["threads.state a", "called off a"]);
  });

  it("does not read a thread whose row went away while its prefetch was queued", async () => {
    const { threads, rows, said, answer } = page();
    const views = createThreadViews({ threads, rows });
    await rows.listed();
    const slot = Promise.withResolvers<void>();
    const read = slot.promise.then(() => views.prefetch("a"));

    // The page finishes the delete before the speculative read has a free slot. There is
    // nothing in flight to abort, and the temporary deletion guard has been released.
    await rows.act("a", "threads.delete", {});
    slot.resolve();
    await Promise.resolve();
    answer();

    expect(await read).toBe("skipped");
    expect(said).toEqual(["threads.delete a"]);
    views.close();
  });

  it("is read as before where no delete came", async () => {
    const { threads, rows, answer } = page();
    await rows.listed();
    const read = threads.prefetch("a");
    answer();
    expect(await read).toBe("kept");
  });
});
