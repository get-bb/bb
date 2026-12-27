import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReorderProjectRequest } from "@bb/server-contract";
import { sdk } from "@bb/app-kit/sdk";
import {
  invalidateProjectListQueries,
  invalidateProjectSourceQueries,
} from "../cache-owners/mutation-cache-effects";

interface UpdateLocalProjectSourceRequest {
  projectId: string;
  sourceId: string;
  path: string;
}

interface DeleteLocalProjectSourceRequest {
  projectId: string;
  sourceId: string;
}

interface ReorderProjectMutationRequest extends ReorderProjectRequest {
  id: string;
}

export function useReorderProject() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to reorder project.",
    },
    mutationFn: ({ id, ...request }: ReorderProjectMutationRequest) =>
      sdk.projects.reorder({ projectId: id, ...request }),
    onSuccess: () => {
      invalidateProjectListQueries({ queryClient });
    },
  });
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

export function useDeleteLocalProjectSource() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to remove source.",
    },
    mutationFn: async ({
      projectId,
      sourceId,
    }: DeleteLocalProjectSourceRequest): Promise<void> => {
      await sdk.projects.sources.delete({ projectId, sourceId });
    },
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

interface RemoveProjectSourceFolderRequest {
  folderId: string;
  projectId: string;
  sourceId: string;
}

export function useRemoveProjectSourceFolder() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to remove folder.",
    },
    mutationFn: async (
      request: RemoveProjectSourceFolderRequest,
    ): Promise<void> => {
      await sdk.projects.sources.experimental_folders.remove(request);
    },
    onSuccess: (_data, variables) => {
      invalidateProjectSourceQueries({
        projectId: variables.projectId,
        queryClient,
      });
    },
  });
}
