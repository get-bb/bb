import { QueryClient, queryOptions } from "@tanstack/react-query";
import type { useSdk } from "@get-bb/plugin/ui";

type BrowserSdk = ReturnType<typeof useSdk>;

const clients = new WeakMap<BrowserSdk, QueryClient>();
export function skillsQueryClient(sdk: BrowserSdk): QueryClient {
  let client = clients.get(sdk);
  if (!client) {
    client = new QueryClient();
    clients.set(sdk, client);
  }
  return client;
}

export const projectSkillsQueryKey = (projectId: string) =>
  ["projectSkills", projectId] as const;

export function projectSkillsOptions(sdk: BrowserSdk, projectId: string) {
  return queryOptions({
    queryKey: projectSkillsQueryKey(projectId),
    queryFn: ({ signal }) =>
      sdk.skills.list({ projectId, environmentId: null, signal }),
  });
}
