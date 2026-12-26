import { QueryClient, queryOptions, skipToken } from "@tanstack/react-query";
import type { useSdk } from "@get-bb/plugin/ui";
import { fetchRegistrySkillEntry } from "./skills-registry";

type BrowserSdk = ReturnType<typeof useSdk>;

const clients = new WeakMap<BrowserSdk, QueryClient>();
export function marketplaceQueryClient(sdk: BrowserSdk): QueryClient {
  let client = clients.get(sdk);
  if (!client) {
    client = new QueryClient();
    clients.set(sdk, client);
  }
  return client;
}

export function projectSkillsOptions(sdk: BrowserSdk, projectId: string) {
  return queryOptions({
    queryKey: ["projectSkills", projectId],
    queryFn: ({ signal }) =>
      sdk.skills.list({ projectId, environmentId: null, signal }),
  });
}

export function registryEntryOptions(sdk: BrowserSdk, id: string | null) {
  return queryOptions({
    queryKey: ["skills-registry-entry", id],
    queryFn:
      id === null
        ? skipToken
        : ({ signal }) =>
            fetchRegistrySkillEntry(sdk.skills.registry, id, signal),
    enabled: id !== null,
    staleTime: 5 * 60_000,
  });
}
