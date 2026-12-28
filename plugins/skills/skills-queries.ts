import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeleteSkillRequest, SkillSummary } from "@bb/server-contract";
import { useService } from "@get-bb/plugin/app";
import { Skills } from "@get-bb/plugin/experimental";
import {
  projectSkillsQueryKey,
  projectSkillsOptions,
  type SkillCalls,
} from "./detail-queries";
const skillFilesQueryKey = (projectId: string, skillId: string) =>
  ["skillFiles", projectId, skillId] as const;
const skillContentQueryKey = (
  projectId: string,
  skillId: string,
  path: string,
) => ["skillContent", projectId, skillId, path] as const;

export function useProjectSkills(projectId: string) {
  const skills = useService(Skills);
  return useQuery({
    ...projectSkillsOptions(skills, projectId),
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
  const skills = useService(Skills);
  return useQuery({
    queryKey: skillContentQueryKey(projectId, skill.id, path),
    queryFn: ({ signal }) =>
      skills.getContent({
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
  skills: SkillCalls,
  queryClient: ReturnType<typeof useQueryClient>,
  projectId: string,
  skill: SkillSummary,
): void {
  void queryClient.prefetchQuery({
    queryKey: skillFilesQueryKey(projectId, skill.id),
    queryFn: ({ signal }) =>
      skills.listFiles({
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
      skills.getContent({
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
  const skills = useService(Skills);
  return useQuery({
    queryKey: skillFilesQueryKey(projectId, skill.id),
    queryFn: ({ signal }) =>
      skills.listFiles({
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
  const skills = useService(Skills);
  const queryClient = useQueryClient();
  return useMutation({
    onError: () => toast.error("Failed to delete skill."),
    mutationFn: (body: DeleteSkillRequest) =>
      skills.remove({ projectId, ...body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: projectSkillsQueryKey(projectId),
      });
    },
  });
}
