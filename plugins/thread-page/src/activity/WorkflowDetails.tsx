import type { TimelineWorkflowWorkRow } from "@bb/server-contract";
import { useScrollOverflowState } from "@bb/shared-ui/use-scroll-overflow-state";
import { WorkflowProgress } from "@bb/shared-ui/workflow-progress";

export function WorkflowDetails({
  workflow: { workflow: progress, summary, error, status },
}: {
  workflow: TimelineWorkflowWorkRow;
}) {
  const {
    scrollRef,
    topSentinelRef,
    bottomSentinelRef,
    aboveOverflow,
    belowOverflow,
  } = useScrollOverflowState<HTMLDivElement>();
  if (!progress) {
    if (!summary && !error) return null;
    return (
      <div className="px-2 py-1 text-xs text-muted-foreground">
        {summary ?? error}
      </div>
    );
  }
  return (
    <div className="relative isolate min-w-0">
      <div
        ref={scrollRef}
        className="max-h-[288px] min-w-0 overflow-x-auto overflow-y-auto px-2.5 py-2"
      >
        <div ref={topSentinelRef} aria-hidden className="-mb-px h-px w-full" />
        <WorkflowProgress
          progress={progress}
          settled={status !== "pending"}
          error={error}
          collapsiblePhases
        />
        <div ref={bottomSentinelRef} aria-hidden className="h-px w-full" />
      </div>
      {aboveOverflow ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-background to-transparent"
        />
      ) : null}
      {belowOverflow ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-gradient-to-t from-background to-transparent"
        />
      ) : null}
    </div>
  );
}
