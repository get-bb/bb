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
      environmentIds = new Set();
      idsByPath.set(sourcePath, environmentIds);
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

export function indexLinkedThreads(threads: ReadonlyMap<string, LinkedThread>) {
  const byEnvironment = new Map<string, LinkedThread[]>();
  for (const thread of threads.values()) {
    if (thread.environmentId === null) continue;
    const group = byEnvironment.get(thread.environmentId);
    if (group === undefined) byEnvironment.set(thread.environmentId, [thread]);
    else group.push(thread);
  }
  return (link: ThreadLink) => {
    const result: LinkedThread[] = [];
    for (const id of link.environmentIds) {
      for (const thread of byEnvironment.get(id) ?? []) result.push(thread);
    }
    const direct =
      link.threadId === null ? undefined : threads.get(link.threadId);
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
