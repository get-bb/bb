import type { ChangedMessage } from "@bb/domain";
import type { QueryClient } from "@tanstack/react-query";
import { asHttpError } from "@/lib/http-error";
import type { WebSocketConnectedEvent } from "@/lib/ws";
import { THREAD_QUERY_KEY } from "../queries/query-keys";

/**
 * After the rights of this person changed: a thread that they can't reach
 * anymore leaves the screen like a deleted one.
 */
export function createAccessChangeOwner({
  onChanged,
  queryClient,
  readThread,
}: {
  onChanged(message: ChangedMessage): void;
  queryClient: QueryClient;
  readThread(threadId: string): Promise<unknown>;
}): { handleConnected(event: WebSocketConnectedEvent): void } {
  async function leaveIfGone(threadId: string): Promise<void> {
    try {
      await readThread(threadId);
    } catch (error) {
      if (asHttpError(error)?.status !== 404) return;
      onChanged({
        type: "changed",
        entity: "thread",
        id: threadId,
        changes: ["thread-deleted"],
      });
    }
  }
  return {
    handleConnected(event) {
      if (!event.reconnected || event.accessChanged !== true) return;
      onChanged({
        type: "changed",
        entity: "system",
        changes: ["people-changed"],
      });
      const threads = queryClient
        .getQueryCache()
        .findAll({ queryKey: [THREAD_QUERY_KEY] });
      for (const { queryKey } of threads)
        if (typeof queryKey[1] === "string") void leaveIfGone(queryKey[1]);
    },
  };
}
