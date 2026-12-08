import { describe, expect, it } from "vitest";

import { firstPartyPluginId } from "../src/plugin-icons";
import { SURFACE_GROUPS } from "../src/surfaces";

describe("SurfaceCard annotation navigation", () => {
  it("resolves every first-party example to a plugin in the first-party table", () => {
    const names = SURFACE_GROUPS.flatMap((group) =>
      group.surfaces.flatMap((surface) => surface.firstParty ?? []),
    );
    for (const name of new Set(names)) {
      expect(firstPartyPluginId(name), name).not.toBeNull();
    }
  });
});
