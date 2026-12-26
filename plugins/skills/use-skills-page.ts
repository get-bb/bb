import { useObserve, useService } from "@get-bb/plugin/app";
import { SkillsScreen } from "./contract";
import { parseSkillsPage, type SkillsPage } from "./routes";

export function useSkillsPage(subPath: string): {
  page: SkillsPage;
  marketplace: boolean;
} {
  const page = parseSkillsPage(subPath);
  const found = useObserve(useService(SkillsScreen).marketplace());
  const marketplace = "data" in found && found.data === true;
  if (page.kind !== "browse" && page.kind !== "registry")
    return { page, marketplace };
  if (found.status === "loading")
    return { page: { kind: "loading" }, marketplace };
  if (marketplace) return { page, marketplace };
  return {
    page: subPath === "" ? { kind: "library" } : { kind: "no-marketplace" },
    marketplace,
  };
}
