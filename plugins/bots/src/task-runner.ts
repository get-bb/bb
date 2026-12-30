import type { Client, Threads } from "@get-bb/plugin";
import type { taskStore } from "./task-store.js";
import { cadence, type StoredTask } from "./tasks.js";

type ThreadsClient = Client<typeof Threads>;
type Tasks = ReturnType<typeof taskStore>;
type Run = NonNullable<StoredTask["run"]>;
const marker = (id: string) => "Bot task run: " + id;
export function matchesRun(
  request: {
    originPluginId?: string;
    input: readonly { type: string; visibility?: string; text?: string }[];
  },
  id: string,
) {
  return (
    request.originPluginId === "bb--bots" &&
    request.input.some(
      (part) =>
        part.type === "text" &&
        part.visibility === "agent-only" &&
        part.text?.startsWith(marker(id) + "\n"),
    )
  );
}
const unconfirmed = {
  failed: true,
  text: "Could not verify this check. Review the thread before resuming.",
};

async function result(threads: ThreadsClient, thread: string, run: Run) {
  let cursor = run.afterSeq;
  let requestId: string | undefined;
  let turnId: string | undefined;
  for (;;) {
    const page = await threads.events.list(thread, {
      afterSeq: cursor,
      order: "asc",
      limit: 100,
      types: [
        "client/turn/requested",
        "client/turn/rejected",
        "turn/input/accepted",
        "turn/completed",
      ],
    });
    for (const row of page) {
      cursor = row.seq;
      if (row.type === "client/turn/requested" && matchesRun(row.data, run.id))
        requestId = row.data.requestId;
      if (!requestId) continue;
      if (
        row.type === "client/turn/rejected" &&
        row.data.requestId === requestId
      )
        return { failed: true, text: "Check rejected" };
      if (row.scope.kind !== "turn") continue;
      if (
        row.type === "turn/input/accepted" &&
        row.data.clientRequestId === requestId
      )
        turnId = row.scope.turnId;
      if (row.type === "turn/completed" && row.scope.turnId === turnId) {
        return row.data.status === "completed"
          ? {
              failed: false,
              text: "Check ended without a report. Review the thread before resuming.",
            }
          : {
              failed: true,
              text:
                row.data.status === "interrupted"
                  ? "Check stopped"
                  : "Check failed",
            };
      }
    }
    if (page.length < 100) return null;
  }
}

export function taskRunner(deps: {
  tasks: Tasks;
  threads: ThreadsClient;
  target(thread: string): Promise<{
    ownerId: string;
    thread: {
      archivedAt: number | null;
      queuedMessageCount: number;
      status: string;
    };
  }>;
  refresh(thread: string): void;
  actAs(owner: string, run: () => Promise<void>): Promise<void>;
  warn(message: string): void;
  signal: AbortSignal;
}) {
  const { tasks, threads, target, refresh, signal } = deps;
  async function check(
    thread: string,
    owner: string,
    launch: boolean,
    stop?: AbortSignal,
  ) {
    const { thread: bot, ownerId } = await target(thread);
    if (signal.aborted || stop?.aborted) return;
    if (owner !== ownerId || bot.archivedAt !== null) {
      tasks.archive(thread);
      refresh(thread);
      return;
    }
    const run = tasks.current(thread, owner)?.run;
    if (run) {
      const outcome = await result(threads, thread, run);
      const missing =
        (bot.status === "idle" || bot.status === "error") &&
        !bot.queuedMessageCount &&
        Date.now() - run.startedAt > 60000;
      if (
        !signal.aborted &&
        (outcome || missing) &&
        tasks.settle(thread, owner, run.id, outcome ?? unconfirmed)
      )
        refresh(thread);
      return;
    }
    if (!launch || bot.status !== "idle" || bot.queuedMessageCount) return;
    const [last] = await threads.events.list(thread, {
      order: "desc",
      limit: 1,
    });
    if (signal.aborted || stop?.aborted) return;
    const task = tasks.claim(thread, owner, last?.seq ?? 0);
    if (!task?.run) return;
    refresh(thread);
    const text = [
      marker(task.run.id),
      "Quiet scheduled work. Perform just this responsibility. Do not schedule other work.",
      cadence(task.everyMinutes) + " · " + task.title,
      task.instructions,
      "Before finishing call report_task with this runId, a short factual summary and outcome: checked to keep monitoring, completed when the responsibility ends, or blocked if you need help. A one-time check ends after checked. Missing reports pause future checks.",
      "Return only NO_UPDATE unless there is an actionable finding, requested deliverable or blocker.",
    ].join("\n");
    await threads.send(
      thread,
      [{ type: "text", mentions: [], visibility: "agent-only", text }],
      { mode: "queue-if-active" },
    );
  }
  return async (launch: boolean, threadId?: string, stop?: AbortSignal) => {
    if (signal.aborted || stop?.aborted) return;
    const work = threadId ? tasks.running(threadId) : tasks.pending();
    for (const { thread, owner } of work) {
      if (stop?.aborted || signal.aborted) return;
      try {
        await deps.actAs(owner, () => check(thread, owner, launch, stop));
      } catch {
        if (signal.aborted || stop?.aborted) return;
        deps.warn("Could not process Bot task for " + thread);
      }
    }
  };
}
