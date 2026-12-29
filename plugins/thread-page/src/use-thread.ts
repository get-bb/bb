import { Threads } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import type { Thread } from "@get-bb/plugin/ui";

export function useThread(threadId: string | null): Thread | null {
  const threads = useService(Threads);
  const state = useObserve(
    threadId === null ? undefined : threads.observe(threadId),
  );
  return state?.data ?? null;
}
