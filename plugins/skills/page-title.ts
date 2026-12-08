import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { getSkillsLibraryRoutePath, getSkillsRoutePath } from "@bb/client-core";
import { useQuery } from "@tanstack/react-query";
import { useSdk, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import {
  projectSkillsOptions,
  registryEntryOptions,
  skillsQueryClient,
} from "./detail-queries";
import { parseSkillsPage } from "./routes";

export function useSkillsPageTitle({ subPath }: PluginNavPanelProps) {
  const page = parseSkillsPage(subPath);
  const sdk = useSdk();
  const client = skillsQueryClient(sdk);
  const local = useQuery(
    {
      ...projectSkillsOptions(sdk, PERSONAL_PROJECT_ID),
      enabled: page.kind === "skill",
      refetchOnMount: false,
      select: (data) =>
        page.kind === "skill"
          ? data.skills.find((skill) => skill.id === page.id)?.name
          : undefined,
    },
    client,
  );
  const registry = useQuery(
    registryEntryOptions(sdk, page.kind === "registry" ? page.id : undefined),
    client,
  );
  if (page.kind === "not-found") return null;
  const library = page.kind === "library" || page.kind === "skill";
  const collection = library ? "My skills" : "Browse";
  if (!("id" in page))
    return { title: collection, windowTitle: collection + " · Skills" };
  const label =
    page.kind === "skill"
      ? (local.data ?? "Skill")
      : (registry.data?.name ?? "Registry skill");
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
