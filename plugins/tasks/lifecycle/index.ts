import { HttpError } from "@get-bb/plugin/server";
import type { TasksServices, ThreadRecord } from "../services";
import {
  invalidateComments,
  invalidateThreads,
  type TasksApiStore,
} from "../api";
import type { TaskThread, TaskThreadLiveStatus } from "../db";
import { createSystemComment } from "../delegate";
import { errorMessage } from "../shared/errors";

const TERMINAL_LIVE_STATUSES = new Set<TaskThreadLiveStatus>(["completed"]);

function liveStatusFromThread(thread: ThreadRecord): TaskThreadLiveStatus {
  if (thread.status === "error") return "failed";
  if (thread.deletedAt !== null) return "completed";

  switch (thread.status) {
    case "pending":
    case "starting":
      return "starting";
    case "active":
    case "stopping":
      return "working";
    case "idle":
      return "idle";
  }
}

interface ThreadSettled {
  outcome: "completed" | "failed" | "cancelled" | "archived" | "deleted";
  thread: ThreadRecord;
}

async function liveStatusFromSettled(
  services: TasksServices,
  store: TasksApiStore,
  event: ThreadSettled,
): Promise<TaskThreadLiveStatus | null> {
  switch (event.outcome) {
    case "completed":
      return "idle";
    case "failed":
      return "failed";
    case "cancelled":
      return liveStatusAfterCancelledMessage(services, store, event.thread);
    case "archived":
      return "idle";
    case "deleted":
      return "completed";
  }
}

async function liveStatusAfterCancelledMessage(
  services: TasksServices,
  store: TasksApiStore,
  thread: ThreadRecord,
): Promise<TaskThreadLiveStatus | null> {
  if (thread.status !== "pending") return liveStatusFromThread(thread);
  if (store.tasks.listTaskThreadsByThreadId(thread.id).length === 0) {
    return null;
  }
  try {
    const queued = await services.threads.queue.list(thread.id);
    return queued.length === 0 ? "idle" : null;
  } catch (error) {
    services.log.warn(
      `Could not list queued messages of task thread ${thread.id}: ${errorMessage(
        error,
      )}`,
    );
    return null;
  }
}

function trackedThreads(store: TasksApiStore): TaskThread[] {
  const tracked: TaskThread[] = [];
  for (const task of store.tasks.listTasks()) {
    for (const thread of store.tasks.listTaskThreads(task.id)) {
      tracked.push(thread);
    }
  }
  return tracked;
}

function statusCommentBody(
  thread: TaskThread,
  liveStatus: Extract<TaskThreadLiveStatus, "completed" | "failed">,
): string {
  const outcome =
    liveStatus === "completed" ? "completed — final message posted" : "failed";
  return `Thread "${thread.title}" ${outcome} · ${thread.threadId}`;
}

function transitionThread(
  services: TasksServices,
  store: TasksApiStore,
  thread: TaskThread,
  liveStatus: TaskThreadLiveStatus,
): void {
  if (
    thread.liveStatus === liveStatus ||
    TERMINAL_LIVE_STATUSES.has(thread.liveStatus)
  ) {
    return;
  }

  store.transaction(() => {
    store.tasks.updateTaskThreadStatus(thread.id, liveStatus);
    if (liveStatus === "completed" || liveStatus === "failed") {
      createSystemComment(store.tasks, {
        taskId: thread.taskId,
        presetName: thread.presetName,
        threadId: thread.threadId,
        body: statusCommentBody(thread, liveStatus),
      });
    }
  });

  invalidateThreads(services, thread.taskId);
  invalidateComments(services, thread.taskId);
}

function transitionTrackedThread(
  services: TasksServices,
  store: TasksApiStore,
  threadId: string,
  liveStatus: TaskThreadLiveStatus,
): void {
  for (const thread of store.tasks.listTaskThreadsByThreadId(threadId)) {
    transitionThread(services, store, thread, liveStatus);
  }
}

async function reconcileTrackedThread(
  services: TasksServices,
  store: TasksApiStore,
  trackedThread: TaskThread,
): Promise<void> {
  try {
    const thread = await services.threads.get(trackedThread.threadId);
    transitionThread(
      services,
      store,
      trackedThread,
      liveStatusFromThread(thread),
    );
  } catch (error) {
    if (error instanceof HttpError && error.code === "thread_not_found") {
      transitionThread(services, store, trackedThread, "completed");
      return;
    }
    services.log.warn(
      `Could not reconcile task thread ${trackedThread.threadId}: ${errorMessage(
        error,
      )}`,
    );
  }
}

async function reconcileTrackedThreads(
  services: TasksServices,
  store: TasksApiStore,
): Promise<void> {
  const nonTerminalThreads = trackedThreads(store).filter(
    (thread) => !TERMINAL_LIVE_STATUSES.has(thread.liveStatus),
  );

  for (const trackedThread of nonTerminalThreads) {
    await reconcileTrackedThread(services, store, trackedThread);
  }
}

export async function registerLifecycle(
  services: TasksServices,
  store: TasksApiStore,
): Promise<void> {
  services.on("threads/created", ({ thread }) => {
    transitionTrackedThread(
      services,
      store,
      thread.id,
      liveStatusFromThread(thread),
    );
  });
  services.on("threads/active", ({ thread }) => {
    transitionTrackedThread(services, store, thread.id, "working");
  });
  services.on("threads/settled", async (event) => {
    const liveStatus = await liveStatusFromSettled(services, store, event);
    if (liveStatus === null) return;
    transitionTrackedThread(services, store, event.thread.id, liveStatus);
  });

  await reconcileTrackedThreads(services, store);
}
