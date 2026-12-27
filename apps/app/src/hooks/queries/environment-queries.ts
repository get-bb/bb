import { queryOptions, useQuery } from "@tanstack/react-query";
import type { Environment } from "@bb/domain";
import type {
  WorkspacePathSearchFolders,
  WorkspaceSearchPathListResponse,
} from "@bb/server-contract";
import { sdk } from "@bb/app-kit/sdk";
import { useEnvironmentDetailRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import { keepNewerByUpdatedAt } from "@/hooks/cache-owners/cache-effect-utils";
import { environmentPathsQueryKey, environmentQueryKey } from "./query-keys";
import { requireEnabledQueryArg, type QueryOptions } from "./query-helpers";
import { TYPEAHEAD_QUERY_POLICY } from "./query-policies";

interface EnvironmentQueryOptions extends QueryOptions {
  staleTime?: number;
}

export function requireEnvironmentId(
  environmentId: string | null | undefined,
  hookName: string,
): string {
  return requireEnabledQueryArg({
    value: environmentId,
    hookName,
    argName: "environmentId",
  });
}

export function useEnvironment(
  environmentId: string | null | undefined,
  options?: EnvironmentQueryOptions,
) {
  const enabled = (options?.enabled ?? true) && Boolean(environmentId);
  useEnvironmentDetailRealtimeSubscription(environmentId, { enabled });

  return useQuery({
    ...environmentQueryOptions(environmentId),
    enabled,
    staleTime: options?.staleTime,
  });
}

export function environmentQueryOptions(
  environmentId: string | null | undefined,
) {
  return queryOptions<Environment>({
    queryKey: environmentQueryKey(environmentId),
    queryFn: async ({ client, queryKey, signal }) => {
      const environment = await sdk.environments.get({
        environmentId: requireEnvironmentId(environmentId, "useEnvironment"),
        signal,
      });
      return keepNewerByUpdatedAt(
        client.getQueryData<Environment>(queryKey),
        environment,
      );
    },
  });
}

interface UseEnvironmentPathSuggestionsArgs {
  environmentId: string | null | undefined;
  query: string | null;
  limit?: number;
  includeFiles: boolean;
  includeDirectories: boolean;
  folders: WorkspacePathSearchFolders;
}

export function useEnvironmentPathSuggestions(
  args: UseEnvironmentPathSuggestionsArgs,
) {
  const {
    environmentId,
    query,
    limit = 8,
    includeFiles,
    includeDirectories,
  } = args;
  const trimmedQuery = query?.trim() ?? "";
  const enabled = Boolean(environmentId) && trimmedQuery.length > 0;
  useEnvironmentDetailRealtimeSubscription(environmentId, { enabled });

  return useQuery<WorkspaceSearchPathListResponse>({
    queryKey: environmentPathsQueryKey(
      environmentId ?? undefined,
      trimmedQuery,
      limit,
      includeFiles,
      includeDirectories,
      args.folders,
    ),
    queryFn: ({ signal }) =>
      sdk.environments.paths({
        folders: args.folders,
        environmentId: requireEnvironmentId(
          environmentId,
          "useEnvironmentPathSuggestions",
        ),
        query: trimmedQuery,
        limit: String(limit),
        includeFiles: includeFiles ? "true" : "false",
        includeDirectories: includeDirectories ? "true" : "false",
        signal,
      }),
    enabled,
    ...TYPEAHEAD_QUERY_POLICY,
    placeholderData: (previousData) => previousData,
  });
}
