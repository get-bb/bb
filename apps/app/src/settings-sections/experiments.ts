import type { SettingsSectionData } from "@/lib/settings-slots";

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
        title: "Connect WebSockets",
        keywords: ["plugin calls", "machines", "events", "transport"],
      },
      {
        title: "Server move",
        keywords: ["migrate", "export", "import", "machine"],
      },
    ],
  },
};
