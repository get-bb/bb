import { memo } from "react";
import { ComposerBanner } from "./ComposerBanner";

export const ComposerPlanFollowUpBanner = memo(function ComposerPlanFollowUpBanner({
  planTitle,
}: {
  planTitle: string | null;
}) {
  return (
    <ComposerBanner.Row>
      <ComposerBanner.Icon />
      {/* Two things: what this is, and which plan. Said apart, not one run of words. */}
      <ComposerBanner.Content className="gap-2">
        <span className="shrink-0 text-muted-foreground" data-plan-ready>
          {planTitle ? "Plan ready:" : "Plan ready"}
        </span>
        {planTitle ? (
          <span className="min-w-0 flex-1 truncate font-medium text-foreground" data-plan-title>
            {planTitle}
          </span>
        ) : null}
      </ComposerBanner.Content>
    </ComposerBanner.Row>
  );
});
