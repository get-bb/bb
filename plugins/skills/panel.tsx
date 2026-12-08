import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";

import { useSdk, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import {
  ResourceListState,
  TOOLS_PAGE_BAND_CLASSES,
} from "@bb/shared-ui/resource-list";
import { OverflowFade } from "@bb/shared-ui/overflow-fade";
import { useScrollOverflowState } from "@bb/shared-ui/use-scroll-overflow-state";
import { cn } from "@bb/shared-ui/lib/utils";
import { parseSkillsPage } from "./routes";
import { SkillsLibrary } from "./SkillsLibrary";
import { skillsQueryClient } from "./detail-queries";

function ResourceScrollPage({
  children,
  fillViewport = false,
}: {
  children: ReactNode;
  fillViewport?: boolean;
}) {
  const {
    scrollRef,
    topSentinelRef,
    bottomSentinelRef,
    aboveOverflow,
    belowOverflow,
  } = useScrollOverflowState<HTMLDivElement>({ measureOverflow: true });
  if (fillViewport) {
    return (
      <div className="box-border h-full w-full pb-4 pt-3 md:pt-4">
        {children}
      </div>
    );
  }
  return (
    <div className="relative h-full overflow-hidden">
      <div ref={scrollRef} className="h-full overflow-y-auto">
        <div ref={topSentinelRef} aria-hidden className="h-0" />
        <div
          className={cn(
            "box-border min-h-full space-y-4 pb-4 pt-3 md:pt-4",
            TOOLS_PAGE_BAND_CLASSES,
          )}
        >
          {children}
        </div>
        <div ref={bottomSentinelRef} aria-hidden className="h-0" />
      </div>
      {aboveOverflow ? (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0">
          <OverflowFade placement="below" tone="background" />
        </div>
      ) : null}
      {belowOverflow ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-0">
          <OverflowFade placement="above" tone="background" />
        </div>
      ) : null}
    </div>
  );
}

export default function SkillsPanel({ subPath }: PluginNavPanelProps) {
  const sdk = useSdk();
  const page = parseSkillsPage(subPath);
  return (
    <QueryClientProvider client={skillsQueryClient(sdk)}>
      <div className="h-full min-h-0 w-full overflow-hidden">
        <ResourceScrollPage
          fillViewport={page.kind === "library" || page.kind === "browse"}
        >
          {page.kind === "not-found" ? (
            <ResourceListState
              state="empty"
              message="Skill not found."
              layout="detail"
            />
          ) : (
            <SkillsLibrary page={page} />
          )}
        </ResourceScrollPage>
      </div>
    </QueryClientProvider>
  );
}
