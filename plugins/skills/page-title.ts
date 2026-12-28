import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { getSkillsLibraryRoutePath, getSkillsRoutePath } from "@bb/client-core";
import { useQuery } from "@tanstack/react-query";
import { useService } from "@get-bb/plugin/app";
import { Skills } from "@get-bb/plugin/experimental";
import type { NavPanelProps } from "@get-bb/plugin/ui";
import { projectSkillsOptions, skillsQueryClient } from "./detail-queries";
import { useSkillsPage } from "./use-skills-page";

export function useSkillsPageTitle({ subPath }: NavPanelProps) {
  const { page } = useSkillsPage(subPath);
  const skills = useService(Skills);
  const client = skillsQueryClient(skills);
  const local = useQuery(
    {
      ...projectSkillsOptions(skills, PERSONAL_PROJECT_ID),
      enabled: page.kind === "skill",
      refetchOnMount: false,
      select: (data) =>
        page.kind === "skill"
          ? data.skills.find((skill) => skill.id === page.id)?.name
          : undefined,
    },
    client,
  );
  if (
    page.kind === "loading" ||
    page.kind === "no-marketplace" ||
    page.kind === "not-found"
  )
    return null;
  const library = page.kind === "library" || page.kind === "skill";
  const collection = library ? "My skills" : "Browse";
  if (!("id" in page))
    return { title: collection, windowTitle: collection + " · Skills" };
  const label =
    page.kind === "skill"
      ? (local.data ?? "Skill")
      : page.id.slice(page.id.lastIndexOf("/") + 1);
  return {
    breadcrumbs: [
      {
        label: collection,
        to: library ? getSkillsLibraryRoutePath() : getSkillsRoutePath(),
      },
      { label },
    ],
    windowTitle: label + " · Skills",
  };
}
