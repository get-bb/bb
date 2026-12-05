import { describe, expect, it } from "vite-plus/test";

import {
  AGENTS_SETTINGS_LABELS,
  AGENTS_SETTINGS_NAV,
  isAgentsSettingsPath,
} from "./settingsNav";

describe("Agents' settings pages", () => {
  it("lists every named page once: Models and sign-ins first, the rest under You or Workspace", () => {
    const listed = [
      "/settings/models",
      ...AGENTS_SETTINGS_NAV.flatMap((group) =>
        group.items.map((item) => item.to),
      ),
    ];
    expect(AGENTS_SETTINGS_NAV.map((group) => group.heading)).toEqual([
      "You",
      "Workspace",
    ]);
    expect([...listed].sort()).toEqual(
      Object.keys(AGENTS_SETTINGS_LABELS).sort(),
    );
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("tells its own paths from the general settings' paths", () => {
    expect(isAgentsSettingsPath("/settings/memory")).toBe(true);
    expect(isAgentsSettingsPath("/settings/memory/")).toBe(true);
    expect(isAgentsSettingsPath("/settings/general")).toBe(false);
    expect(isAgentsSettingsPath("/settings/toString")).toBe(false);
  });
});
