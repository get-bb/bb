import type { ThreadTabProps } from "@get-bb/plugin/experimental-ui";
import { useThreadWorktreeIds } from "../worktrees.js";
import { useGitRepoCount, useGitStatus } from "../queries.js";

export function useDiffTabVisible({
  threadId,
  environment,
}: ThreadTabProps): boolean {
  const worktreeCount = useThreadWorktreeIds(
    threadId,
    environment === null,
  ).length;
  const status = useGitStatus(environment?.id ?? null);
  const notApplicable = status.result?.outcome === "not_applicable";
  const repoCount = useGitRepoCount(environment?.id ?? null, notApplicable);
  if (environment === null) return worktreeCount > 0;
  return !notApplicable || (repoCount ?? 0) > 0;
}
