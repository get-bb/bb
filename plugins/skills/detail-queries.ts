import { QueryClient, queryOptions } from "@tanstack/react-query";
import type { Client, Skills } from "@get-bb/plugin";

export type SkillCalls = Client<typeof Skills, "app">;

const clients = new WeakMap<SkillCalls, QueryClient>();
export function skillsQueryClient(skills: SkillCalls): QueryClient {
  let client = clients.get(skills);
  if (!client) {
    client = new QueryClient();
    clients.set(skills, client);
  }
  return client;
}

export const projectSkillsQueryKey = (projectId: string) =>
  ["projectSkills", projectId] as const;

export function projectSkillsOptions(skills: SkillCalls, projectId: string) {
  return queryOptions({
    queryKey: projectSkillsQueryKey(projectId),
    queryFn: ({ signal }) =>
      skills.list({ projectId, environmentId: null, signal }),
  });
}
