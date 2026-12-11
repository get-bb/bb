import { createHash } from "node:crypto";
import { getRelativeHostPathSegments } from "@bb/domain";
import type { HostDaemonSkillTreeFile } from "./session.js";

export const MAX_SKILL_TREE_FILES = 10_000;
export const MAX_SKILL_TREE_DEPTH = 24;

export function isSkillTreeFilePath(filePath: string): boolean {
  const segments = getRelativeHostPathSegments(filePath);
  return segments !== null && segments.length <= MAX_SKILL_TREE_DEPTH + 1;
}

function compareStringsByCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function hashSkillTreeFiles(
  files: readonly HostDaemonSkillTreeFile[],
): string {
  const hash = createHash("sha256");
  hash.update("bb-skill-tree-v2");
  for (const file of [...files].sort((left, right) =>
    compareStringsByCodePoint(left.path, right.path),
  )) {
    hash.update("\0file\0");
    hash.update(file.path);
    hash.update("\0");
    hash.update(file.mode.toString(8));
    hash.update("\0");
    hash.update(String(file.sizeBytes));
    hash.update("\0");
    hash.update(file.sha256);
  }
  return hash.digest("hex");
}
