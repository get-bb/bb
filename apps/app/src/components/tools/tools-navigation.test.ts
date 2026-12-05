import { describe, expect, it } from "vitest";
import {
  resolveToolsActivePage,
  resolveToolsBreadcrumbs,
} from "./tools-navigation";

describe("resolveToolsActivePage", () => {
  it.each([
    ["/plugins", "", "plugins-browse"],
    ["/plugins", "?view=installed", "plugins-installed"],
    ["/plugins/github", "", "plugins-browse"],
    ["/plugins/github", "?view=installed", "plugins-installed"],
  ])("marks %s%s as %s", (pathname, search, expected) => {
    expect(resolveToolsActivePage(pathname, search)).toBe(expected);
  });
});

describe("resolveToolsBreadcrumbs", () => {
  it("does not claim plugin panel routes", () => {
    expect(resolveToolsBreadcrumbs("/plugins/bb--skills/library")).toBeNull();
  });
});
