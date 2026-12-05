import type { FileReadError } from "@bb-box/agents-client/panels";
import type {
  AssetResource,
  ScopedThreadRef,
} from "@bb-box/agents-shared/types";
import {
  isHostPath,
  workspaceRelativeFilePath,
} from "@bb-box/agents-shared/path";

export function resolveFilePreviewPath(
  path: string | null,
  cwd: string,
): string | null {
  if (path === null) return null;
  return path === "." || workspaceRelativeFilePath(path, cwd) === "."
    ? null
    : path;
}

export const isMarkdownPreviewFile = (path: string): boolean =>
  /\.(?:md|mdx)$/i.test(path);

export function filePreviewReadErrorMessage(error: FileReadError): string {
  switch (error.reason) {
    case "folder":
      return "The path is a directory or special file, not a regular file.";
    case "binary":
      return "The file is binary and cannot be displayed as text.";
    case "outside":
      return "The requested path is outside the workspace.";
    case "tooLarge":
    case "missing":
      return "The file could not be accessed or read. It may be missing or inaccessible.";
  }
}

export function shouldShowFileExplorer(input: {
  readonly relativePath: string | null;
  readonly explorerOpen: boolean;
  readonly attachmentOpen: boolean;
}): boolean {
  if (
    input.attachmentOpen ||
    (input.relativePath && isHostPath(input.relativePath))
  ) {
    return false;
  }
  return input.explorerOpen || input.relativePath === null;
}

export function setMarkdownTaskChecked(
  markdown: string,
  markerOffset: number,
  checked: boolean,
): string {
  if (
    markerOffset < 0 ||
    markdown[markerOffset] !== "[" ||
    !/[ xX]/.test(markdown[markerOffset + 1] ?? "") ||
    markdown[markerOffset + 2] !== "]"
  ) {
    return markdown;
  }

  return `${markdown.slice(0, markerOffset + 1)}${checked ? "x" : " "}${markdown.slice(markerOffset + 2)}`;
}

export function workspaceAssetResource(input: {
  readonly kind: "workspace-file" | "media-file";
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly workspaceRoot: string;
  readonly absolutePath: string;
}): AssetResource {
  if (input.draft) {
    return {
      _tag: "draft-workspace-file",
      cwd: input.workspaceRoot,
      path: input.absolutePath,
    };
  }
  return {
    _tag: input.kind,
    threadId: input.threadRef.threadId,
    path: input.absolutePath,
  };
}
