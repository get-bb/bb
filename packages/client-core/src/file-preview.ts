export interface FilePreviewTarget {
  name?: string;
  path: string;
  url: string;
}

interface FilePreviewBase extends FilePreviewTarget {
  kind: "image" | "text" | "unsupported" | "video";
  mimeType: string;
}

interface ImageFilePreview extends FilePreviewBase {
  kind: "image";
}

interface VideoFilePreview extends FilePreviewBase {
  kind: "video";
}

export interface TextFilePreview extends FilePreviewBase {
  kind: "text";
  content: string;
}

export type UnsupportedFilePreviewReason = "binary" | "too-large";

interface UnsupportedFilePreview extends FilePreviewBase {
  kind: "unsupported";
  reason: UnsupportedFilePreviewReason;
  sizeBytes: number;
}

export type FilePreview =
  | ImageFilePreview
  | VideoFilePreview
  | TextFilePreview
  | UnsupportedFilePreview;

export type EnvironmentFilePreviewSource =
  | { kind: "working-tree" }
  | { kind: "head" }
  | { kind: "merge-base"; ref: string };

export type WorkspaceFilePreviewStatusLabel = "deleted";

export interface FilePreviewLineRange {
  endLineNumber: number;
  startLineNumber: number;
}

interface CreateFilePreviewLineRangeArgs {
  endLineNumber: number;
  startLineNumber: number;
}

interface AreFilePreviewLineRangesEqualArgs {
  a: FilePreviewLineRange | null;
  b: FilePreviewLineRange | null;
}

interface GetFilePreviewLineRangeStartArgs {
  lineRange: FilePreviewLineRange | null;
}

export interface WorkspaceFileTabState {
  lineRange: FilePreviewLineRange | null;
  path: string;
  source: EnvironmentFilePreviewSource;
  statusLabel: WorkspaceFilePreviewStatusLabel | null;
}

export interface HostFileTabState {
  lineRange: FilePreviewLineRange | null;
  path: string;
}

export interface ThreadStorageFileTabState {
  lineRange: FilePreviewLineRange | null;
  path: string;
}

export function createFilePreviewLineRange({
  endLineNumber,
  startLineNumber,
}: CreateFilePreviewLineRangeArgs): FilePreviewLineRange | null {
  if (
    !Number.isSafeInteger(startLineNumber) ||
    !Number.isSafeInteger(endLineNumber) ||
    startLineNumber <= 0 ||
    endLineNumber <= 0 ||
    startLineNumber > endLineNumber
  ) {
    return null;
  }

  return {
    endLineNumber,
    startLineNumber,
  };
}

export function areFilePreviewLineRangesEqual({
  a,
  b,
}: AreFilePreviewLineRangesEqualArgs): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return (
    a.startLineNumber === b.startLineNumber &&
    a.endLineNumber === b.endLineNumber
  );
}

export function getFilePreviewLineRangeStart({
  lineRange,
}: GetFilePreviewLineRangeStartArgs): number | null {
  return lineRange?.startLineNumber ?? null;
}

export function areEnvironmentFilePreviewSourcesEqual(
  a: EnvironmentFilePreviewSource,
  b: EnvironmentFilePreviewSource,
): boolean {
  if (a.kind !== b.kind) {
    return false;
  }

  switch (a.kind) {
    case "working-tree":
    case "head":
      return true;
    case "merge-base":
      return b.kind === "merge-base" && a.ref === b.ref;
    default: {
      const exhaustive: never = a;
      return exhaustive;
    }
  }
}

export function getEnvironmentFilePreviewSourceAtRef(
  ref: string | undefined,
): EnvironmentFilePreviewSource {
  if (ref === undefined) return { kind: "working-tree" };
  return ref === "HEAD" ? { kind: "head" } : { kind: "merge-base", ref };
}

export function getEnvironmentFilePreviewSourceRef(
  source: EnvironmentFilePreviewSource,
): string | null {
  switch (source.kind) {
    case "working-tree":
      return null;
    case "head":
      return "HEAD";
    case "merge-base":
      return source.ref;
  }
}
