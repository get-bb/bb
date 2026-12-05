import type { PullRequest } from "../contract";

export interface PullRequestListLine<Entry> {
  entry: Entry;
  depth: number;
  chainSize: number;
  startsChain: boolean;
}

function repositoryOf(pullRequest: PullRequest): string {
  return pullRequest.url.replace(/\/pull\/\d+.*$/u, "");
}

function branchKey(pullRequest: PullRequest, branch: string): string {
  return `${repositoryOf(pullRequest)}\n${branch}`;
}

export function listPullRequestLines<
  Entry extends { pullRequest: PullRequest },
>(entries: readonly Entry[]): PullRequestListLine<Entry>[] {
  const byNumber = [...entries].sort(
    (left, right) => left.pullRequest.number - right.pullRequest.number,
  );
  const byHead = new Map<string, Entry | null>();
  for (const entry of byNumber) {
    const key = branchKey(entry.pullRequest, entry.pullRequest.headRefName);
    byHead.set(key, byHead.has(key) ? null : entry);
  }
  const parentOf = (entry: Entry): Entry | null => {
    const parent = byHead.get(
      branchKey(entry.pullRequest, entry.pullRequest.baseRefName),
    );
    return parent == null || parent === entry ? null : parent;
  };
  const children = new Map<Entry, Entry[]>();
  for (const entry of byNumber) {
    const parent = parentOf(entry);
    if (parent === null) continue;
    children.set(parent, [...(children.get(parent) ?? []), entry]);
  }
  const placed = new Set<Entry>();
  const lines: PullRequestListLine<Entry>[] = [];
  const place = (root: Entry) => {
    const chain: { entry: Entry; depth: number }[] = [];
    const pending = [{ entry: root, depth: 0 }];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (placed.has(next.entry)) continue;
      placed.add(next.entry);
      chain.push(next);
      for (const child of [...(children.get(next.entry) ?? [])].reverse()) {
        pending.push({ entry: child, depth: next.depth + 1 });
      }
    }
    chain.forEach((line, index) =>
      lines.push({
        ...line,
        chainSize: chain.length,
        startsChain: index === 0 && chain.length > 1,
      }),
    );
  };
  for (const entry of byNumber) if (parentOf(entry) === null) place(entry);
  for (const entry of byNumber) place(entry);
  return lines;
}
