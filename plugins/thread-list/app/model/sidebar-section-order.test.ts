import { describe, expect, it } from "vitest";
import {
  applyVisibleSidebarSectionOrder,
  buildSidebarEntitySectionId,
  insertSidebarSectionAfter,
  normalizeSidebarSectionOrder,
  reorderSidebarSectionOrder,
} from "./sidebar-section-order.js";

describe("normalizeSidebarSectionOrder", () => {
  const projectA = buildSidebarEntitySectionId("project", "a");
  const projectB = buildSidebarEntitySectionId("project", "b");

  it("expands the legacy aggregate section without changing its placement", () => {
    expect(
      normalizeSidebarSectionOrder({
        storedOrder: ["threads", "projects", "pinned"],
        entitySectionIds: [projectA, projectB],
        legacyEntityAnchor: "projects",
        hasPinnedSection: true,
      }),
    ).toEqual(["threads", projectA, projectB, "pinned"]);
  });

  it("preserves a free mixed order of built-ins and entities", () => {
    expect(
      normalizeSidebarSectionOrder({
        storedOrder: [projectB, "pinned", "threads", projectA],
        entitySectionIds: [projectA, projectB],
        legacyEntityAnchor: "projects",
        hasPinnedSection: true,
      }),
    ).toEqual([projectB, "pinned", "threads", projectA]);
  });

  it("drops removed entities and appends new ones after existing entities", () => {
    const projectC = buildSidebarEntitySectionId("project", "c");
    expect(
      normalizeSidebarSectionOrder({
        storedOrder: ["project:removed", "threads", projectB],
        entitySectionIds: [projectA, projectB, projectC],
        legacyEntityAnchor: "projects",
        hasPinnedSection: true,
      }),
    ).toEqual(["pinned", "threads", projectB, projectA, projectC]);
  });

  it("drops a stored Threads section when it is not available", () => {
    expect(
      normalizeSidebarSectionOrder({
        storedOrder: [projectA, "threads", projectB],
        entitySectionIds: [projectA, projectB],
        legacyEntityAnchor: "projects",
        hasPinnedSection: true,
        hasThreadsSection: false,
      }),
    ).toEqual(["pinned", projectA, projectB]);
  });

  it("uses the same reconciliation for sections", () => {
    const section = buildSidebarEntitySectionId("section", "work");
    expect(
      normalizeSidebarSectionOrder({
        storedOrder: ["pinned", "sections", "threads"],
        entitySectionIds: [section],
        legacyEntityAnchor: "sections",
        hasPinnedSection: true,
      }),
    ).toEqual(["pinned", section, "threads"]);
  });
});

describe("reorderSidebarSectionOrder", () => {
  it("moves any entity or built-in section through the shared order", () => {
    expect(
      reorderSidebarSectionOrder({
        activeId: "threads",
        overId: "project:a",
        order: ["pinned", "project:a", "project:b", "threads"],
      }),
    ).toEqual(["pinned", "threads", "project:a", "project:b"]);
  });

  it("rejects ids outside the top-level section contract", () => {
    expect(
      reorderSidebarSectionOrder({
        activeId: "thread:a",
        overId: "project:a",
        order: ["project:a", "threads"],
      }),
    ).toBeNull();
  });
});

describe("insertSidebarSectionAfter", () => {
  const sectionA = buildSidebarEntitySectionId("section", "a");
  const sectionB = buildSidebarEntitySectionId("section", "b");
  const created = buildSidebarEntitySectionId("section", "created");

  it("places the created section directly after its anchor", () => {
    expect(
      insertSidebarSectionAfter({
        storedOrder: ["pinned", "sections", "threads"],
        entitySectionIds: [sectionA, sectionB],
        legacyEntityAnchor: "sections",
        anchorSectionId: sectionA,
        sectionId: created,
      }),
    ).toEqual(["pinned", sectionA, created, sectionB, "threads"]);
  });

  it("places the created section after a built-in anchor", () => {
    expect(
      insertSidebarSectionAfter({
        storedOrder: ["pinned", "sections", "threads"],
        entitySectionIds: [sectionA],
        legacyEntityAnchor: "sections",
        anchorSectionId: "pinned",
        sectionId: created,
      }),
    ).toEqual(["pinned", created, sectionA, "threads"]);
  });

  it("moves an already stored section next to its anchor", () => {
    expect(
      insertSidebarSectionAfter({
        storedOrder: ["pinned", created, sectionA, sectionB, "threads"],
        entitySectionIds: [sectionA, sectionB],
        legacyEntityAnchor: "sections",
        anchorSectionId: sectionB,
        sectionId: created,
      }),
    ).toEqual(["pinned", sectionA, sectionB, created, "threads"]);
  });

  it("keeps the stored order when the anchor is from another mode", () => {
    expect(
      insertSidebarSectionAfter({
        storedOrder: ["pinned", "sections", "threads"],
        entitySectionIds: [sectionA],
        legacyEntityAnchor: "sections",
        anchorSectionId: buildSidebarEntitySectionId("project", "a"),
        sectionId: created,
      }),
    ).toBeNull();
  });
});

describe("applyVisibleSidebarSectionOrder", () => {
  it("saves a new section moved below Threads when deleted sections are still stored", () => {
    const created = buildSidebarEntitySectionId("section", "created");
    const storedOrder = ["pinned", "threads", "section:deleted"];
    const normalize = (order: readonly string[]) =>
      normalizeSidebarSectionOrder({
        storedOrder: order,
        entitySectionIds: [created],
        legacyEntityAnchor: "sections",
        hasPinnedSection: true,
      });
    expect(normalize(storedOrder)).toEqual(["pinned", created, "threads"]);

    const nextOrder = applyVisibleSidebarSectionOrder({
      storedOrder,
      nextVisibleOrder: ["pinned", "threads", created],
      entitySectionIds: [created],
      entityKind: "section",
      legacyEntityAnchor: "sections",
    });

    expect(nextOrder).toEqual([
      "pinned",
      "threads",
      "section:deleted",
      created,
    ]);
    expect(normalize(nextOrder ?? storedOrder)).toEqual([
      "pinned",
      "threads",
      created,
    ]);
  });

  it("returns null when the stored order already matches", () => {
    expect(
      applyVisibleSidebarSectionOrder({
        storedOrder: ["pinned", "threads", "section:a"],
        nextVisibleOrder: ["pinned", "threads", "section:a"],
        entitySectionIds: ["section:a"],
        entityKind: "section",
        legacyEntityAnchor: "sections",
      }),
    ).toBeNull();
  });

  it("retains hidden, pinned, and disconnected slots when visible groups move", () => {
    expect(
      applyVisibleSidebarSectionOrder({
        storedOrder: [
          "pinned",
          "project:a",
          "project:b",
          "project:offline",
          "project:c",
          "threads",
        ],
        nextVisibleOrder: ["project:c", "project:a", "threads"],
        entitySectionIds: ["project:a", "project:b", "project:c"],
        entityKind: "project",
        legacyEntityAnchor: "projects",
      }),
    ).toEqual([
      "pinned",
      "project:c",
      "project:b",
      "project:offline",
      "project:a",
      "threads",
    ]);
  });
});
