import { access } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

const MAX_FILENAME_BYTES = 255;

export function filenameWithSuffix(
  asciiFilename: string,
  asciiSuffix: string,
): string {
  const extension = extname(asciiFilename);
  const stem = asciiFilename.slice(0, asciiFilename.length - extension.length);
  const available = MAX_FILENAME_BYTES - asciiSuffix.length;
  const keptExtension = extension.length < available ? extension : "";
  return `${stem.slice(0, available - keptExtension.length)}${asciiSuffix}${keptExtension}`;
}

interface ResolveContainedPathArgs {
  rootPath: string;
  candidatePath: string;
}

export function resolveContainedPath(
  args: ResolveContainedPathArgs,
): string | null {
  const resolvedRootPath = resolve(args.rootPath);
  const resolvedCandidatePath = resolve(args.candidatePath);
  const relativePath = relative(resolvedRootPath, resolvedCandidatePath);

  if (relativePath === "") {
    return null;
  }

  if (!isPathWithinDirectory(resolvedRootPath, resolvedCandidatePath)) {
    return null;
  }

  return resolvedCandidatePath;
}

export function isPathWithinDirectory(
  directoryPath: string,
  candidatePath: string,
): boolean {
  const relativePath = relative(directoryPath, candidatePath);
  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${sep}`) &&
      !isAbsolute(relativePath))
  );
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}
