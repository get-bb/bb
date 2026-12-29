import type { SettingsSectionData } from "./contract";

export const providersSection: SettingsSectionData = {
  label: "Providers",
  icon: "Bot",
  ownedByOwner: "all",
  search: {
    keywords: ["agents", "models"],
    settings: [
      {
        title: "Allow faster service tiers",
        keywords: ["fast mode", "priority", "speed"],
      },
      {
        title: "Release idle agent sessions",
        keywords: ["memory", "RAM", "timeout", "retention", "cleanup"],
      },
    ],
  },
};

export const aiServicesSection: SettingsSectionData = {
  label: "AI services",
  icon: "AiBrain01",
  ownedByOwner: "all",
  description:
    "Choose services for thread titles, commit messages, and voice input. Automatic prefers bb cloud, then other available services. A service you choose stays selected.",
  search: {
    keywords: ["bb cloud", "llm"],
    settings: [
      {
        title: "Thread titles",
        keywords: ["naming", "branch names", "generate"],
      },
      { title: "Commit messages", keywords: ["git", "generate"] },
      {
        title: "Voice input",
        keywords: ["transcription", "dictation", "microphone", "speech"],
      },
    ],
  },
};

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

export const archivedSection: SettingsSectionData = {
  label: "Archived threads",
  icon: "Archive",
  search: {
    keywords: ["archive", "restore", "unarchive"],
    settings: [],
  },
};
