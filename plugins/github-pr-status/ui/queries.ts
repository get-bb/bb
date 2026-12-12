import { useMemo, useState } from "react";
import type app from "../app";
import { usePluginContext, useObserve } from "@get-bb/plugin-sdk/next/react";
import { toast } from "sonner";
import {
  githubPrStatusRpcContract,
  type PullRequest,
  type PullRequestMergeMethod,
} from "../contract";
import { useRefetchOnShowAndFocus } from "./refetch-on-show";
import {
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  experimental_useRpcMutation as useRpcMutation,
} from "@get-bb/plugin-sdk/app";

export interface EnvironmentPullRequestState {
  isLoading: boolean;
  pullRequest: PullRequest | null;
}

export function useEnvironmentPullRequest(
  environmentId: string | null | undefined,
  options: { enabled?: boolean } = {},
): EnvironmentPullRequestState {
  const enabled = (options.enabled ?? true) && Boolean(environmentId);
  const query = useRpcKeyedQuery({
    contract: githubPrStatusRpcContract,
    method: "pullRequests",
    keys: enabled && environmentId ? [environmentId] : [],
    enabled,
  });
  const row = environmentId ? query.data?.[environmentId] : undefined;
  const refresh = useRpcMutation({
    contract: githubPrStatusRpcContract,
    method: "refresh",
  });
  const shown = enabled && environmentId ? environmentId : null;
  useRefetchOnShowAndFocus({
    shown,
    loaded: row !== undefined,
    refetch: query.refetch,
    refreshOnShow: () => {
      if (shown !== null)
        refresh.mutate({ environmentId: shown }).catch(() => {});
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
  const query = useRpcKeyedQuery({
    contract: githubPrStatusRpcContract,
    method: "pullRequests",
    keys: [...environmentIds],
    enabled,
  });
  const refresh = useRpcMutation({
    contract: githubPrStatusRpcContract,
    method: "refresh",
  });
  const rows = query.data;
  useRefetchOnShowAndFocus({
    shown: enabled ? environmentIds.join("\n") : null,
    loaded: environmentIds.every((id) => rows?.[id] !== undefined),
    refetch: query.refetch,
    refreshOnShow: () => {
      for (const environmentId of environmentIds) {
        refresh.mutate({ environmentId }).catch(() => {});
      }
    },
  });
  return useMemo(() => {
    const seen = new Set<string>();
    return environmentIds.flatMap((environmentId) => {
      const row = rows?.[environmentId];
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
  const ctx = usePluginContext<typeof app>();
  const state = useObserve(
    enabled && thread.threadId
      ? ctx.threads.byId(thread.threadId).observe()
      : undefined,
  );
  const workEnvironmentIds =
    state?.thread?.workEnvironmentIds ?? NO_ENVIRONMENTS;
  const environmentId = thread.environment?.id ?? null;
  const usesWorktrees =
    thread.environment === null || workEnvironmentIds.length > 0;
  const environmentIds = useMemo(
    () =>
      usesWorktrees
        ? [
            ...new Set([
              ...(environmentId === null ? [] : [environmentId]),
              ...workEnvironmentIds,
            ]),
          ]
        : NO_ENVIRONMENTS,
    [environmentId, usesWorktrees, workEnvironmentIds],
  );
  const made = useEnvironmentPullRequests(environmentIds);
  return useMemo(() => {
    if (usesWorktrees) return made;
    if (ownId === null || own === null) return NO_PULL_REQUESTS;
    return [{ environmentId: ownId, pullRequest: own }];
  }, [made, own, ownId, usesWorktrees]);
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
  const markReady = useRpcMutation({
    contract: githubPrStatusRpcContract,
    method: "markReady",
  });
  const markDraft = useRpcMutation({
    contract: githubPrStatusRpcContract,
    method: "markDraft",
  });
  const merge = useRpcMutation({
    contract: githubPrStatusRpcContract,
    method: "merge",
  });
  const [mergeMethod, setMergeMethod] = useState(readMergeMethod);
  return {
    isPending: markReady.isPending || markDraft.isPending || merge.isPending,
    mergeMethod,
    markReady: () =>
      runWithToast(
        { loading: "Marking pull request ready", ...UPDATE_FAILURE },
        () => markReady.mutate({ environmentId }),
      ),
    markDraft: () =>
      runWithToast(
        { loading: "Converting pull request to draft", ...UPDATE_FAILURE },
        () => markDraft.mutate({ environmentId }),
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
        () => merge.mutate({ environmentId, method }),
      );
    },
  };
}
