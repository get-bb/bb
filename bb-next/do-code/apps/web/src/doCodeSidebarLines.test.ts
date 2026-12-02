import { describe, expect, it } from "vite-plus/test";

import type { SidebarSection, SidebarThreadStatus } from "./components/Sidebar.logic";
import { isSandboxName, sidebarLineGroup, sidebarLineItems } from "./doCodeSidebarLines";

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
  const thread = (id: string, status: SidebarThreadStatus, section: SidebarSection = "active") => ({
    thread: { id, status },
    section,
  });
  const items = (threads: ReturnType<typeof thread>[]) =>
    sidebarLineItems({
      threads,
      keyOf: (one) => one.id,
      statusOf: (one) => one.status,
    }).map((item) => (item.kind === "marker" ? `[${item.marker}]` : `${item.key}:${item.section}`));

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
    expect(items([thread("a", "ready")])).toEqual(["[lines-completed]", "a:active"]);
    expect(items([])).toEqual([]);
  });
});

describe("isSandboxName", () => {
  it("tells a sandbox the app started from somebody's computer by its name", () => {
    expect(isSandboxName("sandbox")).toBe(true);
    expect(isSandboxName("Sandbox-7f3a")).toBe(true);
    expect(isSandboxName("bee")).toBe(false);
    expect(isSandboxName("sandboxer")).toBe(false);
  });
});
