import { useMemo } from "react";
import { atom, useStore } from "jotai";
import type { ExperimentalThreadRequests } from "@get-bb/plugin-sdk";

export interface AppThreadRequests extends ExperimentalThreadRequests {
  requestArchiveEnvironment(environmentId: string): Promise<void>;
}

export const threadRequestsAtom = atom<AppThreadRequests | null>(null);

export function bindThreadRequests(
  store: () => ReturnType<typeof useStore>,
): AppThreadRequests {
  const requests = () => {
    const current = store().get(threadRequestsAtom);
    if (current === null) {
      throw new Error(
        "Thread requests are unavailable outside ThreadActionsProvider",
      );
    }
    return current;
  };
  return {
    requestArchive: async (threadIds) => requests().requestArchive(threadIds),
    requestDelete: async (threadIds) => requests().requestDelete(threadIds),
    requestArchiveEnvironment: async (environmentId) =>
      requests().requestArchiveEnvironment(environmentId),
  };
}

export function useThreadRequests(): ExperimentalThreadRequests {
  const store = useStore();
  return useMemo(() => bindThreadRequests(() => store), [store]);
}
