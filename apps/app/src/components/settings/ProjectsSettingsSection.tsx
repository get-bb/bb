import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { arrayMove } from "@dnd-kit/sortable";
import type { Host } from "@bb/domain";
import type { ProjectWithThreadsResponse } from "@bb/server-contract";
import { Button } from "@bb/shared-ui/button";
import "@bb/shared-ui/icon-extended";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { StaticPlaceholder } from "@/components/ui/static-placeholder";
import {
  ResourceOverflowMenu,
  ResourceRowDetailChevron,
  targetsResourceAction,
} from "@bb/shared-ui/resource-list";
import { ProjectPathDialog } from "@/components/dialogs/ProjectPathDialog";
import {
  ProjectDeleteDialog,
  type ProjectDeleteDialogTarget,
} from "@/components/dialogs/ProjectDeleteDialog";
import {
  ProjectRenameDialog,
  type ProjectRenameDialogTarget,
} from "@/components/dialogs/ProjectRenameDialog";
import {
  SettingsBadge,
  SettingsRow,
  SettingsSection,
} from "@bb/shared-ui/settings-section";
import {
  useDeleteProject,
  useReorderProject,
  useUpdateProject,
} from "@/hooks/mutations/project-mutations";
import { selectHosts, useHosts } from "@/hooks/queries/host-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useQuickCreateProject } from "@/hooks/useQuickCreateProject";
import {
  SortableSettingsRowList,
  useSortableSettingsRow,
} from "./sortable-settings-rows";
import { getSettingsTargetPath } from "@/components/settings/settings-sections";

const PROJECTS_SECTION_DESCRIPTION =
  "Repositories bb can work in. Drag to change the order projects appear in the sidebar.";

export function formatGitRemote(url: string): string {
  const sshMatch = /^[^@]+@([^:]+):(.+?)(?:\.git)?$/.exec(url);
  if (sshMatch) return `${sshMatch[1]}/${sshMatch[2]}`;
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname.replace(/\.git$/, "")}`;
  } catch {
    return url;
  }
}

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

export function pluralize(count: number, singular: string): string {
  return `${count} ${count === 1 ? singular : `${singular}s`}`;
}

interface ProjectSummary {
  configuredMachineCount: number;
  onlineMachineCount: number;
  totalMachineCount: number;
}

function summarizeMachines(
  project: ProjectWithThreadsResponse,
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

interface SortableProjectRowProps {
  project: ProjectWithThreadsResponse;
  summary: ProjectSummary | null;
  dragDisabled: boolean;
  onRename: () => void;
  onDelete: () => void;
}

function SortableProjectRow({
  project,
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
  const navigate = useNavigate();
  const detailPath = getSettingsTargetPath({ projectId: project.id });
  const remoteLabel =
    project.gitRemoteUrl === null
      ? null
      : formatGitRemote(project.gitRemoteUrl);
  const needsSetup = summary !== null && summary.configuredMachineCount === 0;
  const allOffline =
    summary !== null &&
    summary.configuredMachineCount > 0 &&
    summary.onlineMachineCount === 0;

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
        onClick={(event) => {
          if (targetsResourceAction(event)) return;
          void navigate(detailPath);
        }}
      >
        <Link
          to={detailPath}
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
              <div className="flex min-w-0 items-center gap-x-3">
                <span
                  data-project-thread-count=""
                  className="shrink-0 tabular-nums"
                >
                  {pluralize(project.threads.length, "thread")}
                </span>
                {summary === null ? (
                  <span data-project-machine-summary-pending="">
                    <StaticPlaceholder className="inline-block h-2.5 w-20 rounded-sm align-middle" />
                  </span>
                ) : (
                  <span
                    className={cn(
                      "min-w-0 truncate tabular-nums",
                      needsSetup && "text-warning-text",
                    )}
                  >
                    {machineLabel(summary)}
                  </span>
                )}
              </div>
            </div>
          </div>
        </Link>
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

export function ProjectsSettingsSection() {
  const sidebarNavigationQuery = useSidebarNavigation();
  const hostsQuery = useHosts();
  const updateProject = useUpdateProject();
  const deleteProject = useDeleteProject();
  const reorderProject = useReorderProject();
  const quickCreateProject = useQuickCreateProject();
  const [renameTarget, setRenameTarget] =
    useState<ProjectRenameDialogTarget | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<ProjectDeleteDialogTarget | null>(null);
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);

  const serverProjects = sidebarNavigationQuery.data?.projects;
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
  const hosts = useMemo(
    () => selectHosts(hostsQuery.data, "persistent"),
    [hostsQuery.data],
  );
  const hostById = useMemo(
    () => new Map<string, Host>(hosts.map((host) => [host.id, host])),
    [hosts],
  );

  const hostsResolved = hostsQuery.data !== undefined || hostsQuery.isError;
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
      <SettingsSection
        title="Projects"
        description={PROJECTS_SECTION_DESCRIPTION}
        action={
          <Button
            variant="outline"
            size="sm"
            disabled={
              !quickCreateProject.isAvailable || quickCreateProject.isCreating
            }
            onClick={quickCreateProject.openCreateDialog}
          >
            <Icon name="Plus" className="size-3.5" />
            Add a project
          </Button>
        }
      >
        {sidebarNavigationQuery.isError ? (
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
                summary={
                  hostsResolved ? summarizeMachines(project, hostById) : null
                }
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

      <ProjectPathDialog
        target={quickCreateProject.projectPathDialog.target}
        pending={quickCreateProject.isCreating}
        platform={quickCreateProject.platform}
        hostId={quickCreateProject.hostId}
        hostName={quickCreateProject.hostName}
        hosts={quickCreateProject.hosts}
        onOpenChange={quickCreateProject.projectPathDialog.onOpenChange}
        onSubmit={quickCreateProject.submitProjectPath}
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
