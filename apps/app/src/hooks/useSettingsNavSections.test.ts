import { describe, expect, it } from "vitest";
import { filterSettingsNavSections } from "./useSettingsNavSections";
import { CORE_SETTINGS_SECTIONS } from "@/test/fixtures/settings-sections";

describe("filterSettingsNavSections", () => {
  it.each([
    {
      name: "hides Files without a daemon, helper access or file opener, and Devices without the serverRoutes experiment",
      hasDaemon: false,
      accessState: "unavailable",
      fileOpenerCount: 0,
      serverRoutes: false,
      showsFiles: false,
      showsDevices: false,
    },
    {
      name: "shows Files when local helper access can be enabled, and Devices with the serverRoutes experiment",
      hasDaemon: false,
      accessState: "permission-required",
      fileOpenerCount: 0,
      serverRoutes: true,
      showsFiles: true,
      showsDevices: true,
    },
  ] as const)(
    "$name",
    ({ showsFiles, showsDevices, serverRoutes, ...input }) => {
      const ids = filterSettingsNavSections({
        ...input,
        experiments: { serverRoutes },
        sections: CORE_SETTINGS_SECTIONS,
      }).map((section) => section.id);
      expect(ids.includes("files")).toBe(showsFiles);
      expect(ids.includes("devices")).toBe(showsDevices);
      expect(ids).toContain("archived");
    },
  );
});
