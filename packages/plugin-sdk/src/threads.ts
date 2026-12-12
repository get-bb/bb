import type { PluginBbSdk } from "@get-bb/plugin-sdk";

type Api = PluginBbSdk["threads"];
type Messages = Api["queuedMessages"];
export type RetryOptions = Omit<Parameters<Api["retry"]>[0], "threadId">;
export type QueueRow = Awaited<ReturnType<Api["queue"]["list"]>>[number];
export type QueueTarget = Pick<QueueRow, "threadId" | "id">;
export type QueueSendMode = Parameters<Messages["send"]>[0]["mode"];

export interface ThreadQueue {
  /** Filter by thread or wait holder. Omit filters to list the workspace queue. */
  list: Api["queue"]["list"];
  /** Send a queued row now. The default mode is auto. */
  send(row: QueueTarget, mode?: QueueSendMode): ReturnType<Messages["send"]>;
  /** Remove a pending row without sending it. */
  cancel(row: QueueTarget): ReturnType<Messages["delete"]>;
}

export interface Threads {
  /** Retry the latest failed turn. Pass turnRequestId to guard against a newer turn. */
  retry(threadId: string, options?: RetryOptions): ReturnType<Api["retry"]>;
  readonly queue: ThreadQueue;
}
