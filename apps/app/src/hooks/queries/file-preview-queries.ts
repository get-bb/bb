import { queryOptions, useQuery } from "@tanstack/react-query";
import type {
  EnvironmentFilePreviewSource,
  FilePreview,
} from "@bb/client-core";
import {
  buildEnvironmentFileContentUrl,
  buildProjectAttachmentContentUrl,
  buildProjectFileContentUrl,
} from "@/lib/file-content-urls";
import {
  getThreadHostFilePreview,
  getThreadStorageFilePreview,
  loadFilePreview,
} from "@/lib/file-preview-requests";
import {
  useEnvironmentDetailRealtimeSubscription,
  useProjectDetailRealtimeSubscription,
  useThreadDetailRealtimeSubscription,
} from "@/hooks/useRealtimeSubscription";
import { requireEnvironmentId } from "./environment-queries";
import {
  requireEnabledQueryArg,
  requireProjectId,
  requireThreadId,
  type QueryOptions,
} from "./query-helpers";
import {
  EXPENSIVE_MANUAL_QUERY_POLICY,
  HEAVY_PAYLOAD_QUERY_POLICY,
  REALTIME_OWNED_MOUNT_BASELINE_QUERY_POLICY,
  RESUME_REFETCH_QUERY_POLICY,
  SESSION_STATIC_QUERY_POLICY,
} from "./query-policies";
import {
  environmentFilePreviewQueryKey,
  projectAttachmentPreviewQueryKey,
  projectFilePreviewQueryKey,
  threadHostFilePreviewQueryKey,
  threadStorageFilePreviewQueryKey,
} from "./query-keys";

export function useThreadStorageFilePreview(
  id: string,
  path: string | null,
  options?: QueryOptions,
) {
  const enabled = (options?.enabled ?? true) && Boolean(id) && Boolean(path);
  useThreadDetailRealtimeSubscription(id, { enabled });

  return useQuery<FilePreview>({
    queryKey: threadStorageFilePreviewQueryKey(id, path),
    queryFn: ({ signal }) =>
      getThreadStorageFilePreview(
        requireThreadId(id, "useThreadStorageFilePreview"),
        path ?? "",
        signal,
      ),
    enabled,
    ...REALTIME_OWNED_MOUNT_BASELINE_QUERY_POLICY,
    ...HEAVY_PAYLOAD_QUERY_POLICY,
  });
}

function isThreadHostFilePreviewEnabled(
  id: string,
  environmentId: string | null | undefined,
  path: string | null,
  options?: QueryOptions,
): boolean {
  return (
    (options?.enabled ?? true) &&
    Boolean(id) &&
    Boolean(environmentId) &&
    Boolean(path)
  );
}

export function threadHostFilePreviewQueryOptions(
  id: string,
  environmentId: string | null | undefined,
  path: string | null,
  options?: QueryOptions,
) {
  return queryOptions<FilePreview>({
    queryKey: threadHostFilePreviewQueryKey(id, environmentId, path),
    queryFn: ({ signal }) =>
      getThreadHostFilePreview(
        requireThreadId(id, "useThreadHostFilePreview"),
        path ?? "",
        signal,
      ),
    enabled: isThreadHostFilePreviewEnabled(id, environmentId, path, options),
    ...RESUME_REFETCH_QUERY_POLICY,
    ...HEAVY_PAYLOAD_QUERY_POLICY,
  });
}

export function useThreadHostFilePreview(
  id: string,
  environmentId: string | null | undefined,
  path: string | null,
  options?: QueryOptions,
) {
  useThreadDetailRealtimeSubscription(id, {
    enabled: isThreadHostFilePreviewEnabled(id, environmentId, path, options),
  });
  return useQuery(
    threadHostFilePreviewQueryOptions(id, environmentId, path, options),
  );
}
interface ProjectFileRouting {
  environmentId: string | null;
  hostId: string | null;
}

export function useProjectFilePreview(
  projectId: string | undefined,
  path: string | null,
  routing: ProjectFileRouting,
  options?: QueryOptions,
) {
  const enabled =
    (options?.enabled ?? true) && Boolean(projectId) && Boolean(path);
  useProjectDetailRealtimeSubscription(projectId, { enabled });

  return useQuery<FilePreview>({
    queryKey: projectFilePreviewQueryKey(
      projectId,
      routing.environmentId,
      routing.hostId,
      path,
    ),
    queryFn: async ({ signal }) => {
      const requiredProjectId = requireProjectId(
        projectId,
        "useProjectFilePreview",
      );
      const requiredPath = requireEnabledQueryArg({
        value: path,
        hookName: "useProjectFilePreview",
        argName: "path",
      });
      return loadFilePreview(
        {
          name: requiredPath.split("/").at(-1),
          path: requiredPath,
          url: buildProjectFileContentUrl(
            requiredProjectId,
            requiredPath,
            routing,
          ),
        },
        signal,
      );
    },
    enabled,
    ...EXPENSIVE_MANUAL_QUERY_POLICY,
    ...HEAVY_PAYLOAD_QUERY_POLICY,
  });
}

export function useProjectAttachmentPreview(
  projectId: string,
  path: string,
  name: string,
  options?: QueryOptions,
) {
  return useQuery<FilePreview>({
    queryKey: projectAttachmentPreviewQueryKey(projectId, path),
    queryFn: ({ signal }) =>
      loadFilePreview(
        {
          name,
          path: name,
          url: buildProjectAttachmentContentUrl(projectId, path),
        },
        signal,
      ),
    enabled: options?.enabled ?? true,
    ...SESSION_STATIC_QUERY_POLICY,
    ...HEAVY_PAYLOAD_QUERY_POLICY,
  });
}
export function useEnvironmentFilePreview(
  environmentId: string | null | undefined,
  path: string | null,
  source: EnvironmentFilePreviewSource | null,
  options?: QueryOptions,
) {
  const enabled =
    (options?.enabled ?? true) &&
    Boolean(environmentId) &&
    Boolean(path) &&
    source !== null;
  useEnvironmentDetailRealtimeSubscription(environmentId, { enabled });

  return useQuery<FilePreview>({
    queryKey: environmentFilePreviewQueryKey(environmentId, path, source),
    queryFn: async ({ signal }) => {
      const resolvedPath = requireEnabledQueryArg({
        value: path,
        hookName: "useEnvironmentFilePreview",
        argName: "path",
      });
      const resolvedSource = requireEnabledQueryArg({
        value: source,
        hookName: "useEnvironmentFilePreview",
        argName: "source",
      });
      const resolvedEnvironmentId = requireEnvironmentId(
        environmentId,
        "useEnvironmentFilePreview",
      );
      return loadFilePreview(
        {
          name: resolvedPath.split("/").at(-1),
          path: resolvedPath,
          url: buildEnvironmentFileContentUrl(
            resolvedEnvironmentId,
            resolvedSource,
            resolvedPath,
          ),
        },
        signal,
      );
    },
    enabled,
    ...EXPENSIVE_MANUAL_QUERY_POLICY,
    ...HEAVY_PAYLOAD_QUERY_POLICY,
  });
}
