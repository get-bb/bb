import { describe, expect, it } from "vitest";
import { resolveProjectId } from "../commands/project-resolution.js";

describe("resolveProjectId", () => {
  const projects = [
    { id: "proj_rili", name: "rili" },
    { id: "proj_web", name: "WebApp" },
    { id: "proj_dup1", name: "shared" },
    { id: "proj_dup2", name: "shared" },
    { id: "personal", name: "Personal" },
  ];

  it("matches a project by ID", () => {
    expect(resolveProjectId(projects, "proj_rili")).toBe("proj_rili");
    expect(resolveProjectId(projects, "personal")).toBe("personal");
  });

  it("matches an unambiguous project name exactly or case-insensitively", () => {
    expect(resolveProjectId(projects, "rili")).toBe("proj_rili");
    expect(resolveProjectId(projects, "webapp")).toBe("proj_web");
  });

  it("rejects an ambiguous project name and lists matches", () => {
    expect(() => resolveProjectId(projects, "shared")).toThrow(
      "Project name 'shared' is ambiguous. Matches: shared (proj_dup1), shared (proj_dup2).",
    );
  });

  it("reports available projects when the name is not found", () => {
    expect(() => resolveProjectId(projects, "unknown")).toThrow(
      "Project 'unknown' was not found. Available projects: rili (proj_rili), WebApp (proj_web), shared (proj_dup1), shared (proj_dup2), Personal (personal).",
    );
  });
});
