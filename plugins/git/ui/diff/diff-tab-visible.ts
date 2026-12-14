import type { ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import { useThreadWorktreeIds } from "../worktrees.js";
import { useGitRepoCount, useGitStatus } from "../queries.js";

export function useDiffTabVisible({
  threadId,
  environment,
}: ExperimentalThreadTabProps): boolean {
  const workEnvironmentIds = useThreadWorktreeIds(threadId, true);
  const worktreeCount = workEnvironmentIds.filter(
    (id) => id !== environment?.id,
  ).length;
  const status = useGitStatus(environment?.id ?? null);
  const notApplicable = status.result?.outcome === "not_applicable";
  const repoCount = useGitRepoCount(environment?.id ?? null, notApplicable);
  if (environment === null) return worktreeCount > 0;
  return worktreeCount > 0 || !notApplicable || (repoCount ?? 0) > 0;
}
