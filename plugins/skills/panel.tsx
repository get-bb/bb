import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";

import type { NavPanelProps } from "@get-bb/plugin/ui";
import {
  ResourceListState,
  TOOLS_PAGE_BAND_CLASSES,
} from "@bb/shared-ui/resource-list";
import { OverflowFade } from "@bb/shared-ui/overflow-fade";
import { useScrollOverflowState } from "@bb/shared-ui/use-scroll-overflow-state";
import { cn } from "@bb/shared-ui/lib/utils";
import { Outlet, useService } from "@get-bb/plugin/app";
import { Skills } from "@get-bb/plugin/experimental";
import { SkillsView } from "./contract";
import { useSkillsPage } from "./use-skills-page";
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

export default function SkillsPanel({ subPath }: NavPanelProps) {
  const skills = useService(Skills);
  const { page } = useSkillsPage(subPath);
  return (
    <QueryClientProvider client={skillsQueryClient(skills)}>
      <div className="h-full min-h-0 w-full overflow-hidden">
        <ResourceScrollPage
          fillViewport={page.kind === "library" || page.kind === "browse"}
        >
          {page.kind === "browse" || page.kind === "registry" ? (
            <Outlet
              of={SkillsView}
              slot="browse"
              props={{
                registrySkillId: page.kind === "registry" ? page.id : null,
              }}
            />
          ) : page.kind === "library" || page.kind === "skill" ? (
            <SkillsLibrary
              skillId={page.kind === "skill" ? page.id : undefined}
            />
          ) : page.kind === "loading" ? null : (
            <ResourceListState
              state="empty"
              message={
                page.kind === "not-found"
                  ? "Skill not found."
                  : "The Skills marketplace plugin is off. Turn it on in Settings → Plugins to browse skills."
              }
              layout="detail"
            />
          )}
        </ResourceScrollPage>
      </div>
    </QueryClientProvider>
  );
}
