import { describe, expect, it } from "vitest";
import { sortProjectsByFrecency } from "./project-frecency";

describe("sortProjectsByFrecency", () => {
  it("orders projects by descending frecencyScore and preserves original order on ties", () => {
    const projects = [
      { id: "proj_obsidian", name: "obsidian", frecencyScore: 0 },
      { id: "proj_margins", name: "margins", frecencyScore: 2.5 },
      { id: "proj_enzyme", name: "enzyme", frecencyScore: 0 },
      { id: "proj_bb", name: "bb", frecencyScore: 8.4 },
      { id: "proj_tied", name: "tied", frecencyScore: 2.5 },
    ];

    expect(sortProjectsByFrecency(projects).map((p) => p.id)).toEqual([
      "proj_bb",
      "proj_margins",
      "proj_tied",
      "proj_obsidian",
      "proj_enzyme",
    ]);
  });
});
