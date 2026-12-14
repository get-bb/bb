import { experimental_getHostPathComparisonKey as hostPath } from "@get-bb/plugin-sdk";

type ThreadLink = { environmentIds: Set<string>; threadId: string | null };

export function buildThreadLinks(
  paths: readonly string[],
  environments: readonly { id: string; path: string | null }[],
) {
  const links = new Map<string, ThreadLink>();
  const idsByPath = new Map<string, Set<string>>();
  for (const path of paths) {
    const sourcePath = hostPath(path);
    if (sourcePath === null) {
      links.set(path, { environmentIds: new Set(), threadId: null });
      continue;
    }
    let environmentIds = idsByPath.get(sourcePath);
    if (environmentIds === undefined) {
      if (paths.length === 1) {
        environmentIds = new Set(
          environments
            .filter(
              (env) => env.path !== null && hostPath(env.path) === sourcePath,
            )
            .map((env) => env.id),
        );
      } else {
        environmentIds = new Set();
        idsByPath.set(sourcePath, environmentIds);
      }
    }
    links.set(path, {
      environmentIds,
      threadId:
        sourcePath
          .replaceAll("\\", "/")
          .match(
            /\/(?:worktrees|thread-storage)\/(thr_[a-zA-Z0-9]+)(?:-[^/]*)?\//,
          )?.[1] ?? null,
    });
  }
  if (idsByPath.size === 0) return links;
  for (const env of environments) {
    if (env.path === null) continue;
    const key = hostPath(env.path);
    if (key !== null) idsByPath.get(key)?.add(env.id);
  }
  return links;
}

interface LinkedThread {
  id: string;
  environmentId: string | null;
  createdAt: number;
  archivedAt: number | null;
  title: string | null;
  titleFallback: string | null;
}

function groupLinkedThreads(
  links: ReadonlyMap<string, ThreadLink>,
  threads: readonly LinkedThread[],
) {
  const byEnvironment = new Map<string, LinkedThread[]>();
  for (const link of links.values()) {
    for (const id of link.environmentIds) byEnvironment.set(id, []);
  }
  if (byEnvironment.size === 0) return byEnvironment;
  for (const thread of threads) {
    if (thread.environmentId !== null) {
      byEnvironment.get(thread.environmentId)?.push(thread);
    }
  }
  return byEnvironment;
}

export function createLinkedThreadLookup(
  links: ReadonlyMap<string, ThreadLink>,
  threads: readonly LinkedThread[],
  byId: ReadonlyMap<string, LinkedThread>,
) {
  const byEnvironment =
    links.size > 1 ? groupLinkedThreads(links, threads) : null;
  return (path: string) => {
    const link = links.get(path)!;
    let result: LinkedThread[] = [];
    if (byEnvironment !== null) {
      for (const id of link.environmentIds) {
        for (const thread of byEnvironment.get(id) ?? []) result.push(thread);
      }
    } else if (link.environmentIds.size > 0) {
      result = threads.filter(
        (thread) =>
          thread.environmentId !== null &&
          link.environmentIds.has(thread.environmentId),
      );
    }
    const direct = link.threadId === null ? undefined : byId.get(link.threadId);
    if (
      direct &&
      (direct.environmentId === null ||
        !link.environmentIds.has(direct.environmentId))
    ) {
      result.push(direct);
    }
    return result
      .sort(
        (a, b) =>
          b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      )
      .map((thread) => ({
        threadId: thread.id,
        title: thread.title ?? thread.titleFallback ?? thread.id,
        archived: thread.archivedAt !== null,
      }));
  };
}
