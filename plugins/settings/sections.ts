import type { SettingsSectionData } from "./contract";

export const experimentsSection: SettingsSectionData = {
  label: "Experiments",
  icon: "Beaker",
  ownedByOwner: "all",
  search: {
    keywords: ["beta", "preview", "labs", "feature flags"],
    settings: [
      { title: "Early adopter", keywords: ["beta", "opt in", "preview"] },
      {
        title: "Sidebar pagination",
        keywords: ["custom", "thread list", "desktop", "mobile", "load more"],
      },
      {
        title: "Faster timelines",
        keywords: ["speed", "slow", "long thread", "cache"],
      },
      {
        title: "Server performance diagnostics",
        keywords: ["cpu profile", "logs"],
      },
      {
        title: "Server move",
        keywords: ["migrate", "export", "import", "machine"],
      },
    ],
  },
};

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
