import {
  experimental_useEnvironment as useEnvironment,
  experimental_useThread as useThread,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { useGitRepoCount, useGitStatus } from "../queries.js";

const NO_WORK_ENVIRONMENTS: readonly string[] = [];

export function useDiffTabVisible({
  threadId,
  environment,
}: ExperimentalThreadTabProps): boolean {
  const workEnvironmentIds =
    useThread(environment === null ? threadId : "").thread
      ?.workEnvironmentIds ?? NO_WORK_ENVIRONMENTS;
  const onlyWorktreeId =
    environment === null && workEnvironmentIds.length === 1
      ? (workEnvironmentIds[0] ?? null)
      : null;
  const onlyWorktree = useEnvironment(onlyWorktreeId ?? "").environment;
  const readEnvironmentId =
    environment?.id ??
    (onlyWorktree?.unavailableLabel === null ? onlyWorktree.id : null);
  const status = useGitStatus(readEnvironmentId);
  const notApplicable = status.result?.outcome === "not_applicable";
  const repoCount = useGitRepoCount(readEnvironmentId, notApplicable);
  if (environment === null && workEnvironmentIds.length === 0) return false;
  return !notApplicable || (repoCount ?? 0) > 0;
}
