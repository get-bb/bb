import fs from "node:fs/promises";
import path from "node:path";

export async function canonicalizePath(inputPath: string): Promise<string> {
  try {
    return await fs.realpath(inputPath);
  } catch {
    return inputPath;
  }
}

function trimOutput(value: string): string {
  return value.trim().replace(/\n+$/u, "");
}

export async function resolveGitDirectory(
  cwd: string,
): Promise<string | undefined> {
  const dotGitPath = path.join(cwd, ".git");
  try {
    const dotGitStat = await fs.lstat(dotGitPath);
    if (dotGitStat.isDirectory()) {
      return await canonicalizePath(dotGitPath);
    }
    if (!dotGitStat.isFile()) {
      return undefined;
    }
    const dotGitContents = await fs.readFile(dotGitPath, "utf8");
    const firstLine = dotGitContents.split("\n")[0]?.trim() ?? "";
    if (!firstLine.startsWith("gitdir:")) {
      return undefined;
    }
    const relativeGitDir = firstLine.slice("gitdir:".length).trim();
    if (relativeGitDir.length === 0) {
      return undefined;
    }
    return await canonicalizePath(path.resolve(cwd, relativeGitDir));
  } catch {
    return undefined;
  }
}

export async function resolveGitCommonDirectory(
  gitDirPath: string,
): Promise<string> {
  try {
    const relativeCommonDirPath = trimOutput(
      await fs.readFile(path.join(gitDirPath, "commondir"), "utf8"),
    );
    if (relativeCommonDirPath.length === 0) {
      return gitDirPath;
    }
    return await canonicalizePath(
      path.resolve(gitDirPath, relativeCommonDirPath),
    );
  } catch {
    return gitDirPath;
  }
}
