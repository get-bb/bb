import { describe, expect, it } from "vitest";

import anatomy from "../src/anatomy-manifest.json";
import { SURFACE_GROUPS, SURFACES_BY_ID } from "../src/surfaces";
import { ANATOMY_RENDERER_KEYS } from "../src/wireframes";

const groupById = new Map(SURFACE_GROUPS.map((group) => [group.id, group]));

function surfaceIds(groupId: string): string[] {
  return (groupById.get(groupId as never)?.surfaces ?? []).map(
    (surface) => surface.id,
  );
}

describe("product-map surfaces", () => {
  it("has globally unique surface ids", () => {
    const all = SURFACE_GROUPS.flatMap((group) =>
      group.surfaces.map((surface) => surface.id),
    );
    expect(new Set(all).size).toBe(all.length);
    expect(SURFACES_BY_ID.size).toBe(all.length);
  });

  it("renders every anatomy-manifest region and nothing else", () => {
    for (const area of [
      "appSidebar",
      "sidebarFooter",
      "messageActionBar",
    ] as const) {
      expect([...ANATOMY_RENDERER_KEYS[area]].sort()).toEqual(
        [...anatomy[area]].sort(),
      );
    }
  });

  it("ties every deterministic fixture contract to its visual surface group", () => {
    for (const [surfaceId, contract] of Object.entries(
      anatomy.surfaceFixtures,
    )) {
      const group = groupById.get(contract.groupId as never);
      expect(
        group,
        `${surfaceId}: unknown group ${contract.groupId}`,
      ).toBeDefined();
      expect(
        group?.surfaces.some((surface) => surface.id === surfaceId),
        `${surfaceId}: missing from ${contract.groupId}`,
      ).toBe(true);
      expect(["anchor", "state", "flow"]).toContain(contract.fidelity);
      expect(contract.responsiveStrategy).toBe("scale-together");
      expect(contract.sources.length).toBeGreaterThan(0);
    }
  });

  it("clusters every headless surface into exactly one named section", () => {
    const headless = groupById.get("headless" as never);
    const sectioned = (headless?.sections ?? []).flatMap(
      (section) => section.surfaceIds,
    );
    expect([...sectioned].sort()).toEqual(surfaceIds("headless").sort());
    expect(new Set(sectioned).size).toBe(sectioned.length);
    expect(surfaceIds("headless")).toEqual(sectioned);
  });
});

describe("surface cross-references", () => {
  it("points every [label](id) at a real surface", () => {
    const dangling: string[] = [];
    for (const group of SURFACE_GROUPS) {
      for (const surface of group.surfaces) {
        for (const copy of [surface.summary, ...surface.bullets]) {
          for (const [, id] of copy.matchAll(/\[[^\]]+\]\(([a-z0-9-]+)\)/g)) {
            if (!SURFACES_BY_ID.has(id)) {
              dangling.push(`${surface.id}: "${id}"`);
            }
            if (id === surface.id) {
              dangling.push(`${surface.id}: references itself`);
            }
          }
        }
      }
    }
    expect(dangling).toEqual([]);
  });
});
