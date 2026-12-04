import { MarkdownPreview } from "../../ui/markdown-preview.js";

export function TimelineReasoningDetail({
  text,
  streaming,
}: {
  text: string;
  streaming: boolean;
}) {
  return (
    <div className="max-h-80 overflow-auto break-words ms-1.5 border-l border-border-seam pl-3 text-sm leading-relaxed text-muted-foreground">
      <MarkdownPreview
        content={text}
        imagePolicy="alt-text"
        incrementalBlocks={streaming}
        tableLayout="contained"
      />
    </div>
  );
}
