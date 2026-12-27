import type {
  ProjectBranchesArgs,
  ProjectBranchesResult,
} from "@bb/sdk/browser";
import { request, requestOptions } from "@bb/app-kit/api";
import { apiClient } from "@bb/app-kit/api-server";

export function readProjectBranchOptions(
  input: ProjectBranchesArgs,
): Promise<ProjectBranchesResult> {
  const { limit, projectId, signal, ...query } = input;
  return request<ProjectBranchesResult>(
    apiClient.projects[":id"]["branch-options"].$get(
      {
        param: { id: projectId },
        query: {
          ...query,
          ...(limit === undefined ? {} : { limit: String(limit) }),
        },
      },
      requestOptions(signal),
    ),
  );
}
