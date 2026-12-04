import { memo } from "react";
import { type PendingApproval } from "../../threadRequests";
import { cn } from "~/lib/utils";

interface ComposerPendingApprovalPanelProps {
  approval: PendingApproval;
  pendingCount: number;
  className?: string;
}

export const ComposerPendingApprovalPanel = memo(
  function ComposerPendingApprovalPanel({
    approval,
    pendingCount,
    className,
  }: ComposerPendingApprovalPanelProps) {
    // do-code: a permission request here is a plugin's question in sentences (stored
    // credentials, an extension or a skill to install, a computer), not a command or a path, so
    // it is drawn as prose that wraps, as an app's access request is.
    const prose = approval.requestKind === "permission";
    const Detail = prose ? "span" : "code";
    const fallbackLabel =
      approval.link !== undefined
        ? "Sign-in"
        : approval.requestKind === "command"
          ? "Command approval"
          : approval.requestKind === "file-read"
            ? "File read approval"
            : approval.requestKind === "permission"
              ? "App permission approval"
              : "File change approval";
    const detailAriaLabel =
      approval.requestKind === "command"
        ? "Command"
        : approval.requestKind === "file-read"
          ? "File to read"
          : approval.requestKind === "permission"
            ? "Permission request"
            : "File change";

    return (
      <span
        aria-label={fallbackLabel}
        className={cn(
          "flex min-w-0 flex-1 flex-col items-start gap-1",
          className,
        )}
        role="group"
      >
        <span className="flex w-full min-w-0 items-center gap-2 text-2xs text-muted-foreground">
          <span className="shrink-0 font-medium text-(--color-text-warning)">
            {fallbackLabel}
          </span>
          {pendingCount > 1 ? (
            <span className="ml-auto shrink-0 tabular-nums">
              1/{pendingCount}
            </span>
          ) : null}
        </span>
        <Detail
          aria-label={detailAriaLabel}
          className={cn(
            "block w-full min-w-0 overflow-auto text-xs text-foreground [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 [&::-webkit-scrollbar]:h-1.5",
            prose
              ? "max-h-20 whitespace-pre-wrap font-sans wrap-break-word"
              : "max-h-40 whitespace-pre-wrap font-mono wrap-anywhere",
          )}
          data-approval-detail="complete"
          tabIndex={0}
        >
          {approval.detail || fallbackLabel}
        </Detail>
      </span>
    );
  },
);
