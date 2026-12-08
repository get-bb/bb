import { memo, useMemo } from "react";
import { useIntersectionObserver } from "usehooks-ts";
import { cn } from "@bb/shared-ui/lib/utils";
import { CoreGitDiffRendererProvider } from "./CoreGitDiffRendererProvider";
import type { DiffPresentation } from "@bb/shared-ui/git-diff/renderers";
import {
  GitDiffCardBody,
  useGitDiffCardBody,
} from "@bb/shared-ui/git-diff/card-body";
import {
  GitDiffCardHeader,
  gitDiffCardHeaderWrapperClass,
  type GitDiffCardHeaderModel,
} from "@bb/shared-ui/git-diff/card-header";
import {
  formatGitDiffFileLabel,
  getGitDiffFileChangeKind,
  getOpenableGitDiffPath,
  normalizeGitDiffPath,
  type ParsedGitDiffFile,
} from "@bb/shared-ui/git-diff/parsing";

interface GitDiffCardLineCounts {
  insertions: number;
  deletions: number;
}

interface GitDiffCardProps {
  fileDiff: ParsedGitDiffFile;
  lineCounts: GitDiffCardLineCounts;
  presentation: DiffPresentation;
  patchText?: string;
  filePathRoot?: string | null;
  stickyHeader?: boolean;
  cardClassName?: string;
  showStuckHeaderEdge?: boolean;
}

function buildGitDiffCardHeaderModel(
  fileDiff: ParsedGitDiffFile,
  lineCounts: GitDiffCardLineCounts,
): GitDiffCardHeaderModel {
  return {
    label: formatGitDiffFileLabel(fileDiff),
    path: normalizeGitDiffPath(fileDiff.name) ?? fileDiff.name,
    openablePath: getOpenableGitDiffPath(fileDiff),
    changeKind: getGitDiffFileChangeKind(fileDiff),
    insertions: lineCounts.insertions,
    deletions: lineCounts.deletions,
  };
}

export const GitDiffCard = memo(function GitDiffCard({
  fileDiff,
  lineCounts,
  presentation,
  patchText,
  filePathRoot,
  stickyHeader = false,
  cardClassName,
  showStuckHeaderEdge = true,
}: GitDiffCardProps) {
  const { insertions, deletions } = lineCounts;
  const headerModel = useMemo(
    () => buildGitDiffCardHeaderModel(fileDiff, { insertions, deletions }),
    [fileDiff, insertions, deletions],
  );
  const previousPath = normalizeGitDiffPath(fileDiff.prevName) ?? null;
  const bodyState = useGitDiffCardBody({
    fileDiff,
    changeKind: headerModel.changeKind,
    onRequestFileContents: undefined,
    patchText,
  });
  const hasChanges = fileDiff.hunks.length > 0;
  const { ref: stickySentinelRef, isIntersecting } = useIntersectionObserver({
    initialIsIntersecting: true,
    threshold: 1,
  });
  const isHeaderStuck = stickyHeader && !isIntersecting;

  return (
    <CoreGitDiffRendererProvider>
      <div
        className={cn(
          "rounded-lg border border-border bg-background",
          cardClassName,
        )}
      >
        {stickyHeader ? <div ref={stickySentinelRef} className="h-0" /> : null}
        <div
          className={gitDiffCardHeaderWrapperClass({
            stickyHeader,
            isBodyHidden: !hasChanges,
            isStuck: isHeaderStuck,
            showStuckHeaderEdge,
          })}
        >
          <GitDiffCardHeader
            model={headerModel}
            previousPath={previousPath}
            filePathRoot={filePathRoot}
            hasChanges={hasChanges}
          />
        </div>
        {hasChanges ? (
          <GitDiffCardBody
            state={bodyState}
            presentation={presentation}
            svgDisplayMode="preview"
            reservesCollapseGutter={false}
            defersOffscreenRendering
          />
        ) : null}
      </div>
    </CoreGitDiffRendererProvider>
  );
});
