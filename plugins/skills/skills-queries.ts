import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeleteSkillRequest, SkillSummary } from "@bb/server-contract";
import { useSdk } from "@get-bb/plugin-sdk/app";
const projectSkillsQueryKey = (projectId: string) =>
  ["projectSkills", projectId] as const;
const skillFilesQueryKey = (projectId: string, skillId: string) =>
  ["skillFiles", projectId, skillId] as const;
const skillContentQueryKey = (
  projectId: string,
  skillId: string,
  path: string,
) => ["skillContent", projectId, skillId, path] as const;

export function useProjectSkills(projectId: string) {
  const sdk = useSdk();
  return useQuery({
    queryKey: projectSkillsQueryKey(projectId),
    queryFn: ({ signal }) =>
      sdk.skills.list({ projectId, environmentId: null, signal }),
    enabled: projectId.length > 0,
    staleTime: 0,
    refetchOnMount: "always",
  });
}

export function useSkillContent(
  projectId: string,
  skill: SkillSummary,
  path: string,
) {
  const sdk = useSdk();
  return useQuery({
    queryKey: skillContentQueryKey(projectId, skill.id, path),
    queryFn: ({ signal }) =>
      sdk.skills.getContent({
        projectId,
        skillId: skill.id,
        path,
        environmentId: null,
        signal,
      }),
    enabled: projectId.length > 0,
    staleTime: 0,
    refetchOnMount: "always",
  });
}

export function prefetchSkillDetail(
  sdk: ReturnType<typeof useSdk>,
  queryClient: ReturnType<typeof useQueryClient>,
  projectId: string,
  skill: SkillSummary,
): void {
  void queryClient.prefetchQuery({
    queryKey: skillFilesQueryKey(projectId, skill.id),
    queryFn: ({ signal }) =>
      sdk.skills.listFiles({
        projectId,
        skillId: skill.id,
        environmentId: null,
        signal,
      }),
    staleTime: 5_000,
  });
  void queryClient.prefetchQuery({
    queryKey: skillContentQueryKey(projectId, skill.id, "SKILL.md"),
    queryFn: ({ signal }) =>
      sdk.skills.getContent({
        projectId,
        skillId: skill.id,
        path: "SKILL.md",
        environmentId: null,
        signal,
      }),
    staleTime: 5_000,
  });
}

export function useSkillFiles(projectId: string, skill: SkillSummary) {
  const sdk = useSdk();
  return useQuery({
    queryKey: skillFilesQueryKey(projectId, skill.id),
    queryFn: ({ signal }) =>
      sdk.skills.listFiles({
        projectId,
        skillId: skill.id,
        environmentId: null,
        signal,
      }),
    enabled: projectId.length > 0,
    staleTime: 0,
    refetchOnMount: "always",
  });
}

export function useDeleteSkill(projectId: string) {
  const sdk = useSdk();
  const queryClient = useQueryClient();
  return useMutation({
    onError: () => toast.error("Failed to delete skill."),
    mutationFn: (body: DeleteSkillRequest) =>
      sdk.skills.remove({ projectId, ...body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: projectSkillsQueryKey(projectId),
      });
    },
  });
}
