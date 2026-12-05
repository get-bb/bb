import { QueryClient, queryOptions, skipToken } from "@tanstack/react-query";
import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk";
import { fetchRegistrySkillEntry } from "./skills-registry";

const clients = new WeakMap<PluginBrowserBbSdk, QueryClient>();
export function skillsQueryClient(sdk: PluginBrowserBbSdk): QueryClient {
  let client = clients.get(sdk);
  if (!client) {
    client = new QueryClient();
    clients.set(sdk, client);
  }
  return client;
}

export const projectSkillsQueryKey = (projectId: string) =>
  ["projectSkills", projectId] as const;

export function projectSkillsOptions(
  sdk: PluginBrowserBbSdk,
  projectId: string,
) {
  return queryOptions({
    queryKey: projectSkillsQueryKey(projectId),
    queryFn: ({ signal }) =>
      sdk.skills.list({ projectId, environmentId: null, signal }),
  });
}

export function registryEntryOptions(
  sdk: PluginBrowserBbSdk,
  id: string | undefined,
) {
  return queryOptions({
    queryKey: ["skills-registry-entry", id],
    queryFn:
      id === undefined
        ? skipToken
        : ({ signal }) =>
            fetchRegistrySkillEntry(sdk.skills.registry, id, signal),
    enabled: id !== undefined,
    staleTime: 5 * 60_000,
  });
}
