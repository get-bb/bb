import type { SettingsSectionData } from "@/lib/settings-slots";

export const peopleSection: SettingsSectionData = {
  label: "People",
  icon: "UserRound",
  description: "Invite people to this bb and choose what they can do.",
  experiments: ["sharing"],
  search: {
    keywords: [
      "share",
      "sharing",
      "invite",
      "members",
      "team",
      "roles",
      "multiplayer",
      "access",
    ],
    settings: [],
  },
};
