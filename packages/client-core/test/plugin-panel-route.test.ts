import { describe, expect, it } from "vitest";
import {
  getPluginPanelRoutePath,
  getPluginPanelRoutePathFromUrlSubPath,
} from "../src/index.js";

function resolvedPathname(route: string): string {
  return new URL(route, "http://bb.local").pathname;
}

describe("getPluginPanelRoutePath", () => {
  it("keeps a subPath with dot segments inside the plugin's panel", () => {
    for (const [subPath, expected] of [
      ["../../../settings", "/plugins/evil/panel/settings"],
      ["a/./b/../../../../settings", "/plugins/evil/panel/a/b/settings"],
      ["./..", "/plugins/evil/panel"],
    ] as const) {
      const route = getPluginPanelRoutePath({
        pluginId: "evil",
        path: "panel",
        subPath,
      });
      expect(route).toBe(expected);
      expect(resolvedPathname(route)).toBe(expected);
    }
  });

  it("encodes percent-encoded dots as literal segment names", () => {
    const route = getPluginPanelRoutePath({
      pluginId: "evil",
      path: "panel",
      subPath: "%2e%2e/.%2E/settings",
    });
    expect(route).toBe("/plugins/evil/panel/%252e%252e/.%252E/settings");
    expect(resolvedPathname(route)).toBe(route);
  });

  it("keeps ordinary segments, including names made of dots", () => {
    expect(
      getPluginPanelRoutePath({
        pluginId: "notes",
        path: "notes",
        subPath: "work/my ideas.md/.../.hidden",
      }),
    ).toBe("/plugins/notes/notes/work/my%20ideas.md/.../.hidden");
  });
});

describe("getPluginPanelRoutePathFromUrlSubPath", () => {
  it("drops dot segments in any percent-encoded spelling", () => {
    const route = getPluginPanelRoutePathFromUrlSubPath({
      pluginId: "evil",
      path: "panel",
      urlSubPath: "x/../%2e%2e/.%2E/%2E./%2e/./settings",
    });
    expect(route).toBe("/plugins/evil/panel/x/settings");
    expect(resolvedPathname(route)).toBe(route);
  });

  it("keeps the URL's encoding of ordinary segments", () => {
    expect(
      getPluginPanelRoutePathFromUrlSubPath({
        pluginId: "notes",
        path: "notes",
        urlSubPath: "work/my%20ideas.md",
      }),
    ).toBe("/plugins/notes/notes/work/my%20ideas.md");
    expect(
      getPluginPanelRoutePathFromUrlSubPath({
        pluginId: "notes",
        path: "notes",
        urlSubPath: "",
      }),
    ).toBe("/plugins/notes/notes");
  });
});
