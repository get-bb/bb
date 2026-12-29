import type { SettingsSectionData } from "@/lib/settings-slots";

export const environmentVariablesSection: SettingsSectionData = {
  label: "Environment variables",
  icon: "Lock",
  ownedByOwner: "all",
  search: {
    keywords: ["env", "secrets", "tokens", "gh_token"],
    settings: [],
  },
};
