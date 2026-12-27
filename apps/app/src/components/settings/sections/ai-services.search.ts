import type { SettingsSectionSearch } from "../settings-section-search";

export const aiServicesSearch: SettingsSectionSearch = {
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
};
