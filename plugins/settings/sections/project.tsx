import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import "@bb/shared-ui/icon-extended";
import {
  findLocalPathProjectSourceForHost,
  getHostPathBasename,
  PERMISSION_MODE_OPTIONS,
  type Host,
  type LocalPathProjectSource,
  type ProjectSourceFolder,
} from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { ResourceOverflowMenu } from "@bb/shared-ui/resource-list";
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
  SettingsDetailRow,
  SettingsRow,
  SettingsListAction,
  SettingsListItem,
  SettingsListMessage,
  SettingsListRows,
  SettingsRowList,
  SettingsSection,
} from "@bb/shared-ui/settings-section";
import { formatRelativeTime } from "@bb/shared-ui/lib/relative-time";
import { Navigate, Projects } from "@get-bb/plugin";
import { Outlet, useService } from "@get-bb/plugin/app";
import { machineIconName, UrlLink } from "@get-bb/plugin/ui";
import {
  SettingsView,
  type ProjectFolderDialogs,
  type SettingsDetailProps,
} from "../contract";
import { environmentVariablesSection } from "../sections";
import { useSystemConfig } from "../shared/config";
import { isHostPathMissing, useHostPathExistence } from "../shared/host-paths";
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
import { readAgainOn, withQueries } from "../shared/queries";
import {
  ENVIRONMENT_VARIABLES_SCOPE_DESCRIPTION,
  ScopedMachineEnvironmentSettings,
} from "./environment-variables";
import {
  ProjectSourceDeleteDialog,
  type ProjectSourceDeleteDialogTarget,
} from "./project-source-delete-dialog";

const FOLDERS_KEY = ["project-folders"];

const FOLDERS_DESCRIPTION =
  "Where this project lives on each machine, plus extra folders its threads there can also read and write. A machine needs a main folder before it can run threads for this project. Folder changes apply from each thread's next turn.";

const DEFAULTS_DESCRIPTION =
  "What new threads in this project start with. bb remembers the last options you used here.";

function useThreadDefaults(projectId: string) {
  const projects = useService(Projects);
  return useQuery({
    queryKey: ["project-defaults", projectId],
    queryFn: ({ signal }) =>
      projects.defaultExecutionOptions(projectId, { signal }),
    staleTime: 10_000,
    placeholderData: (previous) => previous,
  });
}

function useSourceFolders(source: LocalPathProjectSource) {
  const projects = useService(Projects);
  return useQuery({
    queryKey: [...FOLDERS_KEY, source.projectId, source.id],
    queryFn: ({ signal }) =>
      projects.sources.folders.list(source.projectId, {
        sourceId: source.id,
        signal,
      }),
    staleTime: 10_000,
    meta: readAgainOn("project-sources-changed"),
  });
}

function useRemoveFolder() {
  const projects = useService(Projects);
  const queryClient = useQueryClient();
  return useMutation({
    meta: { errorMessage: "Failed to remove folder." },
    mutationFn: async ({ projectId, sourceId, id }: ProjectSourceFolderKey) => {
      await projects.sources.folders.remove(projectId, {
        sourceId,
        folderId: id,
      });
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: FOLDERS_KEY }),
  });
}

function useDeleteSource() {
  const projects = useService(Projects);
  return useMutation({
    meta: { errorMessage: "Failed to remove source." },
    mutationFn: async ({
      projectId,
      sourceId,
    }: {
      projectId: string;
      sourceId: string;
    }) => {
      await projects.sources.delete(projectId, { sourceId });
    },
  });
}

interface ProjectSourceFolderKey {
  projectId: string;
  sourceId: string;
  id: string;
}

interface FolderItemProps {
  path: string;
  badge?: string;
  missing: boolean;
  menu: ReactNode;
}

function FolderItem({ path, badge, missing, menu }: FolderItemProps) {
  return (
    <SettingsListItem
      leading={<Icon name="Folder" className="size-4 text-muted-foreground" />}
      title={getHostPathBasename(path) ?? path}
      badge={badge}
      description={<span className="block truncate font-mono">{path}</span>}
      error={missing ? "Not found on this machine." : null}
      control={menu}
    />
  );
}

interface ExtraFolderItemProps {
  folder: ProjectSourceFolder;
  host: Host;
  pending: boolean;
  onChange: () => void;
  onRemove: () => void;
}

function ExtraFolderItem({
  folder,
  host,
  pending,
  onChange,
  onRemove,
}: ExtraFolderItemProps) {
  const connected = host.status === "connected";
  const existence = useHostPathExistence(connected ? host.id : null, [
    folder.path,
  ]);
  return (
    <FolderItem
      path={folder.path}
      missing={isHostPathMissing(existence, folder.path)}
      menu={
        <ResourceOverflowMenu
          label={`${folder.path} actions`}
          items={[
            {
              label: "Change folder",
              icon: "Folder",
              disabled: !connected || pending,
              disabledReason: connected
                ? undefined
                : "Bring this machine online to change its folder.",
              onSelect: onChange,
            },
            {
              label: "Remove folder",
              icon: "Trash2",
              tone: "destructive",
              disabled: pending,
              onSelect: onRemove,
            },
          ]}
        />
      }
    />
  );
}

interface MachineFoldersProps {
  host: Host;
  source: LocalPathProjectSource;
  isPathInvalid: boolean;
  isOnlySource: boolean;
  pending: boolean;
  onChangePath: () => void;
  onRemove: () => void;
  onChangeFolder: (folder: ProjectSourceFolder) => void;
}

function MachineFolders({
  host,
  source,
  isPathInvalid,
  isOnlySource,
  pending,
  onChangePath,
  onRemove,
  onChangeFolder,
}: MachineFoldersProps) {
  const connected = host.status === "connected";
  const foldersQuery = useSourceFolders(source);
  const removeFolder = useRemoveFolder();
  return (
    <>
      <FolderItem
        path={source.path}
        badge="main"
        missing={isPathInvalid}
        menu={
          <ResourceOverflowMenu
            label={`${host.name} checkout actions`}
            items={[
              {
                label: "Change folder",
                icon: "Folder",
                disabled: !connected || pending,
                disabledReason: connected
                  ? undefined
                  : "Bring this machine online to change its folder.",
                onSelect: onChangePath,
              },
              {
                label: "Remove checkout",
                icon: "Trash2",
                tone: "destructive",
                disabled: isOnlySource || pending,
                disabledReason: isOnlySource
                  ? "A project needs at least one checkout."
                  : undefined,
                onSelect: onRemove,
              },
            ]}
          />
        }
      />
      {foldersQuery.isError ? (
        <SettingsListMessage tone="error">
          Couldn't load folders.
        </SettingsListMessage>
      ) : (
        (foldersQuery.data ?? []).map((folder) => (
          <ExtraFolderItem
            key={folder.id}
            folder={folder}
            host={host}
            pending={pending || removeFolder.isPending}
            onChange={() => onChangeFolder(folder)}
            onRemove={() =>
              removeFolder.mutate({
                projectId: source.projectId,
                sourceId: source.id,
                id: folder.id,
              })
            }
          />
        ))
      )}
    </>
  );
}

interface MachineItemProps extends Omit<MachineFoldersProps, "source"> {
  isPrimary: boolean;
  machineHref: string;
  source: LocalPathProjectSource | null;
  onSetUp: () => void;
  onAddFolder: () => void;
}

function MachineItem({
  host,
  isPrimary,
  machineHref,
  source,
  pending,
  onSetUp,
  onAddFolder,
  ...folderProps
}: MachineItemProps) {
  const connected = host.status === "connected";
  return (
    <SettingsListItem
      leading={
        <Icon
          name={machineIconName(host)}
          className={cn(
            "size-4 text-muted-foreground",
            !connected && "opacity-60",
          )}
        />
      }
      title={
        <UrlLink href={machineHref} className="hover:underline">
          {host.name}
        </UrlLink>
      }
      badge={isPrimary ? "primary" : undefined}
      meta={[!connected && "Offline"]}
      description={source === null ? "Not set up on this machine" : undefined}
      control={
        source === null ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Set up on ${host.name}`}
            disabled={pending || !connected}
            onClick={onSetUp}
          >
            Set up
          </Button>
        ) : undefined
      }
    >
      {source === null ? undefined : (
        <>
          <MachineFolders
            host={host}
            source={source}
            pending={pending}
            {...folderProps}
          />
          <SettingsListAction
            disabled={pending || !connected}
            onClick={onAddFolder}
          >
            {connected ? "Add folder" : "Add folder (machine offline)"}
          </SettingsListAction>
        </>
      )}
    </SettingsListItem>
  );
}

function ProjectSettings({ Actions, id, onRemoved }: SettingsDetailProps) {
  const navigate = useService(Navigate);
  const { projects, failed: projectsFailed } = useProjects();
  const threadCounts = useThreadCounts();
  const { hosts: machines, failed: machinesFailed } = useMachines();
  const primaryHostId = useSystemConfig()?.primaryHostId ?? null;
  const defaultsQuery = useThreadDefaults(id);
  const updateProject = useRenameProject();
  const deleteProject = useDeleteProject();
  const deleteSource = useDeleteSource();
  const [folders, setFolders] = useState<ProjectFolderDialogs | null>(null);

  const [renameTarget, setRenameTarget] =
    useState<ProjectRenameDialogTarget | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<ProjectDeleteDialogTarget | null>(null);
  const [sourceDeleteTarget, setSourceDeleteTarget] =
    useState<ProjectSourceDeleteDialogTarget | null>(null);
  const [now] = useState(Date.now);

  const [beingDeleted, setBeingDeleted] = useState<SettingsProject | null>(
    null,
  );
  const project =
    projects?.find((entry) => entry.id === id) ??
    (beingDeleted?.id === id ? beingDeleted : null);
  const projectSources = project?.sources;
  const sources = useMemo(() => projectSources ?? [], [projectSources]);
  const everyHost = useMemo(() => machines ?? [], [machines]);
  const persistentHosts = useMemo(() => lastingMachines(machines), [machines]);
  const [showAllMachines, setShowAllMachines] = useState(false);
  const hosts = showAllMachines ? everyHost : persistentHosts;
  const hiddenMachineCount = everyHost.length - persistentHosts.length;

  const pickerHostId = folders?.hostId ?? null;
  const pickerHostSourcePaths = useMemo(
    () =>
      pickerHostId
        ? sources
            .filter((source) => source.hostId === pickerHostId)
            .map((source) => source.path)
        : [],
    [pickerHostId, sources],
  );
  const pathExistence = useHostPathExistence(
    pickerHostId,
    pickerHostSourcePaths,
  );
  const saving = folders?.saving ?? false;

  if (projectsFailed || machinesFailed) {
    return (
      <p className="text-sm text-destructive" role="alert">
        Couldn't load this project.
      </p>
    );
  }

  if (projects === undefined || machines === undefined) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }

  if (project === null) {
    return (
      <p className="text-sm text-muted-foreground">
        This project no longer exists.
      </p>
    );
  }

  const remoteLabel =
    project.gitRemoteUrl === null
      ? null
      : formatGitRemote(project.gitRemoteUrl);
  const configuredHostIds = new Set(sources.map((source) => source.hostId));
  const configuredCount = hosts.filter((host) =>
    configuredHostIds.has(host.id),
  ).length;
  const defaults = defaultsQuery.data ?? null;
  const permissionLabel =
    defaults === null
      ? null
      : (PERMISSION_MODE_OPTIONS.find(
          (option) => option.value === defaults.permissionMode,
        )?.label ?? defaults.permissionMode);

  return (
    <>
      <div className="space-y-6 pb-10">
        <Actions>
          <ResourceOverflowMenu
            label={`${project.name} actions`}
            items={[
              {
                label: "Rename",
                icon: "Edit",
                onSelect: () => {
                  updateProject.reset();
                  setRenameTarget({
                    id: project.id,
                    currentName: project.name,
                  });
                },
              },
            ]}
          />
        </Actions>
        <div className="flex min-w-0 items-center gap-2">
          {configuredCount === 0 ? (
            <SettingsBadge>needs setup</SettingsBadge>
          ) : null}
          <p className="min-w-0 truncate text-sm leading-5 text-muted-foreground">
            {remoteLabel ?? "No git remote"}
            {" · "}
            {hosts.length > 1
              ? `${configuredCount} of ${pluralize(hosts.length, "machine")}`
              : pluralize(configuredCount, "machine")}
            {" · "}
            {pluralize(threadCounts.get(project.id) ?? 0, "thread")}
          </p>
        </div>

        <SettingsSection title="Folders" description={FOLDERS_DESCRIPTION}>
          {hosts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No machines are paired yet.
            </p>
          ) : (
            <SettingsListRows label="Machines" dividers={false}>
              {hosts.map((host) => {
                const source = findLocalPathProjectSourceForHost(
                  sources,
                  host.id,
                );
                const isPickerHost = host.id === pickerHostId;
                const onMachine = {
                  projectId: project.id,
                  projectName: project.name,
                  hostId: host.id,
                  hostName: host.name,
                };
                return (
                  <MachineItem
                    key={host.id}
                    host={host}
                    machineHref={`${navigate.settingsHref({ section: "machines" })}/${encodeURIComponent(host.id)}`}
                    isPrimary={hosts.length > 1 && host.id === primaryHostId}
                    source={source ?? null}
                    isPathInvalid={
                      source !== undefined &&
                      isPickerHost &&
                      isHostPathMissing(pathExistence, source.path)
                    }
                    isOnlySource={sources.length <= 1}
                    pending={
                      folders === null || saving || deleteSource.isPending
                    }
                    onSetUp={() =>
                      folders?.open({
                        ...onMachine,
                        kind: "set-up",
                        gitRemoteUrl: project.gitRemoteUrl,
                      })
                    }
                    onChangePath={() => {
                      if (!source) return;
                      folders?.open({
                        ...onMachine,
                        kind: "update",
                        currentPath: source.path,
                      });
                    }}
                    onAddFolder={() => {
                      if (!source) return;
                      folders?.open({
                        ...onMachine,
                        kind: "add-folder",
                        sourceId: source.id,
                      });
                    }}
                    onChangeFolder={(folder) => {
                      if (!source) return;
                      folders?.open({
                        ...onMachine,
                        kind: "change-folder",
                        sourceId: source.id,
                        folderId: folder.id,
                        currentPath: folder.path,
                      });
                    }}
                    onRemove={() => {
                      if (!source) return;
                      setSourceDeleteTarget({
                        id: source.id,
                        label: `${host.name} · ${source.path}`,
                      });
                    }}
                  />
                );
              })}
            </SettingsListRows>
          )}
          {hiddenMachineCount > 0 ? (
            <button
              type="button"
              aria-expanded={showAllMachines}
              onClick={() => setShowAllMachines((previous) => !previous)}
              className="-ml-1 inline-flex items-center gap-1.5 self-start rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
            >
              <Icon
                name="ChevronDown"
                className={cn(
                  "size-3.5 transition-transform",
                  showAllMachines && "rotate-180",
                )}
                aria-hidden
              />
              <span>
                {showAllMachines ? "Show fewer machines" : "Show all machines"}
              </span>
            </button>
          ) : null}
        </SettingsSection>

        <SettingsSection
          title="Thread defaults"
          description={DEFAULTS_DESCRIPTION}
        >
          {defaultsQuery.isError ? (
            <p className="text-sm text-destructive" role="alert">
              Couldn't load thread defaults.
            </p>
          ) : defaultsQuery.isPending ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : defaults === null ? (
            <p className="text-sm text-muted-foreground">
              No threads have run here yet. The first thread's options become
              the defaults.
            </p>
          ) : (
            <SettingsRowList>
              <SettingsDetailRow label="Provider">
                <span>{defaults.providerId}</span>
              </SettingsDetailRow>
              <SettingsDetailRow label="Model">
                <span className="font-mono text-xs">{defaults.model}</span>
              </SettingsDetailRow>
              <SettingsDetailRow label="Permission mode">
                <span>{permissionLabel}</span>
              </SettingsDetailRow>
              <SettingsDetailRow label="Reasoning">
                <span>{defaults.reasoningLevel}</span>
              </SettingsDetailRow>
            </SettingsRowList>
          )}
        </SettingsSection>

        <SettingsSection title="Project information">
          <SettingsRowList>
            <SettingsDetailRow label="Git remote">
              {project.gitRemoteUrl === null ? (
                <span>None detected</span>
              ) : (
                <span className="min-w-0 truncate font-mono text-xs">
                  {project.gitRemoteUrl}
                </span>
              )}
            </SettingsDetailRow>
            <SettingsDetailRow label="Project ID">
              <span className="font-mono text-xs">{project.id}</span>
            </SettingsDetailRow>
            <SettingsDetailRow label="Created">
              <span>
                {formatRelativeTime({ timestamp: project.createdAt, now })}
              </span>
            </SettingsDetailRow>
          </SettingsRowList>
        </SettingsSection>

        <ScopedMachineEnvironmentSettings
          projectId={project.id}
          title={environmentVariablesSection.label}
          description={ENVIRONMENT_VARIABLES_SCOPE_DESCRIPTION}
        />

        <SettingsSection
          title="Danger zone"
          description={`Deleting ${project.name} removes the project and every thread in it, including archived ones. Checkouts stay on disk.`}
        >
          <SettingsRowList>
            <SettingsRow>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => {
                  deleteProject.reset();
                  setDeleteTarget({ id: project.id, name: project.name });
                }}
              >
                Delete project
              </Button>
            </SettingsRow>
          </SettingsRowList>
        </SettingsSection>
      </div>

      <Outlet
        of={SettingsView}
        slot="projectFolders"
        props={{ onReady: setFolders }}
      />

      <ProjectSourceDeleteDialog
        target={sourceDeleteTarget}
        pending={deleteSource.isPending}
        onOpenChange={(open) => {
          if (!open) setSourceDeleteTarget(null);
        }}
        onDelete={(sourceId) =>
          deleteSource.mutate(
            { projectId: project.id, sourceId },
            { onSuccess: () => setSourceDeleteTarget(null) },
          )
        }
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
        onDelete={(projectId) => {
          setBeingDeleted(project);
          deleteProject.mutate(projectId, {
            onSuccess: () => {
              setDeleteTarget(null);
              onRemoved();
            },
            onError: () => setBeingDeleted(null),
          });
        }}
      />
    </>
  );
}

export default withQueries(ProjectSettings);
