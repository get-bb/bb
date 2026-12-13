import { createContext, createRef } from "react";
import type { SourceCodePosition } from "@/components/code/code-rendering";

export function createFilePreviewScrollPosition() {
  return { scrollTop: 0, source: createRef<SourceCodePosition>() };
}

export type FilePreviewScrollPosition = ReturnType<
  typeof createFilePreviewScrollPosition
>;

export const FilePreviewScrollPositionContext =
  createContext<FilePreviewScrollPosition | null>(null);
