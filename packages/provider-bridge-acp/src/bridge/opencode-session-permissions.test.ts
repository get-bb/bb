import { describe, expect, it } from "vitest";
import {
  bbOpenCodePermissionRules,
  mergeOpenCodePermissionRules,
} from "./opencode-session-permissions.js";

const directoryRule = {
  action: "external_directory",
  resource: "/extra/*",
  effect: "allow",
};

describe("OpenCode session permissions", () => {
  it.each(["accept-edits", "full"] as const)(
    "keeps Plan's edit deny by removing bb's blanket allow in %s mode",
    (permissionMode) => {
      const effect = permissionMode === "full" ? "allow" : "ask";
      expect(
        mergeOpenCodePermissionRules(
          [
            { action: "edit", resource: "*", effect: "allow" },
            { action: "edit", resource: "/custom/*", effect: "allow" },
            directoryRule,
          ],
          permissionMode,
          "plan",
        ),
      ).toEqual([
        { action: "shell", resource: "*", effect },
        { action: "webfetch", resource: "*", effect },
        { action: "external_directory", resource: "*", effect },
        { action: "edit", resource: "/custom/*", effect: "allow" },
        directoryRule,
      ]);
    },
  );

  it.each(["accept-edits", "full"] as const)(
    "keeps Build's edit allow in %s mode",
    (permissionMode) => {
      const effect = permissionMode === "full" ? "allow" : "ask";
      expect(bbOpenCodePermissionRules(permissionMode, "build")).toEqual([
        { action: "edit", resource: "*", effect: "allow" },
        { action: "shell", resource: "*", effect },
        { action: "webfetch", resource: "*", effect },
        { action: "external_directory", resource: "*", effect },
      ]);
    },
  );

  it("restores Build's edit allow after leaving Plan", () => {
    expect(
      mergeOpenCodePermissionRules(
        [{ action: "shell", resource: "*", effect: "allow" }],
        "full",
        "build",
      ),
    ).toEqual([
      { action: "edit", resource: "*", effect: "allow" },
      { action: "shell", resource: "*", effect: "allow" },
      { action: "webfetch", resource: "*", effect: "allow" },
      { action: "external_directory", resource: "*", effect: "allow" },
    ]);
  });
});
