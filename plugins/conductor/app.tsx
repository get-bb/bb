import { toast } from "sonner";
import {
  Workspace,
  Composer,
  Environments,
  Files,
  Navigate,
  Shell,
  Terminals,
  Threads,
  ThreadsView,
  Providers,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import {
  type PageTitle,
  type ThreadHeaderRowProps,
  type NavPanelProps,
  type ThreadListProps,
} from "@get-bb/plugin/ui";
import { Git } from "@get-bb/plugins/git";
import { PullRequestStatus } from "@get-bb/plugins/github-pr-status";
import { TooltipProvider } from "@/components/ui/tooltip";
import { forkToNewWorkspace, useForkable } from "./app/fork.js";
import { WorkspaceBreadcrumb } from "./app/header/WorkspaceBreadcrumb.js";
import { NewChatPage } from "./app/new-chat/NewChatPage.js";
import {
  environmentIdFromSubPath,
  NEW_CHAT_PANEL_PATH,
} from "./app/new-chat/route.js";
import { runWorkspaceScript } from "./app/scripts/run.js";
import { WorkspaceSidebar } from "./app/sidebar/WorkspaceSidebar.js";
import { WorkspaceTabs } from "./app/tabs/WorkspaceTabs.js";
import { findWorkspace } from "./app/workspace.js";

function ConductorThreadList(props: ThreadListProps) {
  return (
    <TooltipProvider>
      <WorkspaceSidebar {...props} />
    </TooltipProvider>
  );
}

function ConductorWorkspaceTabs(props: ThreadHeaderRowProps) {
  return (
    <TooltipProvider>
      <WorkspaceTabs {...props} />
    </TooltipProvider>
  );
}

function ConductorThreadHeaderTitle({
  threadId,
  projectId,
  environment,
}: ThreadHeaderRowProps) {
  return (
    <WorkspaceBreadcrumb
      threadId={threadId}
      projectId={projectId}
      environmentId={environment?.id ?? null}
    />
  );
}

function ConductorNewChatPage(props: NavPanelProps) {
  return (
    <TooltipProvider>
      <NewChatPage {...props} />
    </TooltipProvider>
  );
}

function NewChatHeaderTitle({ subPath }: NavPanelProps) {
  const environmentId = environmentIdFromSubPath(subPath);
  const { threads, projects } = ThreadsView.useSidebar();
  const workspace =
    environmentId === null
      ? null
      : findWorkspace(threads, projects, environmentId, null);
  if (workspace === null) return <span className="text-sm">New chat</span>;
  return (
    <WorkspaceBreadcrumb
      threadId={null}
      projectId={workspace.projectId}
      environmentId={workspace.environmentId}
    />
  );
}

function useNewChatPageTitle({ subPath }: NavPanelProps): PageTitle | null {
  const environmentId = environmentIdFromSubPath(subPath);
  const { threads, projects } = ThreadsView.useSidebar();
  const workspace =
    environmentId === null
      ? null
      : findWorkspace(threads, projects, environmentId, null);
  if (workspace === null) return null;
  return {
    breadcrumbs: [{ label: workspace.projectName }, { label: workspace.label }],
    windowTitle: `New chat · ${workspace.label}`,
  };
}

function reportFailure(action: string, error: unknown): void {
  toast.error(
    error instanceof Error ? `${action}: ${error.message}` : `${action}.`,
  );
}

export default definePlugin({
  inject: [
    Workspace,
    Composer,
    Environments,
    Files,
    Navigate,
    Providers,
    Shell,
    Terminals,
    Threads,
    ThreadsView,
  ],
  optional: [Git, PullRequestStatus],
  apply(ctx) {
    ctx.threadsView.list.add({
      id: "workspaces",
      title: "Conductor workspaces",
      description:
        "Projects with one row per workspace: the threads that share an environment, with branch, pull request, and line changes.",
      component: ConductorThreadList,
    });
    ctx.threadsView.headerRow.add({
      id: "workspace-tabs",
      component: ConductorWorkspaceTabs,
    });
    ctx.threadsView.headerTitle.add({
      id: "workspace-breadcrumb",
      component: ConductorThreadHeaderTitle,
    });
    ctx.shell.navPanel.add({
      id: "new-chat",
      title: "New chat",
      icon: "MessageSquarePlus",
      path: NEW_CHAT_PANEL_PATH,
      component: ConductorNewChatPage,
      headerTitle: NewChatHeaderTitle,
      hideFromNavigation: true,
      usePageTitle: useNewChatPageTitle,
    });
    ctx.threadsView.messageAction.add({
      id: "fork-to-new-workspace",
      title: "Fork to new workspace",
      icon: "FolderGit",
      useData: useForkable,
      item: ({ message, composer, data: forkable }) =>
        message.role === "assistant" && composer !== null && forkable
          ? {
              label: "Fork to new workspace",
              async run() {
                await forkToNewWorkspace({ ...ctx, message }).catch(
                  (error: unknown) =>
                    reportFailure("Could not fork to a new workspace", error),
                );
              },
            }
          : null,
    });
    ctx.shell.command.add({
      id: "run",
      title: "Run workspace script",
      defaultShortcut: { key: "r", mod: true, alt: true },
      isAvailable: (context) => context.threadId !== null,
      async run(context) {
        if (context.threadId === null) return;
        await runWorkspaceScript(ctx, context.threadId).catch(
          (error: unknown) =>
            reportFailure("Could not run the workspace script", error),
        );
      },
    });
  },
});
