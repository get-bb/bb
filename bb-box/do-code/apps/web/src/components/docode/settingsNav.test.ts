import { describe, expect, it } from "vite-plus/test";

import {
  DO_CODE_SETTINGS_LABELS,
  DO_CODE_SETTINGS_NAV,
  isDoCodeSettingsPath,
} from "./settingsNav";

describe("Do Code's settings pages", () => {
  it("lists every named page once, under You or Workspace", () => {
    const listed = DO_CODE_SETTINGS_NAV.flatMap((group) =>
      group.items.map((item) => item.to),
    );
    expect(DO_CODE_SETTINGS_NAV.map((group) => group.heading)).toEqual([
      "You",
      "Workspace",
    ]);
    expect([...listed].sort()).toEqual(
      Object.keys(DO_CODE_SETTINGS_LABELS).sort(),
    );
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("tells its own paths from the general settings' paths", () => {
    expect(isDoCodeSettingsPath("/settings/memory")).toBe(true);
    expect(isDoCodeSettingsPath("/settings/memory/")).toBe(true);
    expect(isDoCodeSettingsPath("/settings/general")).toBe(false);
    expect(isDoCodeSettingsPath("/settings/toString")).toBe(false);
  });
});
