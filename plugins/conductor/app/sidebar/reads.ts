import { useObserveKeys, useOptionalService } from "@get-bb/plugin/app";
import { Git } from "@get-bb/plugins/git";
import {
  PullRequestStatus,
  type PullRequest,
} from "@get-bb/plugins/github-pr-status";

const MAX_KEYS = 200;

export interface WorkspaceChanges {
  insertions: number;
  deletions: number;
  branch: string | null;
}

export interface WorkspacePullRequest {
  number: number;
  title: string;
  url: string;
  state: PullRequest["state"];
  needsAttention: boolean;
}

const ATTENTION_STATES = new Set<PullRequest["attention"]>([
  "checks_failed",
  "changes_requested",
  "conflicts",
]);

export function useWorkspaceChanges(
  environmentIds: readonly string[],
): ReadonlyMap<string, WorkspaceChanges> {
  const keys = environmentIds.slice(0, MAX_KEYS);
  const { data } = useObserveKeys(useOptionalService(Git)?.status, keys);
  const rows = new Map<string, WorkspaceChanges>();
  for (const [environmentId, row] of Object.entries(data)) {
    if (row.outcome !== "available") continue;
    rows.set(environmentId, {
      insertions: row.workspace.allChanges.insertions,
      deletions: row.workspace.allChanges.deletions,
      branch: row.workspace.branch.currentBranch,
    });
  }
  return rows;
}

export function useWorkspacePullRequests(
  environmentIds: readonly string[],
): ReadonlyMap<string, WorkspacePullRequest> {
  const keys = environmentIds.slice(0, MAX_KEYS);
  const { data } = useObserveKeys(
    useOptionalService(PullRequestStatus)?.pullRequests,
    keys,
  );
  const rows = new Map<string, WorkspacePullRequest>();
  for (const [environmentId, row] of Object.entries(data)) {
    if (row.outcome !== "available") continue;
    const pullRequest = row.pullRequest;
    rows.set(environmentId, {
      number: pullRequest.number,
      title: pullRequest.title,
      url: pullRequest.url,
      state: pullRequest.state,
      needsAttention: ATTENTION_STATES.has(pullRequest.attention),
    });
  }
  return rows;
}
