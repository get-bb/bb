import {
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import type { AppContext, environments } from "@get-bb/plugin-sdk/next";
import { createContextHook, useObserve } from "@get-bb/plugin-sdk/next/react";
import { useDebounceValue } from "usehooks-ts";
import {
  createGitStatusHook,
  createGitWorkspacesHook,
  type GitStatusKeyedQuery,
} from "../status-state.js";
import { gitRpcContract } from "../rpc-contract.js";
import {
  GIT_SHOW_CHANGES_SETTING,
  GIT_SHOW_COMMIT_BUTTON_SETTING,
  type WorkspaceDiffTarget,
} from "../contract.js";

const useGitStatusQuery: GitStatusKeyedQuery = (args) =>
  useRpcKeyedQuery({ contract: gitRpcContract, method: "status", ...args });

export const useGitStatus = createGitStatusHook(useGitStatusQuery);

export const useGitWorkspaces = createGitWorkspacesHook(useGitStatusQuery);

export function useGitStatusRows(environmentIds: readonly string[]) {
  return useGitStatusQuery({
    keys: [...environmentIds],
    enabled: environmentIds.length > 0,
  }).data;
}

export function useGitOtherRepoChanges(environmentIds: readonly string[]) {
  return useRpcKeyedQuery({
    contract: gitRpcContract,
    method: "otherRepoChanges",
    keys: environmentIds,
    enabled: environmentIds.length > 0,
  }).data;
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

const useWorkspace = createContextHook<{
  contextType: AppContext<{ environments: typeof environments }>;
}>();

export function useEnvironmentDetails(
  environmentId: string,
): GitEnvironmentDetails | null {
  const ctx = useWorkspace();
  const current = useObserve(
    environmentId ? ctx.environments.byId(environmentId).observe() : undefined,
  )?.data;
  return current?.path == null
    ? null
    : { path: current.path, hostId: current.hostId };
}

export function useGitRepos(environmentId: string | null, enabled = true) {
  const query = useRpcQuery({
    contract: gitRpcContract,
    method: "repos",
    input: { environmentId: environmentId ?? "" },
    enabled: enabled && environmentId !== null,
  });
  return query.data?.repos;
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
  return useRpcQuery({
    contract: gitRpcContract,
    method: "viewed",
    input: {
      environmentId: args.environmentId ?? "",
      target: args.target ?? { type: "uncommitted" },
      paths: [...args.paths].sort(),
    },
    enabled:
      args.enabled && args.environmentId !== null && args.target !== undefined,
  });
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
  const branches = useRpcQuery({
    contract: gitRpcContract,
    method: "branches",
    input: {
      environmentId: args.environmentId ?? "",
      ...(trimmed === "" ? {} : { query: trimmed }),
      ...(args.selectedBranch === undefined
        ? {}
        : { selectedBranch: args.selectedBranch }),
    },
    enabled: args.enabled && args.environmentId !== null,
  });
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

export function useFetchRemoteBranches() {
  return useRpcMutation({
    contract: gitRpcContract,
    method: "fetchRemoteBranches",
  });
}

export function useSetMergeBase() {
  return useRpcMutation({
    contract: gitRpcContract,
    method: "setMergeBase",
  });
}
