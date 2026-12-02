import { EmptyState } from "@astryxdesign/core/EmptyState";

import { ShellMain } from "./shell/ShellMain";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoActiveThreadState() {
  return (
    <ShellMain>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden">
        <WorkspacePageHeader electron={false} className="border-b border-border">
          {
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-foreground md:text-muted-foreground">
                No active thread
              </span>
            </div>
          }
        </WorkspacePageHeader>

        <div className="flex flex-1 items-center justify-center px-8 py-12">
          <EmptyState
            title="Pick a thread to continue"
            description="Select an existing thread or create a new one to get started."
          />
        </div>
      </div>
    </ShellMain>
  );
}
