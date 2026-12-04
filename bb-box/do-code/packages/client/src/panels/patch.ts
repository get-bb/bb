// The little that is read out of a unified patch: which files it touches and how many lines
// each gained and lost, as the web app's diff panel lists them.
export type PatchFile = {
  path: string;
  previousPath: string | null;
  additions: number;
  deletions: number;
};

const unquote = (path: string) =>
  path.startsWith('"') ? path.slice(1, -1) : path;

export function filesOfPatch(patch: string): PatchFile[] {
  const files: PatchFile[] = [];
  let file: PatchFile | undefined;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const names =
        / a\/(.+) b\/(.+)$/.exec(line) ??
        / "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(line);
      file = {
        path: unquote(names?.[2] ?? ""),
        previousPath: null,
        additions: 0,
        deletions: 0,
      };
      files.push(file);
      inHunk = false;
    } else if (file === undefined) {
      continue;
    } else if (line.startsWith("@@")) {
      inHunk = true;
    } else if (!inHunk) {
      if (line.startsWith("rename from "))
        file.previousPath = unquote(line.slice(12));
      else if (line.startsWith("rename to "))
        file.path = unquote(line.slice(10));
      else if (line.startsWith("+++ b/")) file.path = unquote(line.slice(6));
    } else if (line.startsWith("+")) {
      file.additions++;
    } else if (line.startsWith("-")) {
      file.deletions++;
    }
  }
  return files.filter((one) => one.path !== "");
}

/** A short name for a patch's content, the same for the same patch. */
export function hashOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at++)
    hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0;
  return `${hash.toString(16)}-${text.length}`;
}
