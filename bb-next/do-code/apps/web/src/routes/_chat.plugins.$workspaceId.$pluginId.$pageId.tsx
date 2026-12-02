// do-code: a `nav.item` page of an installed plugin, opened from the rail (AppRail), as a page
// of the app: its top bar, and the plugin's page in the frame a plugin's tab has beside
// a thread. It is beside no thread, so what it asks reaches the plugin's copy beside its
// workspace.
import { createFileRoute } from "@tanstack/react-router";

import { DoCodePluginFrame } from "../components/preview/DoCodePluginFrame";
import { useDoCodePluginNav } from "../components/preview/DoCodePluginPages";
import { EmptyState } from "@astryxdesign/core/EmptyState";

import { ShellMain } from "../components/shell/ShellMain";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";

function PluginPageRouteView() {
  const { workspaceId, pluginId, pageId } = Route.useParams();
  const pages = useDoCodePluginNav();
  const page = pages?.find(
    (one) => one.workspaceId === workspaceId && one.pluginId === pluginId && one.id === pageId,
  );
  return (
    <ShellMain>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden">
        <WorkspacePageHeader electron={false} className="border-b border-border">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">
              {page?.title ?? "Plugin"}
            </span>
            {page && page.plugin !== page.title ? (
              <span className="shrink-0 text-xs text-muted-foreground">{page.plugin}</span>
            ) : null}
          </div>
        </WorkspacePageHeader>
        {page ? (
          <DoCodePluginFrame
            key={`${workspaceId}/${pluginId}/${pageId}`}
            page={page}
            threadId={null}
          />
        ) : pages === undefined ? null : (
          <div className="flex flex-1 items-center justify-center px-8 py-12">
            <EmptyState
              title="This page is not here"
              description="The plugin it belongs to is no longer installed, or has no such page."
            />
          </div>
        )}
      </div>
    </ShellMain>
  );
}

export const Route = createFileRoute("/_chat/plugins/$workspaceId/$pluginId/$pageId")({
  component: PluginPageRouteView,
});
