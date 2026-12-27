import type { QueryClient } from "@tanstack/react-query";
import type { Thread } from "@bb/domain";
import { sdk } from "@bb/app-kit/sdk";
import { threadQueryKey } from "@/hooks/queries/query-keys";
import { sidebarThreadEntriesStoreFor } from "./sidebar-thread-entries";

export function lookupCachedThread(
  queryClient: QueryClient,
  threadId: string,
): Thread | null {
  const detail = queryClient.getQueryData<Thread>(threadQueryKey(threadId));
  if (detail !== undefined) return detail;
  return sidebarThreadEntriesStoreFor(queryClient).get(threadId);
}

export async function resolveThread(
  queryClient: QueryClient,
  threadId: string,
): Promise<Thread> {
  return (
    lookupCachedThread(queryClient, threadId) ??
    (await sdk.threads.get({ threadId }))
  );
}
