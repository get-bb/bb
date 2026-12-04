import { FileDiff } from "@pierre/diffs/react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import {
  resolveDiffThemeName,
  resolveFileDiffPath,
} from "../../lib/diffRendering";
import { getRenderablePatch } from "../../lib/renderablePatch";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import {
  buildReviewCommentRenderablePatch,
  type ReviewCommentContext,
} from "../../reviewCommentContext";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";

// do-code: a review comment's diff, apart from the timeline so that the diff viewer loads only
// for a message that has one.
export default function ReviewCommentPatch({
  comment,
}: {
  comment: ReviewCommentContext;
}) {
  const renderedAppearance = useRenderedAppearance();
  const renderablePatch = getRenderablePatch(
    buildReviewCommentRenderablePatch(comment),
    `review-comment:${comment.id}`,
  );
  if (renderablePatch?.kind === "files") {
    return (
      <DiffWorkerPoolProvider>
        {renderablePatch.files.map((fileDiff) => (
          <FileDiff
            key={resolveFileDiffPath(fileDiff)}
            fileDiff={fileDiff}
            options={{
              collapsed: false,
              diffStyle: "unified",
              theme: resolveDiffThemeName(renderedAppearance),
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
            }}
          />
        ))}
      </DiffWorkerPoolProvider>
    );
  }
  if (renderablePatch?.kind === "raw") {
    return (
      <pre className="overflow-x-auto rounded-md bg-muted/40 p-2 text-xs">
        {renderablePatch.text}
      </pre>
    );
  }
  return null;
}
