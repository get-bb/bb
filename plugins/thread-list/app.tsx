import { definePlugin } from "@get-bb/plugin-sdk/next";
import {
  threadList,
  threadAction,
  type ThreadListProps,
} from "@get-bb/plugin-sdk/next/app";
import { layout } from "./shared/layout.js";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PreferencesSync } from "./app/preferences/PreferencesSync.js";
import { ProjectList } from "./app/list/ProjectList.js";
import { useSidebarThreadReveal } from "./app/list/useSidebarThreadReveal.js";
import { moveThreadAction } from "./app/rows/moveThreadAction.js";
import { ThreadSelectionProvider } from "./app/selection/threadSelection.js";
import { SidebarScrollAreaProvider } from "./app/ui/sidebar.js";

function ThreadList({
  activeThreadId,
  isCompactViewport,
  onNavigate,
  scrollElement,
}: ThreadListProps) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
      <SidebarScrollAreaProvider scrollElement={scrollElement}>
        <TooltipProvider>
          <PreferencesSync />
          <ThreadListReveal />
          <ThreadSelectionProvider activeThreadId={activeThreadId}>
            <ProjectList
              activeThreadId={activeThreadId}
              onProjectSelect={onNavigate}
            />
          </ThreadSelectionProvider>
        </TooltipProvider>
      </SidebarScrollAreaProvider>
    </CompactViewportOverrideProvider>
  );
}

function ThreadListReveal() {
  useSidebarThreadReveal();
  return null;
}

export default definePlugin({
  runtime: "app",
  inject: ["slots", layout],
  apply(ctx) {
    ctx.slots.register(threadList, {
      id: "thread-list",
      title: "Thread list",
      description:
        "Pinned threads, custom sections, projects, machines, and nested threads.",
      component: ThreadList,
    });
    ctx.slots.register(threadAction, moveThreadAction);
  },
});
