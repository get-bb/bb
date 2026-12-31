import type { SettingsSectionData } from "@/lib/settings-slots";

export const projectsSection: SettingsSectionData = {
  label: "Projects",
  icon: "FolderGit",
  layout: "own-header",
  search: {
    keywords: ["repositories", "folders", "workspaces"],
    settings: [],
  },
};
