import { MarkdownPreview } from "../../ui/markdown-preview.js";

export function TimelineReasoningDetail({
  text,
  streaming,
}: {
  text: string;
  streaming: boolean;
}) {
  return (
    <div className="max-h-80 overflow-auto ms-1.5 border-l border-border-seam pl-3">
      <MarkdownPreview
        className="text-muted-foreground"
        content={text}
        imagePolicy="alt-text"
        incrementalBlocks={streaming}
        wideBlockLayout="contained"
      />
    </div>
  );
}
