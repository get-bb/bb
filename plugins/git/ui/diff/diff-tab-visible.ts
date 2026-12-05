import {
  experimental_useThread as useThread,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { useGitRepoCount, useGitStatus } from "../queries.js";

export function useDiffTabVisible({
  threadId,
  environment,
}: ExperimentalThreadTabProps): boolean {
  const worktreeCount =
    useThread(environment === null ? threadId : "").thread?.workEnvironmentIds
      .length ?? 0;
  const status = useGitStatus(environment?.id ?? null);
  const notApplicable = status.result?.outcome === "not_applicable";
  const repoCount = useGitRepoCount(environment?.id ?? null, notApplicable);
  if (environment === null) return worktreeCount > 0;
  return !notApplicable || (repoCount ?? 0) > 0;
}
