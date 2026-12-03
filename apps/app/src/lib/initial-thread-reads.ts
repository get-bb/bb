import type { QueryClient } from "@tanstack/react-query";
import { startThreadOpenReads } from "@/hooks/queries/thread-queries";
import { getThreadRouteThreadId } from "@/lib/route-paths";

export function startInitialThreadReads(
  queryClient: QueryClient,
  { pathname, signedIn }: { pathname: string; signedIn: boolean },
): void {
  if (!signedIn) return;
  const threadId = getThreadRouteThreadId(pathname);
  if (threadId !== null) startThreadOpenReads(queryClient, threadId);
}
