import {
  locateGitDiffRepoPath,
  type GitFilesResult,
  type GitRepoChanges,
} from "../contract.js";
import type { GitFilesQuery } from "./reads.js";

export const OTHER_REPO_CHANGES_QUERY: GitFilesQuery = {
  target: { type: "uncommitted" },
  ignoreWhitespace: false,
};

export function countOtherRepoChanges(
  files: Extract<GitFilesResult, { outcome: "available" }>,
): GitRepoChanges[] {
  const byRoot = new Map<string, GitRepoChanges["tally"]>();
  for (const entry of files.files) {
    const located = locateGitDiffRepoPath(files.repos, entry.path);
    if (located === null || located.repo.source === "main") continue;
    const tally = byRoot.get(located.repo.rootPath) ?? {
      filesCount: 0,
      insertions: 0,
      deletions: 0,
      lineStatsComplete: !files.truncated,
    };
    byRoot.set(located.repo.rootPath, {
      ...tally,
      filesCount: tally.filesCount + 1,
      insertions: tally.insertions + entry.additions,
      deletions: tally.deletions + entry.deletions,
    });
  }
  return [...byRoot].map(([rootPath, tally]) => ({ rootPath, tally }));
}
