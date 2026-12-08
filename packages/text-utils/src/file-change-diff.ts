export type FileChangeAction = "created" | "deleted" | "renamed" | "edited";

export interface FileChangeDiffStats {
  added: number;
  removed: number;
}

export interface FileChangeDiffInput {
  path: string;
  kind?: string | null;
  movePath?: string | null;
  diff?: string | null;
  diffStats?: FileChangeDiffStats;
}

function normalizeFileChangeKind(kind: string | null | undefined): string {
  return (kind ?? "").toLowerCase().replaceAll(/[^a-z0-9]/gu, "");
}

export function isPatchMetadataLine(line: string): boolean {
  const normalizedLine = line.trimEnd();
  return (
    normalizedLine.startsWith("diff --git ") ||
    normalizedLine.startsWith("index ") ||
    normalizedLine.startsWith("new file mode ") ||
    normalizedLine.startsWith("deleted file mode ") ||
    normalizedLine.startsWith("similarity index ") ||
    normalizedLine.startsWith("rename from ") ||
    normalizedLine.startsWith("rename to ") ||
    normalizedLine.startsWith("--- ") ||
    normalizedLine.startsWith("+++ ") ||
    normalizedLine.startsWith("@@") ||
    normalizedLine === "\\ No newline at end of file"
  );
}

function splitDiffLines(diff: string): string[] {
  const lines = diff.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}

function isChangedLine(line: string): boolean {
  return line.startsWith("+") || line.startsWith("-");
}

function hasSubstantiveDiff(change: FileChangeDiffInput): boolean {
  const diff = change.diff;
  if (!diff) {
    return (
      (change.diffStats?.added ?? 0) + (change.diffStats?.removed ?? 0) > 0
    );
  }
  return splitDiffLines(diff).some(
    (line) => !isPatchMetadataLine(line) && isChangedLine(line),
  );
}

export function getFileChangeAction(
  change: FileChangeDiffInput,
): FileChangeAction {
  if (change.movePath) {
    return hasSubstantiveDiff(change) ? "edited" : "renamed";
  }

  const kind = normalizeFileChangeKind(change.kind);
  if (kind.includes("add") || kind.includes("create")) return "created";
  if (kind.includes("delete") || kind.includes("remove")) return "deleted";
  return "edited";
}

function isWholeFileChange(change: FileChangeDiffInput): boolean {
  const action = getFileChangeAction(change);
  return action === "created" || action === "deleted";
}

export function isPlainFileContentDiff(change: FileChangeDiffInput): boolean {
  return (
    !!change.diff &&
    isWholeFileChange(change) &&
    !isPatchMetadataLine(splitDiffLines(change.diff)[0] ?? "")
  );
}

export function getFileChangeDiffLines(change: FileChangeDiffInput): string[] {
  if (!change.diff) {
    return [];
  }
  const lines = splitDiffLines(change.diff);
  const prefix = getFileChangeAction(change) === "created" ? "+" : "-";
  if (isPlainFileContentDiff(change)) {
    return lines.map((line) => `${prefix}${line}`);
  }
  const bodyLines = lines.filter((line) => !isPatchMetadataLine(line));
  if (isWholeFileChange(change) && !bodyLines.some(isChangedLine)) {
    return bodyLines.map((line) => `${prefix}${line}`);
  }
  return bodyLines;
}

export function getFileChangeDiffStats(
  change: FileChangeDiffInput,
): FileChangeDiffStats {
  let added = 0;
  let removed = 0;
  for (const line of getFileChangeDiffLines(change)) {
    if (line.startsWith("+")) {
      added += 1;
    } else if (line.startsWith("-")) {
      removed += 1;
    }
  }
  return { added, removed };
}
