import type { SettingsSectionData } from "@/lib/settings-slots";

export const devicesSection: SettingsSectionData = {
  label: "Devices",
  icon: "SquareUnlock02",
  description: "Sign in other browsers, phones and computers to this bb.",
  experiments: ["serverRoutes", "sharing"],
  search: {
    keywords: [
      "sign in",
      "sign out",
      "pairing code",
      "access",
      "revoke",
      "browsers",
      "lan",
      "tailscale",
    ],
    settings: [
      {
        title: "Sign in another device",
        keywords: ["pair", "qr code", "pairing code"],
      },
      { title: "Signed-in devices", keywords: ["revoke", "sign out"] },
    ],
  },
};
