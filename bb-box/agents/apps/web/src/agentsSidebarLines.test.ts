import { describe, expect, it } from "vite-plus/test";

import type {
  SidebarSection,
  SidebarThreadStatus,
} from "./components/Sidebar.logic";
import {
  sidebarLineEnd,
  sidebarLineGroup,
  sidebarLineItems,
} from "./agentsSidebarLines";

describe("sidebarLineGroup", () => {
  it("lists what waits on a person first, then what is at work, then the rest", () => {
    expect(sidebarLineGroup("approval")).toBe("needs-input");
    expect(sidebarLineGroup("input")).toBe("needs-input");
    expect(sidebarLineGroup("working")).toBe("working");
    expect(sidebarLineGroup("waiting")).toBe("working");
    expect(sidebarLineGroup("ready")).toBe("completed");
    expect(sidebarLineGroup("failed")).toBe("completed");
    expect(sidebarLineGroup("limited")).toBe("completed");
  });
});

describe("sidebarLineItems", () => {
  const thread = (
    id: string,
    status: SidebarThreadStatus,
    section: SidebarSection = "active",
  ) => ({
    thread: { id, status },
    section,
  });
  const items = (threads: ReturnType<typeof thread>[]) =>
    sidebarLineItems({
      threads,
      keyOf: (one) => one.id,
      statusOf: (one) => one.status,
    }).map((item) =>
      item.kind === "marker"
        ? `[${item.marker}]`
        : `${item.key}:${item.section}`,
    );

  it("groups the threads under a heading each, in the order they came in", () => {
    expect(
      items([
        thread("pinned-done", "ready", "pinned"),
        thread("a", "working"),
        thread("b", "ready"),
        thread("c", "input"),
        thread("d", "waiting", "working"),
        thread("e", "failed"),
        thread("f", "approval"),
      ]),
    ).toEqual([
      "[lines-needs-input]",
      "c:active",
      "f:active",
      "[lines-working]",
      "a:active",
      "d:working",
      "[lines-completed]",
      "pinned-done:pinned",
      "b:active",
      "e:active",
    ]);
  });

  it("has no heading for a group with nothing in it, and nothing for no threads", () => {
    expect(items([thread("a", "ready")])).toEqual([
      "[lines-completed]",
      "a:active",
    ]);
    expect(items([])).toEqual([]);
  });
});

describe("sidebarLineEnd", () => {
  it("ends a line at rest with the computer it works on, whatever the computer is called", () => {
    expect(sidebarLineEnd("ready", "bee")).toBe("computer");
    // bb box starts no sandboxes: a computer a person called "sandbox" is a computer.
    expect(sidebarLineEnd("ready", "sandbox")).toBe("computer");
    expect(sidebarLineEnd("ready", "Sandbox-7f3a")).toBe("computer");
    expect(sidebarLineEnd("ready", null)).toBeNull();
  });

  it("says what the thread waits on a person for, or that it failed, before where it works", () => {
    expect(sidebarLineEnd("approval", "bee")).toBe("approval");
    expect(sidebarLineEnd("input", null)).toBe("input");
    expect(sidebarLineEnd("failed", "bee")).toBe("failed");
    expect(sidebarLineEnd("limited", "bee")).toBe("failed");
    expect(sidebarLineEnd("working", "bee")).toBeNull();
    expect(sidebarLineEnd("waiting", "bee")).toBeNull();
  });
});
