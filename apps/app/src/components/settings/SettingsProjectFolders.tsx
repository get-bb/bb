import { useCallback, useEffect, useRef, useState } from "react";
import { ProjectPathDialog } from "@/components/dialogs/ProjectPathDialog";
import {
  ProjectMachineSetupDialog,
  type ProjectMachineSetupDialogTarget,
} from "@/components/dialogs/ProjectMachineSetupDialog";
import { useAddLocalProjectSource } from "@/hooks/mutations/project-mutations";
import {
  useAddProjectSourceFolder,
  useUpdateLocalProjectSource,
  useUpdateProjectSourceFolder,
} from "@/hooks/mutations/project-settings-mutations";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import {
  useLocalPathPicker,
  type LocalPathSubmitParams,
} from "@/hooks/useLocalPathPicker";
import { useQuickCreateProject } from "@/hooks/useQuickCreateProject";
import type {
  ProjectFolderTask,
  SettingsProjectFoldersProps,
} from "@/lib/settings-slots";

export function SettingsProjectFolders({
  onReady,
}: SettingsProjectFoldersProps) {
  const projects = useSidebarNavigation().data?.projects;
  const quickCreate = useQuickCreateProject();
  const addSource = useAddLocalProjectSource();
  const updateSource = useUpdateLocalProjectSource();
  const addFolder = useAddProjectSourceFolder();
  const updateFolder = useUpdateProjectSourceFolder();
  const [setupTarget, setSetupTarget] =
    useState<ProjectMachineSetupDialogTarget | null>(null);
  const saving =
    addSource.isPending ||
    updateSource.isPending ||
    addFolder.isPending ||
    updateFolder.isPending;
  const submit = useCallback(
    ({ path, hostId, target, closeDialog }: LocalPathSubmitParams) => {
      const done = { onSuccess: closeDialog };
      switch (target.kind) {
        case "create":
          return;
        case "add-source":
          addSource.mutate({ projectId: target.projectId, path, hostId }, done);
          return;
        case "add-folder":
          addFolder.mutate(
            { projectId: target.projectId, sourceId: target.sourceId, path },
            done,
          );
          return;
        case "change-folder":
          updateFolder.mutate(
            {
              projectId: target.projectId,
              sourceId: target.sourceId,
              folderId: target.folderId,
              path,
            },
            done,
          );
          return;
        case "update": {
          const source = projects
            ?.find((project) => project.id === target.projectId)
            ?.sources.find((candidate) => candidate.hostId === hostId);
          if (!source) return;
          updateSource.mutate(
            { projectId: target.projectId, sourceId: source.id, path },
            done,
          );
        }
      }
    },
    [addFolder, addSource, projects, updateFolder, updateSource],
  );
  const picker = useLocalPathPicker({ isPending: saving, submit });
  const open = (task: ProjectFolderTask) => {
    if (task.kind === "create") {
      quickCreate.openCreateDialog();
      return;
    }
    if (task.kind !== "set-up") {
      picker.openPicker(task);
      return;
    }
    const { projectId, projectName, hostId, hostName, gitRemoteUrl } = task;
    if (hostId === picker.hostId)
      picker.openPicker({ kind: "add-source", projectId, projectName });
    else
      setSetupTarget({
        projectId,
        projectName,
        hostId,
        hostName,
        gitRemoteUrl,
      });
  };
  const latestOpen = useRef(open);
  useEffect(() => {
    latestOpen.current = open;
  });
  const canCreate = quickCreate.isAvailable && !quickCreate.isCreating;
  const { hostId } = picker;
  useEffect(() => {
    onReady({
      canCreate,
      saving,
      hostId,
      open: (task) => latestOpen.current(task),
    });
  }, [canCreate, hostId, onReady, saving]);
  return (
    <>
      <ProjectPathDialog
        target={quickCreate.projectPathDialog.target}
        pending={quickCreate.isCreating}
        platform={quickCreate.platform}
        hostId={quickCreate.hostId}
        hostName={quickCreate.hostName}
        hosts={quickCreate.hosts}
        onOpenChange={quickCreate.projectPathDialog.onOpenChange}
        onSubmit={quickCreate.submitProjectPath}
      />
      <ProjectPathDialog
        target={picker.projectPathDialog.target}
        pending={saving}
        platform={picker.platform}
        hostId={picker.hostId}
        hostName={picker.hostName}
        onOpenChange={picker.projectPathDialog.onOpenChange}
        onSubmit={picker.submitProjectPath}
      />
      <ProjectMachineSetupDialog
        target={setupTarget}
        onOpenChange={(isOpen) => {
          if (!isOpen) setSetupTarget(null);
        }}
        onComplete={() => setSetupTarget(null)}
      />
    </>
  );
}
