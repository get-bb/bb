import { statSync } from "node:fs";

export class DarwinFolderPickerPathError extends Error {
  readonly code = "folder_picker_unresolved_path" as const;

  constructor(message: string) {
    super(message);
    this.name = "DarwinFolderPickerPathError";
  }
}

function darwinDirectoryExists(candidate: string): boolean {
  try {
    if (statSync(candidate).isDirectory()) {
      return true;
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
  }
  throw new DarwinFolderPickerPathError(
    `Cannot verify selected directory: ${candidate}`,
  );
}

export function normalizeDarwinFolderPickerPath(
  stdout: string,
  directoryExists: (candidate: string) => boolean = darwinDirectoryExists,
): string | null {
  const selectedPath = stdout.trim();
  if (selectedPath === "") {
    return null;
  }

  const withoutTrailingSlash = selectedPath.replace(/\/+$/u, "");
  if (withoutTrailingSlash === "") {
    return "/";
  }
  if (!withoutTrailingSlash.endsWith(":")) {
    return withoutTrailingSlash;
  }

  const literalPath = withoutTrailingSlash;
  const siblingPath = literalPath.slice(0, -1);
  if (directoryExists(literalPath)) {
    return literalPath;
  }
  if (siblingPath.length > 0 && directoryExists(siblingPath)) {
    return siblingPath;
  }
  throw new DarwinFolderPickerPathError(
    `Folder picker path does not exist: ${literalPath}`,
  );
}
