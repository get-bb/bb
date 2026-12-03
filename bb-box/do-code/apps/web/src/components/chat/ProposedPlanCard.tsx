import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "@do-code/shared/proposedPlanText";
import { memo, useState } from "react";
import { findRevealRef } from "./markdownFindContext";
import { type ScopedThreadRef } from "@do-code/shared/types";
import {
  buildCollapsedProposedPlanPreviewMarkdown,
  buildProposedPlanMarkdownFilename,
  normalizePlanMarkdownForExport,
} from "../../proposedPlan";
import ChatMarkdown from "../ChatMarkdown";
import { EllipsisIcon } from "~/lib/icons";
import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Token } from "@astryxdesign/core/Token";
import { cn } from "~/lib/utils";
import { stackedThreadToast, toastManager } from "~/toasts";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { saveMade } from "~/lib/saveMade";

export const ProposedPlanCard = memo(function ProposedPlanCard({
  planMarkdown,
  threadRef,
  cwd,
  workspaceRoot,
  findActive = false,
}: {
  planMarkdown: string;
  threadRef?: ScopedThreadRef | undefined;
  cwd: string | undefined;
  workspaceRoot: string | undefined;
  findActive?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: "plan",
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not copy plan",
          description: error instanceof Error ? error.message : "An error occurred while copying.",
        }),
      );
    },
  });
  const title = proposedPlanTitle(planMarkdown) ?? "Proposed plan";
  const lineCount = planMarkdown.split("\n").length;
  const canCollapse = planMarkdown.length > 900 || lineCount > 20;
  const displayedPlanMarkdown = stripDisplayedPlanMarkdown(planMarkdown);
  const collapsedPreview = canCollapse
    ? buildCollapsedProposedPlanPreviewMarkdown(planMarkdown, { maxLines: 10 })
    : null;
  const isCollapsed = canCollapse && !expanded;
  // While finding, the full plan stays mounted but clipped, so a match past the
  // preview can be counted and then opened only once it is selected.
  const showPreview = isCollapsed && !findActive;
  const revealRef = findRevealRef(() => setExpanded(true));
  const downloadFilename = buildProposedPlanMarkdownFilename(planMarkdown);
  const saveContents = normalizePlanMarkdownForExport(planMarkdown);

  const handleDownload = () => {
    saveMade(downloadFilename, "text/markdown;charset=utf-8", saveContents).catch(
      (error: unknown) =>
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not save plan",
            description: error instanceof Error ? error.message : "An error occurred while saving.",
          }),
        ),
    );
  };

  const handleCopyPlan = () => {
    copyToClipboard(saveContents);
  };

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Token label="Plan" size="sm" />
          <h3 data-thread-find-text="true" className="truncate text-sm font-medium text-foreground">
            {title}
          </h3>
        </div>
        <MoreMenu
          label="Plan actions"
          size="sm"
          icon={<EllipsisIcon aria-hidden="true" className="size-4" />}
          alignment="end"
          items={[
            {
              label: isCopied ? "Copied!" : "Copy to clipboard",
              onClick: handleCopyPlan,
              hasCloseOnSelect: false,
            },
            { label: "Download as markdown", onClick: handleDownload },
          ]}
        />
      </div>
      <div className="mt-4">
        <div
          ref={revealRef}
          className={cn("relative", isCollapsed && "max-h-104 overflow-hidden")}
          data-thread-find-text="true"
          data-thread-find-fold={isCollapsed ? "" : undefined}
        >
          {showPreview ? (
            <ChatMarkdown
              text={collapsedPreview ?? ""}
              cwd={cwd}
              threadRef={threadRef}
              serverContext
              isStreaming={false}
              headingLevelOffset={3}
            />
          ) : (
            <ChatMarkdown
              text={displayedPlanMarkdown}
              cwd={cwd}
              threadRef={threadRef}
              serverContext
              isStreaming={false}
              headingLevelOffset={3}
            />
          )}
          {isCollapsed ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-linear-to-t from-card via-card/80 to-transparent" />
          ) : null}
        </div>
        {canCollapse ? (
          <div className="mt-4 flex justify-center">
            <Button
              label={expanded ? "Collapse plan" : "Expand plan"}
              size="sm"
              variant="secondary"
              data-scroll-anchor-ignore
              onClick={() => setExpanded((value) => !value)}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
});
