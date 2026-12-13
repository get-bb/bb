import type { RefObject } from "react";
import type { FilePreviewLineRange } from "@bb/client-core";
import type {
  CodeOverflowMode,
  DiffViewMode,
  ExperimentalDiffFullFileContents,
  SourceCodeLineRange,
} from "@get-bb/plugin-sdk";
import type { ParsedGitDiffFile } from "@bb/shared-ui/git-diff/parsing";
import type { DiffPresentation } from "@bb/shared-ui/git-diff/renderers";

export const DEFAULT_CODE_OVERFLOW: CodeOverflowMode = "scroll";
export const DEFAULT_DIFF_VIEW: DiffViewMode = "unified";

interface SourceCodePresentation {
  overflow: CodeOverflowMode;
  highlightedLines: SourceCodeLineRange | null;
}

export interface SourceCodePosition {
  path: string;
  scrollTop: number;
  expandedFileKey: string | null;
  overflow: CodeOverflowMode;
  anchor: { lineNumber: number; offset: number } | null;
  target: FilePreviewLineRange | SourceCodeLineRange | null;
}

export interface BbSourceCodeProps extends SourceCodePresentation {
  content: string;
  path: string;
  cacheKey?: string;
  className?: string;
  scrollToHighlightedLines?: boolean;
  filePreview?: {
    position: RefObject<SourceCodePosition | null>;
    lineRange: FilePreviewLineRange | null;
  };
  onSelectionAddToChat?: (text: string) => void;
}

export interface BbDiffProps extends DiffPresentation {
  file: ParsedGitDiffFile;
  patchText?: string;
  fullFileContents: ExperimentalDiffFullFileContents | null;
  className?: string;
  onSelectionAddToChat?: (text: string) => void;
}
