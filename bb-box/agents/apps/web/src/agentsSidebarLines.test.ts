import { describe, expect, it } from "vite-plus/test";

import type { SidebarSection } from "./components/Sidebar.logic";
import { sidebarLineGroup, sidebarLineItems } from "./agentsSidebarLines";

// Noon on a Wednesday, in the machine's own time zone.
const now = new Date(2026, 11, 9, 12, 0, 0).getTime();
const hours = (count: number) => now - count * 60 * 60 * 1000;

describe("sidebarLineGroup", () => {
  it("puts a thread under the day it last changed, by the person's calendar", () => {
    expect(sidebarLineGroup("active", hours(1), now)).toBe("today");
    expect(sidebarLineGroup("active", hours(12), now)).toBe("today");
    expect(sidebarLineGroup("active", hours(13), now)).toBe("yesterday");
    expect(sidebarLineGroup("active", hours(36), now)).toBe("yesterday");
    expect(sidebarLineGroup("active", hours(37), now)).toBe("earlier");
  });

  it("lists the pinned on their own, and a time it cannot read, or ahead of the clock, as today", () => {
    expect(sidebarLineGroup("pinned", hours(100), now)).toBe("pinned");
    expect(sidebarLineGroup("active", Number.NaN, now)).toBe("today");
    expect(sidebarLineGroup("working", hours(-2), now)).toBe("today");
  });
});

describe("sidebarLineItems", () => {
  const thread = (
    id: string,
    hoursAgo: number,
    section: SidebarSection = "active",
  ) => ({
    thread: { id, at: hours(hoursAgo) },
    section,
  });
  const items = (threads: ReturnType<typeof thread>[]) =>
    sidebarLineItems({
      threads,
      keyOf: (one) => one.id,
      changedAtOf: (one) => one.at,
      now,
    }).map((item) =>
      item.kind === "marker"
        ? `[${item.marker}]`
        : `${item.key}:${item.section}`,
    );

  it("groups the threads by day under a label each, the latest change first", () => {
    expect(
      items([
        thread("pinned-old", 200, "pinned"),
        thread("pinned-new", 1, "pinned"),
        thread("a", 3),
        thread("b", 30),
        thread("c", 1),
        thread("d", 2, "working"),
        thread("e", 90),
        thread("f", 20),
      ]),
    ).toEqual([
      "[lines-pinned]",
      "pinned-old:pinned",
      "pinned-new:pinned",
      "[lines-today]",
      "c:active",
      "d:working",
      "a:active",
      "[lines-yesterday]",
      "f:active",
      "b:active",
      "[lines-earlier]",
      "e:active",
    ]);
  });

  it("has no label for a group with nothing in it, and nothing for no threads", () => {
    expect(items([thread("a", 50)])).toEqual(["[lines-earlier]", "a:active"]);
    expect(items([])).toEqual([]);
  });
});
