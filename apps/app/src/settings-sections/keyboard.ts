import type { SettingsSectionData } from "@/lib/settings-slots";

export const keyboardSection: SettingsSectionData = {
  label: "Keyboard",
  icon: "SlidersHorizontal",
  ownedByOwner: "most",
  search: {
    keywords: ["shortcuts", "keybindings", "hotkeys", "keys"],
    settings: [
      {
        title: "Show keyboard hints when holding CMD / Control",
        keywords: ["badges", "shortcut hints"],
      },
    ],
  },
};
