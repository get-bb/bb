import type { ThreadContextRecord } from "@bb-box/agents-shared/types";
import { Link } from "@tanstack/react-router";
import { MessagesSquareIcon } from "~/lib/icons";

import { useThreadShell } from "~/state/entities";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ChipTooltip } from "./contextChipParts";

/**
 * A thread's chip, in a sent message and in the prompt editor. Its tooltip is a ChipTooltip,
 * drawn under <body>: Astryx's Tooltip draws its layer where it is rendered, which in the
 * editor is ProseMirror's DOM; ProseMirror removed the layer, and React's removing it again
 * when the message was sent threw.
 */
export function ThreadContextChip(props: {
  record: Pick<ThreadContextRecord, "threadId" | "title">;
  copyMarkdown?: string;
}) {
  const { threadId } = props.record;
  const shell = useThreadShell({ threadId });
  const title = shell?.title?.trim() || props.record.title;
  return (
    <ChipTooltip content={shell ? "Open thread" : "Thread no longer available"}>
      <ContextChip
        kind="thread"
        render={<Link to="/$threadId" params={{ threadId }} />}
        aria-label={`Thread, ${title}`}
        data-markdown-copy={props.copyMarkdown}
        className="no-underline"
      >
        <MessagesSquareIcon />
        <ContextChipLabel>{title}</ContextChipLabel>
      </ContextChip>
    </ChipTooltip>
  );
}
