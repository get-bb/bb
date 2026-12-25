import type { Client, Threads } from "@get-bb/plugin";

export interface QueuedRetry {
  id: string;
  threadId: string;
  sendAt: number | null;
}

export async function listQueuedRetries(
  queue: Client<typeof Threads>["queue"],
  threadId?: string,
): Promise<QueuedRetry[]> {
  const rows = await queue.list(threadId === undefined ? {} : { threadId });
  return rows
    .filter((row) => row.payload.kind === "retry")
    .map((row) => ({
      id: row.id,
      threadId: row.threadId,
      sendAt: row.sendAt,
    }));
}

export async function findQueuedRetry(
  queue: Client<typeof Threads>["queue"],
  threadId: string,
): Promise<QueuedRetry | null> {
  const rows = await listQueuedRetries(queue, threadId);
  return rows[0] ?? null;
}
