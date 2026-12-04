import type { ReactNode } from "react";

import { Link } from "@astryxdesign/core/Link";

export function ThreadStatusLine(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly actionLabel: string;
  readonly actionDisabled?: boolean;
  readonly onAction: () => void;
  // Set when the label reads the clock, so the line updates as time passes.
  readonly clockMinute?: string;
}) {
  return (
    <div
      data-chat-thread-status-line="true"
      className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) items-center gap-1.5 px-1 pb-2 text-muted-foreground text-xs [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {props.icon}
      {/* do-code: the action stands apart by space alone, no dot between. */}
      <span className="me-1 min-w-0 truncate">{props.label}</span>
      <Link
        color="secondary"
        size="sm"
        isDisabled={props.actionDisabled ?? false}
        onClick={props.onAction}
      >
        {props.actionLabel}
      </Link>
    </div>
  );
}
