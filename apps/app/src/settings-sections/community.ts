import type { SettingsSectionData } from "@/lib/settings-slots";

export const communitySection: SettingsSectionData = {
  label: "Help & community",
  icon: "MessageSquare",
  search: {
    keywords: ["help", "support", "feedback"],
    settings: [
      {
        title: "Setup guide",
        keywords: ["onboarding", "getting started", "welcome"],
      },
      {
        title: "Report a bug",
        keywords: ["issue", "feedback", "github", "problem"],
      },
      { title: "Discord", keywords: ["chat", "support"] },
      {
        title: "GitHub",
        keywords: ["issues", "source code", "bug report", "releases"],
      },
    ],
  },
};
