import type { ThreadListEntry } from "@bb/domain";
import { isSidebarProjectThread } from "./sidebar-project-thread.js";

export interface ProjectThreadNode {
  thread: ThreadListEntry;
  children: ProjectThreadItem[];
  depth: number;
}

export type ProjectThreadItem = { kind: "thread"; node: ProjectThreadNode };

export type ThreadComparator = (
  left: ThreadListEntry,
  right: ThreadListEntry,
) => number;

function getNodeAndDescendantThreads(
  node: ProjectThreadNode,
): ThreadListEntry[] {
  return [node.thread, ...getProjectThreadItemDescendants(node.children)];
}

export function getProjectThreadItemDescendants(
  items: readonly ProjectThreadItem[],
): ThreadListEntry[] {
  return items.flatMap((item) => getNodeAndDescendantThreads(item.node));
}

function buildThreadItem(node: ProjectThreadNode): ProjectThreadItem {
  return { kind: "thread", node };
}

function buildSortedItems(
  nodes: ProjectThreadNode[],
  compareThreads: ThreadComparator,
): ProjectThreadItem[] {
  nodes.sort((left, right) => compareThreads(left.thread, right.thread));
  return nodes.map(buildThreadItem);
}

function isRootThread(
  thread: ThreadListEntry,
  projectThreadIds: ReadonlySet<string>,
): boolean {
  return (
    thread.parentThreadId === null ||
    !projectThreadIds.has(thread.parentThreadId)
  );
}

export function buildChronologicalThreadList(
  allThreads: readonly ThreadListEntry[],
  compareThreads: ThreadComparator,
): ProjectThreadItem[] {
  const projectThreads = allThreads.filter(isSidebarProjectThread);
  const projectThreadIds = new Set(projectThreads.map((thread) => thread.id));
  const childrenByParentId = new Map<string, ThreadListEntry[]>();

  for (const thread of projectThreads) {
    if (thread.parentThreadId === null) continue;
    if (!projectThreadIds.has(thread.parentThreadId)) continue;

    const children = childrenByParentId.get(thread.parentThreadId);
    if (children) {
      children.push(thread);
    } else {
      childrenByParentId.set(thread.parentThreadId, [thread]);
    }
  }

  const visitedThreadIds = new Set<string>();

  function buildThreadNode(
    thread: ThreadListEntry,
    depth: number,
  ): ProjectThreadNode {
    visitedThreadIds.add(thread.id);
    const childNodes: ProjectThreadNode[] = [];
    for (const child of childrenByParentId.get(thread.id) ?? []) {
      if (visitedThreadIds.has(child.id)) continue;
      childNodes.push(buildThreadNode(child, depth + 1));
    }
    return {
      thread,
      children: buildSortedItems(childNodes, compareThreads),
      depth,
    };
  }

  const rootNodes: ProjectThreadNode[] = [];
  for (const thread of projectThreads) {
    if (!isRootThread(thread, projectThreadIds)) continue;
    if (visitedThreadIds.has(thread.id)) continue;
    rootNodes.push(buildThreadNode(thread, 0));
  }

  for (const thread of projectThreads) {
    if (visitedThreadIds.has(thread.id)) continue;
    rootNodes.push(buildThreadNode(thread, 0));
  }

  return buildSortedItems(rootNodes, compareThreads);
}
