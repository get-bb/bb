import type { SettingsSectionSearch } from "../settings-section-search";

export const devicesSearch: SettingsSectionSearch = {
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
};
