import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import type { Environment } from "@bb/domain";
import { getRelativeHostPath, threadEnvironmentIds } from "@bb/domain";
import { normalizeAbsoluteFilePath } from "@bb/shared-ui/lib/absolute-file-path";
import type { ThreadTimelineLocalFileLink } from "@/components/thread/timeline";
import { environmentQueryOptions } from "@/hooks/queries/environment-queries";
import { selectHosts, useHosts } from "@/hooks/queries/host-queries";
import { useEnvironmentDetailRealtimeSubscriptions } from "@/hooks/useRealtimeSubscription";
import type { AppFilePreviewIntent } from "@/lib/app-navigation-host";
import { environmentUnavailableLabel } from "@/lib/environment-availability";
import { isHostAmbiguous } from "@/lib/environment-workspace-display";
import { isRoutePath } from "@/lib/route-paths";
import { toFileOpenLocation } from "@/lib/thread-local-file-links";
import { formatWorkspaceTag } from "@/lib/workspace-tag";

export interface ThreadWorktree {
  id: string;
  hostId: string;
  path: string | null;
  tag: string;
  unavailableLabel: string | null;
}

interface ThreadWorktreeSource {
  environmentId: string | null;
  workEnvironmentIds: readonly string[];
}

const NO_IDS: readonly string[] = [];
const NO_WORKTREES: readonly ThreadWorktree[] = [];
const WORKTREE_STALE_TIME_MS = 5_000;

function collectEnvironments(
  results: readonly { data: Environment | undefined }[],
): readonly Environment[] {
  return results.flatMap((result) =>
    result.data === undefined ? [] : [result.data],
  );
}

export function useThreadWorktrees(
  thread: ThreadWorktreeSource | undefined,
  options: { enabled: boolean },
): readonly ThreadWorktree[] {
  const environmentId = thread?.environmentId ?? null;
  const workEnvironmentIds = thread?.workEnvironmentIds ?? NO_IDS;
  const environmentIds = useMemo(
    () =>
      environmentId === null || workEnvironmentIds.length > 0
        ? threadEnvironmentIds({ environmentId, workEnvironmentIds })
        : NO_IDS,
    [environmentId, workEnvironmentIds],
  );
  const enabled = options.enabled && environmentIds.length > 0;
  useEnvironmentDetailRealtimeSubscriptions(environmentIds, { enabled });
  const environments = useQueries({
    queries: environmentIds.map((environmentId) => ({
      ...environmentQueryOptions(environmentId),
      enabled,
      staleTime: WORKTREE_STALE_TIME_MS,
    })),
    combine: collectEnvironments,
  });
  const hosts = useHosts({ enabled }).data;
  return useMemo(() => {
    if (environments.length === 0) return NO_WORKTREES;
    const hasMultipleMachines = selectHosts(hosts, "persistent").length > 1;
    return environments.map((environment): ThreadWorktree => {
      const host =
        hosts?.find((candidate) => candidate.id === environment.hostId) ?? null;
      const machineName =
        host !== null &&
        (environment.hostLifecycle !== "active" ||
          isHostAmbiguous(hasMultipleMachines, host.type))
          ? host.name
          : null;
      return {
        id: environment.id,
        hostId: environment.hostId,
        path: environment.path,
        tag: formatWorkspaceTag({
          branchName: environment.branchName,
          id: environment.id,
          machineName,
          name: environment.name,
          path: environment.path,
        }),
        unavailableLabel: environmentUnavailableLabel(environment, host),
      };
    });
  }, [environments, hosts]);
}

export function resolvePickedWorktree(
  worktrees: readonly ThreadWorktree[],
  pickedId: string | null,
): ThreadWorktree | null {
  const usable = worktrees.filter(
    (worktree) => worktree.unavailableLabel === null,
  );
  return (
    usable.find((worktree) => worktree.id === pickedId) ?? usable[0] ?? null
  );
}

export function findWorktreeForPath(
  worktrees: readonly ThreadWorktree[],
  path: string,
): { worktree: ThreadWorktree; relativePath: string } | null {
  let best: { worktree: ThreadWorktree; relativePath: string } | null = null;
  for (const worktree of worktrees) {
    if (worktree.path === null) continue;
    const relativePath = getRelativeHostPath({
      rootPath: worktree.path,
      candidatePath: path,
    });
    if (relativePath === null || relativePath === "") continue;
    if (best === null || relativePath.length < best.relativePath.length) {
      best = { worktree, relativePath };
    }
  }
  return best;
}

export function resolveWorktreeFileLink(
  worktrees: readonly ThreadWorktree[],
  link: ThreadTimelineLocalFileLink,
): AppFilePreviewIntent | null {
  if (worktrees.length === 0 || isRoutePath({ path: link.path })) return null;
  const path = normalizeAbsoluteFilePath({ path: link.path });
  if (!path) return null;
  const location = toFileOpenLocation(link.lineRange);
  const match = findWorktreeForPath(worktrees, path);
  if (match !== null) {
    return {
      target: {
        kind: "workspace",
        environmentId: match.worktree.id,
        path: match.relativePath,
      },
      location,
    };
  }
  const hostIds = new Set(worktrees.map((worktree) => worktree.hostId));
  const [hostId] = hostIds;
  if (hostIds.size !== 1 || hostId === undefined) return null;
  return { target: { kind: "host", hostId, path }, location };
}
