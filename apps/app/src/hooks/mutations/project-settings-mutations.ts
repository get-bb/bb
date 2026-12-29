import { useMutation, useQueryClient } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";
import { invalidateProjectSourceQueries } from "../cache-owners/mutation-cache-effects";

interface UpdateLocalProjectSourceRequest {
  projectId: string;
  sourceId: string;
  path: string;
}

export function useUpdateLocalProjectSource() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to update local source.",
    },
    mutationFn: ({
      projectId,
      sourceId,
      path,
    }: UpdateLocalProjectSourceRequest) =>
      sdk.projects.sources.update({
        projectId,
        sourceId,
        type: "local_path",
        path,
      }),
    onSuccess: (_data, variables) => {
      invalidateProjectSourceQueries({
        projectId: variables.projectId,
        queryClient,
      });
    },
  });
}

interface AddProjectSourceFolderRequest {
  path: string;
  projectId: string;
  sourceId: string;
}

export function useAddProjectSourceFolder() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to add folder.",
    },
    mutationFn: (request: AddProjectSourceFolderRequest) =>
      sdk.projects.sources.experimental_folders.add(request),
    onSuccess: (_data, variables) => {
      invalidateProjectSourceQueries({
        projectId: variables.projectId,
        queryClient,
      });
    },
  });
}

interface UpdateProjectSourceFolderRequest {
  folderId: string;
  path: string;
  projectId: string;
  sourceId: string;
}

export function useUpdateProjectSourceFolder() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to change folder.",
    },
    mutationFn: (request: UpdateProjectSourceFolderRequest) =>
      sdk.projects.sources.experimental_folders.update(request),
    onSuccess: (_data, variables) => {
      invalidateProjectSourceQueries({
        projectId: variables.projectId,
        queryClient,
      });
    },
  });
}
