import { useMemo, useState } from "react";
import { Threads } from "@get-bb/plugin";
import {
  useMutation,
  useObserve,
  useObserveKeys,
  useRefresh,
  useService,
} from "@get-bb/plugin/app";
import { toast } from "sonner";
import {
  PullRequestStatus,
  type PullRequest,
  type PullRequestMergeMethod,
} from "../contract";
import { useRefetchOnShowAndFocus } from "./refetch-on-show";

export interface EnvironmentPullRequestState {
  isLoading: boolean;
  pullRequest: PullRequest | null;
}

export function useEnvironmentPullRequest(
  environmentId: string | null | undefined,
  options: { enabled?: boolean } = {},
): EnvironmentPullRequestState {
  const enabled = (options.enabled ?? true) && Boolean(environmentId);
  const status = useService(PullRequestStatus);
  const query = useObserveKeys(
    status.pullRequests,
    enabled && environmentId ? [environmentId] : [],
  );
  const row = environmentId ? query.data[environmentId] : undefined;
  const { refresh } = useRefresh();
  const shown = enabled && environmentId ? environmentId : null;
  useRefetchOnShowAndFocus({
    shown,
    loaded: row !== undefined,
    refetch: async () => refresh(),
    refreshOnShow: () => {
      if (shown !== null)
        status.refresh({ environmentId: shown }).catch(() => {});
    },
  });

  return {
    isLoading: enabled && query.error === null && row === undefined,
    pullRequest: row?.outcome === "available" ? row.pullRequest : null,
  };
}

export interface EnvironmentPullRequestEntry {
  environmentId: string;
  pullRequest: PullRequest;
}

const NO_ENVIRONMENTS: readonly string[] = [];

function useEnvironmentPullRequests(
  environmentIds: readonly string[],
): readonly EnvironmentPullRequestEntry[] {
  const enabled = environmentIds.length > 0;
  const status = useService(PullRequestStatus);
  const { data: rows } = useObserveKeys(status.pullRequests, environmentIds);
  const { refresh } = useRefresh();
  useRefetchOnShowAndFocus({
    shown: enabled ? environmentIds.join("\n") : null,
    loaded: environmentIds.every((id) => rows[id] !== undefined),
    refetch: async () => refresh(),
    refreshOnShow: () => {
      for (const environmentId of environmentIds) {
        status.refresh({ environmentId }).catch(() => {});
      }
    },
  });
  return useMemo(() => {
    const seen = new Set<string>();
    return environmentIds.flatMap((environmentId) => {
      const row = rows[environmentId];
      if (row?.outcome !== "available" || seen.has(row.pullRequest.url)) {
        return [];
      }
      seen.add(row.pullRequest.url);
      return [{ environmentId, pullRequest: row.pullRequest }];
    });
  }, [environmentIds, rows]);
}

const NO_PULL_REQUESTS: readonly EnvironmentPullRequestEntry[] = [];

export function useThreadPullRequests(
  thread: { threadId: string; environment: { id: string } | null },
  options: { enabled?: boolean } = {},
): readonly EnvironmentPullRequestEntry[] {
  const enabled = options.enabled ?? true;
  const ownId = enabled ? (thread.environment?.id ?? null) : null;
  const own = useEnvironmentPullRequest(ownId).pullRequest;
  const threads = useService(Threads);
  const state = useObserve(
    enabled && thread.environment === null && thread.threadId
      ? threads.observe(thread.threadId)
      : undefined,
  );
  const made = useEnvironmentPullRequests(
    state?.thread?.workEnvironmentIds ?? NO_ENVIRONMENTS,
  );
  return useMemo(() => {
    if (thread.environment === null) return made;
    if (ownId === null || own === null) return NO_PULL_REQUESTS;
    return [{ environmentId: ownId, pullRequest: own }];
  }, [made, own, ownId, thread.environment]);
}

const MERGE_METHOD_STORAGE_KEY = "bb.pullRequest.mergeMethod";

function isMergeMethod(value: string | null): value is PullRequestMergeMethod {
  return value === "merge" || value === "squash" || value === "rebase";
}

function readMergeMethod(): PullRequestMergeMethod {
  const stored = window.localStorage.getItem(MERGE_METHOD_STORAGE_KEY);
  return isMergeMethod(stored) ? stored : "merge";
}

const MERGE_LOADING_TITLES: Record<PullRequestMergeMethod, string> = {
  merge: "Merging pull request",
  squash: "Squash merging pull request",
  rebase: "Rebase merging pull request",
};

interface ActionToastCopy {
  loading: string;
  failure: string;
  fallback: string;
}

const UPDATE_FAILURE = {
  failure: "Failed to update pull request",
  fallback: "Pull request was not updated",
};

async function runWithToast(
  copy: ActionToastCopy,
  run: () => Promise<{ message: string }>,
): Promise<void> {
  const toastId = toast.loading(copy.loading);
  try {
    const response = await run();
    toast.success(response.message, { id: toastId });
  } catch (error) {
    toast.error(copy.failure, {
      id: toastId,
      description:
        error instanceof Error && error.message.trim().length > 0
          ? error.message.trim()
          : copy.fallback,
    });
  }
}

export function usePullRequestActions(environmentId: string) {
  const status = useService(PullRequestStatus);
  const markReady = useMutation(status.markReady);
  const markDraft = useMutation(status.markDraft);
  const merge = useMutation(status.merge);
  const [mergeMethod, setMergeMethod] = useState(readMergeMethod);
  return {
    isPending:
      markReady.pending.length +
        markDraft.pending.length +
        merge.pending.length >
      0,
    mergeMethod,
    markReady: () =>
      runWithToast(
        { loading: "Marking pull request ready", ...UPDATE_FAILURE },
        () => markReady.run({ environmentId }),
      ),
    markDraft: () =>
      runWithToast(
        { loading: "Converting pull request to draft", ...UPDATE_FAILURE },
        () => markDraft.run({ environmentId }),
      ),
    merge: (method: PullRequestMergeMethod) => {
      window.localStorage.setItem(MERGE_METHOD_STORAGE_KEY, method);
      setMergeMethod(method);
      return runWithToast(
        {
          loading: MERGE_LOADING_TITLES[method],
          failure: "Failed to merge pull request",
          fallback: "Pull request was not merged",
        },
        () => merge.run({ environmentId, method }),
      );
    },
  };
}
