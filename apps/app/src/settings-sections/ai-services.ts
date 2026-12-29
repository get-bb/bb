import type { SettingsSectionData } from "@/lib/settings-slots";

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
