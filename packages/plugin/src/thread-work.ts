import { defineService, local } from "./contract.js";
import type { ThreadDetail } from "./thread-directory.js";

export interface BackgroundTask {
  itemId: string;
  taskType: string;
  description: string;
  taskStatus:
    | "pending"
    | "running"
    | "paused"
    | "completed"
    | "failed"
    | "killed"
    | "stopped";
  stoppable: boolean;
}
export const ThreadBackgroundTasks = defineService("threads/background-tasks", {
  list: local<
    (
      threadId: string,
      signal?: AbortSignal,
    ) => Promise<{ backgroundTasks: BackgroundTask[] }>
  >(),
  stop: local<
    (
      threadId: string,
      itemId: string,
    ) => Promise<{ ok: true; progress: "complete" | "in-progress" }>
  >(),
});
export interface ThreadEnvironmentLink {
  environmentId: string;
  origin: "made" | "attached";
  linkedAt: number;
}
type Links = Promise<{ environments: ThreadEnvironmentLink[] }>;
type Change = (threadId: string, environmentId: string) => Links;
export const ThreadEnvironments = defineService("threads/environments", {
  list: local<(threadId: string, signal?: AbortSignal) => Links>(),
  attach: local<Change>(),
  detach: local<Change>(),
});
export const ThreadRestoration = defineService("threads/restoration", {
  restoreEnvironment: local<(threadId: string) => Promise<ThreadDetail>>(),
});
