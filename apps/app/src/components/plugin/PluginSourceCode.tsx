import { useMemo } from "react";
import type { SourceCodeProps } from "@get-bb/plugin-sdk";
import { SourceCodeHost } from "@/components/code/SourceCodeHost";
import { useSelectionAddToChat } from "@/components/text-selection/SelectionAddToChatContext";

export function PluginSourceCode({
  content,
  path,
  overflow,
  highlightedLines,
  className,
}: SourceCodeProps) {
  const onSelectionAddToChat = useSelectionAddToChat();
  const start = highlightedLines?.start;
  const end = highlightedLines?.end;
  const range = useMemo(
    () => (start === undefined || end === undefined ? null : { start, end }),
    [start, end],
  );
  return (
    <SourceCodeHost
      content={content}
      path={path}
      overflow={overflow}
      highlightedLines={range}
      scrollToHighlightedLines={range !== null}
      className={className}
      onSelectionAddToChat={onSelectionAddToChat}
    />
  );
}
