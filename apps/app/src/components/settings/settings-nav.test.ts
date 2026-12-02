import { describe, expect, it } from "vitest";
import {
  filterSettingsNavSections,
  resolveSettingsRoute,
} from "./settings-nav";

describe("resolveSettingsRoute", () => {
  it.each([
    {
      pathname: "/settings/providers",
      activeSection: "providers",
      hasUnknownSection: false,
    },
    {
      pathname: "/settings/archived",
      activeSection: "archived",
      hasUnknownSection: false,
    },
    {
      pathname: "/settings/plugins",
      activeSection: "plugins",
      hasUnknownSection: false,
    },
  ])("resolves $pathname", ({ pathname, ...expected }) => {
    expect(resolveSettingsRoute({ pathname, search: "" })).toMatchObject(
      expected,
    );
  });
});

describe("filterSettingsNavSections", () => {
  it.each([
    {
      name: "hides Files without a daemon, helper access or file opener, and Devices without the Device sign-in experiment",
      hasDaemon: false,
      accessState: "unavailable",
      fileOpenerCount: 0,
      deviceSignIn: false,
      showsFiles: false,
      showsDevices: false,
    },
    {
      name: "shows Files when local helper access can be enabled, and Devices with the Device sign-in experiment",
      hasDaemon: false,
      accessState: "permission-required",
      fileOpenerCount: 0,
      deviceSignIn: true,
      showsFiles: true,
      showsDevices: true,
    },
  ] as const)("$name", ({ showsFiles, showsDevices, ...input }) => {
    const ids = filterSettingsNavSections(input).map((section) => section.id);
    expect(ids.includes("files")).toBe(showsFiles);
    expect(ids.includes("devices")).toBe(showsDevices);
    expect(ids).toContain("archived");
  });
});
