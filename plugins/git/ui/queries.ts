import { useSettings } from "@get-bb/plugin/ui";
import { Environments, type Live } from "@get-bb/plugin";
import {
  useObserve,
  useObserveKeys,
  useRefresh,
  useService,
} from "@get-bb/plugin/app";
import { useCallback, useEffect, useState } from "react";
import { useDebounceValue } from "usehooks-ts";
import {
  createGitStatusHook,
  createGitWorkspacesHook,
  type GitStatusKeyedQuery,
} from "../status-state.js";
import { GitService } from "../rpc-contract.js";
import {
  GIT_SHOW_CHANGES_SETTING,
  GIT_SHOW_COMMIT_BUTTON_SETTING,
  type WorkspaceDiffTarget,
} from "../contract.js";

const NO_KEYS: readonly string[] = [];

const useGitStatusQuery: GitStatusKeyedQuery = ({ keys, enabled }) => {
  const { status } = useService(GitService);
  const { data, error, loading } = useObserveKeys(
    status,
    enabled ? keys : NO_KEYS,
  );
  const { refresh } = useRefresh(status({ keys }));
  const refetchKeys = useCallback(
    (keys: readonly string[]) => refresh(status({ keys: [...keys] })),
    [refresh, status],
  );
  return { data, error, isLoading: loading, refetchKeys };
};

export const useGitStatus = createGitStatusHook(useGitStatusQuery);

export const useGitWorkspaces = createGitWorkspacesHook(useGitStatusQuery);

export function useGitStatusRows(environmentIds: readonly string[]) {
  return useGitStatusQuery({
    keys: [...environmentIds],
    enabled: environmentIds.length > 0,
  }).data;
}

export function useGitOtherRepoChanges(environmentIds: readonly string[]) {
  return useObserveKeys(useService(GitService).otherRepoChanges, environmentIds)
    .data;
}

export function useShowGitChanges(): boolean {
  return useSettings().values?.[GIT_SHOW_CHANGES_SETTING] === true;
}

export function useShowCommitButton(): boolean {
  return useSettings().values?.[GIT_SHOW_COMMIT_BUTTON_SETTING] === true;
}

export interface GitEnvironmentDetails {
  path: string;
  hostId: string;
}

export function useEnvironmentDetails(
  environmentId: string,
): GitEnvironmentDetails | null {
  const environments = useService(Environments);
  const current = useObserve(
    environmentId ? environments.observe(environmentId) : undefined,
  )?.data;
  return current?.path == null
    ? null
    : { path: current.path, hostId: current.hostId };
}

export function useGitRead<T>(read: Live<T> | undefined): {
  data: T | undefined;
  error: Error | null;
  isLoading: boolean;
  isFetching: boolean;
} {
  const current = useObserve(read);
  const { refreshing } = useRefresh(read);
  const isReading =
    read !== undefined && (refreshing || current?.status === "loading");
  const [settled, setSettled] = useState<typeof current>(undefined);
  useEffect(() => {
    if (isReading) return;
    const timer = setTimeout(() => setSettled(current), 0);
    return () => {
      clearTimeout(timer);
      setSettled(undefined);
    };
  }, [current, isReading]);
  return {
    data: current && "data" in current ? current.data : undefined,
    error: current?.status === "error" ? current.error : null,
    isLoading: current?.status === "loading",
    isFetching: isReading || current !== settled,
  };
}

export function useGitRepos(environmentId: string | null, enabled = true) {
  const { repos } = useService(GitService);
  return useGitRead(
    enabled && environmentId !== null ? repos(environmentId) : undefined,
  ).data?.repos;
}

export function useGitRepoCount(
  environmentId: string | null,
  enabled: boolean,
): number | undefined {
  return useGitRepos(environmentId, enabled)?.length;
}

export function useGitViewed(args: {
  environmentId: string | null;
  target: WorkspaceDiffTarget | undefined;
  paths: readonly string[];
  enabled: boolean;
}) {
  const { environmentId, target, paths, enabled } = args;
  const { viewed } = useService(GitService);
  return useGitRead(
    enabled && environmentId !== null && target !== undefined
      ? viewed(environmentId, { target, paths: [...paths].sort() })
      : undefined,
  );
}

const BRANCH_SEARCH_DEBOUNCE_MS = 120;

export function useGitBranches(args: {
  environmentId: string | null;
  query: string;
  selectedBranch: string | undefined;
  enabled: boolean;
}) {
  const [trimmed] = useDebounceValue(
    args.query.trim(),
    BRANCH_SEARCH_DEBOUNCE_MS,
  );
  const git = useService(GitService);
  const branches = useGitRead(
    args.enabled && args.environmentId !== null
      ? git.branches(args.environmentId, {
          ...(trimmed === "" ? {} : { query: trimmed }),
          ...(args.selectedBranch === undefined
            ? {}
            : { selectedBranch: args.selectedBranch }),
        })
      : undefined,
  );
  const scope = `${args.environmentId ?? ""}\0${args.selectedBranch ?? ""}`;
  const [lastLoaded, setLastLoaded] = useState<{
    scope: string;
    data: NonNullable<typeof branches.data>;
  } | null>(null);
  if (branches.data !== undefined && lastLoaded?.data !== branches.data) {
    setLastLoaded({ scope, data: branches.data });
  }
  const data =
    branches.data ??
    (lastLoaded?.scope === scope ? lastLoaded.data : undefined);
  return { ...branches, data };
}
