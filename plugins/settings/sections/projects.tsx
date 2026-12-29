import { useMemo, useState, type MouseEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { arrayMove } from "@dnd-kit/sortable";
import type { Host } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import "@bb/shared-ui/icon-extended";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  ResourceOverflowMenu,
  ResourceRowDetailChevron,
  targetsResourceAction,
} from "@bb/shared-ui/resource-list";
import {
  ProjectDeleteDialog,
  type ProjectDeleteDialogTarget,
} from "@bb/shared-ui/project-delete-dialog";
import {
  ProjectRenameDialog,
  type ProjectRenameDialogTarget,
} from "@bb/shared-ui/project-rename-dialog";
import {
  SettingsBadge,
  SettingsRow,
  SettingsSection,
} from "@bb/shared-ui/settings-section";
import {
  SortableSettingsRowList,
  useSortableSettingsRow,
} from "@bb/shared-ui/sortable-settings-rows";
import { Navigate, Projects } from "@get-bb/plugin";
import { Outlet, useService } from "@get-bb/plugin/app";
import { UrlLink } from "@get-bb/plugin/ui";
import {
  SettingsView,
  type ProjectFolderDialogs,
  type SettingsPageProps,
} from "../contract";
import {
  formatGitRemote,
  lastingMachines,
  pluralize,
  useDeleteProject,
  useMachines,
  useProjects,
  useRenameProject,
  useThreadCounts,
  type SettingsProject,
} from "../shared/projects";
import { withQueries } from "../shared/queries";

export interface ProjectReorderRequest {
  order: string[];
  previousProjectId: string | null;
  nextProjectId: string | null;
}

export function buildProjectReorderRequest(
  ids: readonly string[],
  activeId: string,
  overId: string,
): ProjectReorderRequest | null {
  if (activeId === overId) return null;
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);
  if (from === -1 || to === -1) return null;
  const order = arrayMove([...ids], from, to);
  return {
    order,
    previousProjectId: order[to - 1] ?? null,
    nextProjectId: order[to + 1] ?? null,
  };
}

interface ProjectSummary {
  configuredMachineCount: number;
  onlineMachineCount: number;
  totalMachineCount: number;
}

function summarizeMachines(
  project: SettingsProject,
  hostById: ReadonlyMap<string, Host>,
): ProjectSummary {
  let configuredMachineCount = 0;
  let onlineMachineCount = 0;
  for (const hostId of new Set(
    project.sources.map((source) => source.hostId),
  )) {
    const host = hostById.get(hostId);
    if (!host) continue;
    configuredMachineCount += 1;
    if (host.status === "connected") onlineMachineCount += 1;
  }
  return {
    configuredMachineCount,
    onlineMachineCount,
    totalMachineCount: hostById.size,
  };
}

function machineLabel(summary: ProjectSummary): string {
  if (summary.configuredMachineCount === 0) return "Not set up on any machine";
  if (summary.totalMachineCount <= 1) return "1 machine";
  return `${summary.configuredMachineCount} of ${summary.totalMachineCount} machines`;
}

function openDetail(event: MouseEvent<HTMLElement>): void {
  if (targetsResourceAction(event)) return;
  event.currentTarget.querySelector("a")?.click();
}

function useReorderProject() {
  const projects = useService(Projects);
  return useMutation({
    meta: { errorMessage: "Failed to reorder project." },
    mutationFn: ({
      id,
      ...request
    }: {
      id: string;
      previousProjectId: string | null;
      nextProjectId: string | null;
    }) => projects.reorder(id, request),
  });
}

interface SortableProjectRowProps {
  project: SettingsProject;
  detailHref: string;
  threadCount: number;
  summary: ProjectSummary;
  dragDisabled: boolean;
  onRename: () => void;
  onDelete: () => void;
}

function SortableProjectRow({
  project,
  detailHref,
  threadCount,
  summary,
  dragDisabled,
  onRename,
  onDelete,
}: SortableProjectRowProps) {
  const { setNodeRef, style, isDragging, handle } = useSortableSettingsRow({
    id: project.id,
    disabled: dragDisabled,
    label: project.name,
  });
  const remoteLabel =
    project.gitRemoteUrl === null
      ? null
      : formatGitRemote(project.gitRemoteUrl);
  const needsSetup = summary.configuredMachineCount === 0;
  const allOffline =
    summary.configuredMachineCount > 0 && summary.onlineMachineCount === 0;

  return (
    <SettingsRow
      ref={setNodeRef}
      style={style}
      className={cn(
        "items-start",
        isDragging && "relative z-10 rounded-md bg-card shadow-lift",
      )}
    >
      {handle}
      <div
        data-project-row
        className="group -mx-2 flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-state-hover focus-within:bg-state-hover"
        onClick={openDetail}
      >
        <UrlLink
          href={detailHref}
          aria-label={`Open ${project.name} settings`}
          className="min-w-0 flex-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Icon
                name="FolderGit"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 truncate text-sm font-medium text-foreground">
                {project.name}
              </span>
              {needsSetup ? <SettingsBadge>needs setup</SettingsBadge> : null}
              {allOffline ? <SettingsBadge>offline</SettingsBadge> : null}
            </div>
            <div className="min-w-0 space-y-0.5 text-xs text-subtle-foreground/75">
              {remoteLabel === null ? (
                <div className="italic">No git remote</div>
              ) : (
                <div className="truncate">{remoteLabel}</div>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                <span
                  className={cn("shrink-0", needsSetup && "text-warning-text")}
                >
                  {machineLabel(summary)}
                </span>
                <span className="shrink-0">
                  {pluralize(threadCount, "thread")}
                </span>
              </div>
            </div>
          </div>
        </UrlLink>
        <div className="flex shrink-0 items-center gap-1">
          <ResourceOverflowMenu
            label={`${project.name} actions`}
            items={[
              { label: "Rename", icon: "Edit", onSelect: onRename },
              {
                label: "Delete project",
                icon: "Trash2",
                tone: "destructive",
                onSelect: onDelete,
              },
            ]}
          />
          <ResourceRowDetailChevron />
        </div>
      </div>
    </SettingsRow>
  );
}

function ProjectsSettings({ Actions }: SettingsPageProps) {
  const { projects: serverProjects, failed } = useProjects();
  const threadCounts = useThreadCounts();
  const machines = useMachines().hosts;
  const projectsHref = useService(Navigate).settingsHref({
    section: "projects",
  });
  const updateProject = useRenameProject();
  const deleteProject = useDeleteProject();
  const reorderProject = useReorderProject();
  const [folders, setFolders] = useState<ProjectFolderDialogs | null>(null);
  const [renameTarget, setRenameTarget] =
    useState<ProjectRenameDialogTarget | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<ProjectDeleteDialogTarget | null>(null);
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);

  const [orderedProjects, setOrderedProjects] = useState(serverProjects);
  if (orderedProjects !== serverProjects) {
    setOrderedProjects(serverProjects);
    setOptimisticOrder(null);
  }
  const projects = useMemo(() => {
    if (!serverProjects) return undefined;
    if (!optimisticOrder) return serverProjects;
    const byId = new Map(serverProjects.map((entry) => [entry.id, entry]));
    const ordered = optimisticOrder.flatMap((id) => byId.get(id) ?? []);
    const seen = new Set(optimisticOrder);
    return [
      ...ordered,
      ...serverProjects.filter((entry) => !seen.has(entry.id)),
    ];
  }, [optimisticOrder, serverProjects]);
  const projectIds = useMemo(
    () => projects?.map((project) => project.id) ?? [],
    [projects],
  );
  const hosts = useMemo(() => lastingMachines(machines), [machines]);
  const hostById = useMemo(
    () => new Map<string, Host>(hosts.map((host) => [host.id, host])),
    [hosts],
  );

  const dragDisabled = reorderProject.isPending || projectIds.length < 2;

  const handleReorder = (activeId: string, overId: string): void => {
    const request = buildProjectReorderRequest(projectIds, activeId, overId);
    if (request === null) return;
    setOptimisticOrder(request.order);
    reorderProject.mutate(
      {
        id: activeId,
        previousProjectId: request.previousProjectId,
        nextProjectId: request.nextProjectId,
      },
      { onError: () => setOptimisticOrder(null) },
    );
  };

  return (
    <>
      <Actions>
        <Button
          variant="outline"
          size="sm"
          disabled={!folders?.canCreate}
          onClick={() => folders?.open({ kind: "create" })}
        >
          <Icon name="Plus" className="size-3.5" />
          Add a project
        </Button>
      </Actions>
      <SettingsSection>
        {failed ? (
          <p className="text-sm text-destructive" role="alert">
            Couldn't load projects.
          </p>
        ) : projects === undefined ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : projects.length === 0 ? (
          <p className="text-sm text-subtle-foreground">
            No projects yet. Add a project to start running threads in a
            repository.
          </p>
        ) : (
          <SortableSettingsRowList
            ids={projectIds}
            disabled={dragDisabled}
            onReorder={handleReorder}
          >
            {projects.map((project) => (
              <SortableProjectRow
                key={project.id}
                project={project}
                detailHref={`${projectsHref}/${encodeURIComponent(project.id)}`}
                threadCount={threadCounts.get(project.id) ?? 0}
                summary={summarizeMachines(project, hostById)}
                dragDisabled={dragDisabled}
                onRename={() => {
                  updateProject.reset();
                  setRenameTarget({
                    id: project.id,
                    currentName: project.name,
                  });
                }}
                onDelete={() => {
                  deleteProject.reset();
                  setDeleteTarget({ id: project.id, name: project.name });
                }}
              />
            ))}
          </SortableSettingsRowList>
        )}
      </SettingsSection>

      <Outlet
        of={SettingsView}
        slot="projectFolders"
        props={{ onReady: setFolders }}
      />

      <ProjectRenameDialog
        target={renameTarget}
        pending={updateProject.isPending}
        onOpenChange={(open) => {
          if (!open && !updateProject.isPending) setRenameTarget(null);
        }}
        onRename={(projectId, name) =>
          updateProject.mutate(
            { id: projectId, name },
            { onSuccess: () => setRenameTarget(null) },
          )
        }
      />

      <ProjectDeleteDialog
        target={deleteTarget}
        pending={deleteProject.isPending}
        onOpenChange={(open) => {
          if (!open && !deleteProject.isPending) setDeleteTarget(null);
        }}
        onDelete={(projectId) =>
          deleteProject.mutate(projectId, {
            onSuccess: () => setDeleteTarget(null),
          })
        }
      />
    </>
  );
}

export default withQueries(ProjectsSettings);
