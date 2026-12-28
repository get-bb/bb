import { QueryClient, queryOptions, skipToken } from "@tanstack/react-query";
import type { Client } from "@get-bb/plugin";
import type { Skills } from "@get-bb/plugin/experimental";
import { fetchRegistrySkillEntry } from "./skills-registry";

type SkillCalls = Client<typeof Skills, "app">;

const clients = new WeakMap<SkillCalls, QueryClient>();
export function marketplaceQueryClient(skills: SkillCalls): QueryClient {
  let client = clients.get(skills);
  if (!client) {
    client = new QueryClient();
    clients.set(skills, client);
  }
  return client;
}

export function projectSkillsOptions(skills: SkillCalls, projectId: string) {
  return queryOptions({
    queryKey: ["projectSkills", projectId],
    queryFn: ({ signal }) =>
      skills.list({ projectId, environmentId: null, signal }),
  });
}

export function registryEntryOptions(skills: SkillCalls, id: string | null) {
  return queryOptions({
    queryKey: ["skills-registry-entry", id],
    queryFn:
      id === null
        ? skipToken
        : ({ signal }) => fetchRegistrySkillEntry(skills.registry, id, signal),
    enabled: id !== null,
    staleTime: 5 * 60_000,
  });
}
