import { NavigationHeader } from "bb-plugin-navigation/contract";
import {
  Workspace,
  Ui,
  Shell,
  Composer,
  Environments,
  Hosts,
  Navigate,
  Projects,
  Providers,
  Threads,
  ThreadsView,
  ThreadSections,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import type { ThreadListProps } from "@get-bb/plugin/ui";
import { Layout } from "./shared/layout.js";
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
  inject: [
    Workspace,
    Ui,
    Shell,
    Composer,
    Environments,
    Hosts,
    Layout,
    Navigate,
    Projects,
    Providers,
    Threads,
    ThreadSections,
    ThreadsView,
  ],
  optional: [NavigationHeader],
  apply(ctx) {
    ctx.threadsView.list.add({
      id: "thread-list",
      title: "Thread list",
      description:
        "Pinned threads, custom sections, projects, machines, and nested threads.",
      component: ThreadList,
    });
    ctx.threadsView.action.add(moveThreadAction);
  },
});
