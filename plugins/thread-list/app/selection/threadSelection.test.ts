// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { ThreadSelectionStore } from "./threadSelection.js";

const NONE = { metaKey: false, ctrlKey: false, shiftKey: false };
const META = { ...NONE, metaKey: true };
const SHIFT = { ...NONE, shiftKey: true };
const META_SHIFT = { ...META, shiftKey: true };

type SidebarFixtureRow =
  | string
  | readonly string[]
  | { environment: string; threadIds: readonly string[] };

function renderSidebar(rows: readonly SidebarFixtureRow[]): HTMLDivElement {
  const content = document.createElement("div");
  for (const row of rows) {
    if (typeof row === "string") {
      const link = document.createElement("a");
      link.dataset.sidebarThreadId = row;
      link.setAttribute("data-sidebar-thread-shortcut-target", "");
      content.append(link);
    } else if ("environment" in row) {
      const header = document.createElement("div");
      header.dataset.environment = row.environment;
      header.setAttribute(
        "data-sidebar-selection-thread-ids",
        row.threadIds.join(" "),
      );
      content.append(header);
    } else {
      const placeholder = document.createElement("div");
      placeholder.setAttribute(
        "data-sidebar-windowed-nav",
        row.map((threadId) => `${threadId}:proj`).join(" "),
      );
      content.append(placeholder);
    }
  }
  document.body.append(content);
  return content;
}

function row(threadId: string): Element {
  const element = document.querySelector(
    `[data-sidebar-thread-id="${threadId}"]`,
  );
  if (element === null) throw new Error(`missing row ${threadId}`);
  return element;
}

function environmentRow(environmentId: string): Element {
  const element = document.querySelector(
    `[data-environment="${environmentId}"]`,
  );
  if (element === null) throw new Error(`missing environment ${environmentId}`);
  return element;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("ThreadSelectionStore", () => {
  it("drops removed threads and forgets a removed range anchor", () => {
    renderSidebar(["a", "b", "c", "d"]);
    const store = new ThreadSelectionStore();
    store.handleClick("b", SHIFT, row("b"));
    store.handleClick("c", META_SHIFT, row("c"));
    store.remove(new Set(["c", "x"]));
    expect(store.getSelected()).toEqual(["b"]);
    store.handleClick("d", SHIFT, row("d"));
    expect(store.getSelected()).toEqual(["d"]);
  });

  it("seeds a cmd-shift-click selection with the open thread and toggles rows in list order", () => {
    renderSidebar(["a", "b", "c", "d"]);
    const store = new ThreadSelectionStore();
    store.setActiveThreadId("c");

    expect(store.handleClick("a", META_SHIFT, row("a"))).toBe(true);
    expect(store.getSelected()).toEqual(["a", "c"]);
    store.handleClick("d", META_SHIFT, row("d"));
    expect(store.getSelected()).toEqual(["a", "c", "d"]);
    store.handleClick("c", META_SHIFT, row("c"));
    expect(store.getSelected()).toEqual(["a", "d"]);
  });

  it("shift-selects the range from the anchor, including windowed rows that are not mounted", () => {
    renderSidebar(["a", ["b", "c"], "d", "e"]);
    const store = new ThreadSelectionStore();
    store.setActiveThreadId("a");

    expect(store.handleClick("d", SHIFT, row("d"))).toBe(true);
    expect(store.getSelected()).toEqual(["a", "b", "c", "d"]);
    store.handleClick("e", META_SHIFT, row("e"));
    store.handleClick("a", SHIFT, row("a"));
    expect(store.getSelected()).toEqual(["a", "b", "c", "d", "e"]);
  });

  it.each([false, true])(
    "selects a range within an overflow list (portaled: %s)",
    (portaled) => {
      const sidebar = renderSidebar(["main-a", "main-b"]);
      const overflow = renderSidebar(["a", ["b", "c"], "d"]);
      overflow.setAttribute("data-sidebar-overflow", "true");
      if (!portaled) sidebar.append(overflow);
      const other = renderSidebar(["other"]);
      other.setAttribute("data-sidebar-overflow", "true");
      const store = new ThreadSelectionStore();
      store.setScrollElement(sidebar);
      store.handleClick("a", NONE, row("a"));
      store.handleClick("d", SHIFT, row("d"));
      expect(store.getSelected()).toEqual(["a", "b", "c", "d"]);
      store.handleClick("main-a", NONE, row("main-a"));
      store.handleClick("main-b", SHIFT, row("main-b"));
      expect(store.getSelected()).toEqual(["main-a", "main-b"]);
    },
  );

  it("keeps a shift-click range inside the sidebar's scroll element", () => {
    renderSidebar(["outside"]);
    const sidebar = renderSidebar(["a", ["b"], "c"]);
    const store = new ThreadSelectionStore();
    store.setScrollElement(sidebar);
    store.handleClick("outside", NONE, row("outside"));
    store.handleClick("c", SHIFT, row("c"));
    expect(store.getSelected()).toEqual(["c"]);
    store.handleClick("a", NONE, row("a"));
    store.handleClick("c", SHIFT, row("c"));
    expect(store.getSelected()).toEqual(["a", "b", "c"]);
  });

  it("re-anchors on a plain click, which clears the selection and lets the row open", () => {
    renderSidebar(["a", "b", "c", "d"]);
    const store = new ThreadSelectionStore();
    store.handleClick("a", META_SHIFT, row("a"));
    store.handleClick("b", META_SHIFT, row("b"));

    expect(store.handleClick("c", NONE, row("c"))).toBe(false);
    expect(store.getSelected()).toEqual([]);
    store.handleClick("d", SHIFT, row("d"));
    expect(store.getSelected()).toEqual(["c", "d"]);
  });

  it("shift-selects through a collapsed environment row, including its threads", () => {
    renderSidebar([
      "a",
      { environment: "env", threadIds: ["b", "c"] },
      ["d", "e"],
      "f",
    ]);
    const store = new ThreadSelectionStore();
    store.handleClick("a", NONE, row("a"));
    store.handleClick("f", SHIFT, row("f"));
    expect(store.getSelected()).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("prefers a windowed placeholder's selection threads over its navigation rows", () => {
    const sidebar = renderSidebar(["a", "d"]);
    const placeholder = document.createElement("div");
    placeholder.setAttribute("data-sidebar-windowed-nav", "b:proj");
    placeholder.setAttribute("data-sidebar-selection-thread-ids", "b c");
    sidebar.insertBefore(placeholder, row("d"));
    const store = new ThreadSelectionStore();
    store.handleClick("a", NONE, row("a"));
    store.handleClick("d", SHIFT, row("d"));
    expect(store.getSelected()).toEqual(["a", "b", "c", "d"]);
  });

  it("selects an environment row's threads on shift-click, ranging from the anchor on either side", () => {
    renderSidebar([
      "a",
      "b",
      { environment: "env", threadIds: ["c", "d"] },
      "e",
    ]);
    const store = new ThreadSelectionStore();
    expect(
      store.handleGroupClick(["c", "d"], SHIFT, environmentRow("env")),
    ).toBe(true);
    expect(store.getSelected()).toEqual(["c", "d"]);

    store.handleClick("b", NONE, row("b"));
    store.handleGroupClick(["c", "d"], SHIFT, environmentRow("env"));
    expect(store.getSelected()).toEqual(["b", "c", "d"]);

    store.handleClick("e", NONE, row("e"));
    store.handleGroupClick(["c", "d"], SHIFT, environmentRow("env"));
    expect(store.getSelected()).toEqual(["c", "d", "e"]);
  });

  it("toggles an environment row's threads together and ranges from the whole row", () => {
    renderSidebar(["a", { environment: "env", threadIds: ["b", "c"] }, "d"]);
    const store = new ThreadSelectionStore();
    store.handleClick("d", META_SHIFT, row("d"));
    store.handleGroupClick(["b", "c"], META_SHIFT, environmentRow("env"));
    expect(store.getSelected()).toEqual(["b", "c", "d"]);

    store.handleClick("c", META_SHIFT, row("d"));
    expect(store.getSelected()).toEqual(["b", "d"]);
    store.handleGroupClick(["b", "c"], META_SHIFT, environmentRow("env"));
    expect(store.getSelected()).toEqual(["b", "c", "d"]);
    store.handleGroupClick(["b", "c"], META_SHIFT, environmentRow("env"));
    expect(store.getSelected()).toEqual(["d"]);

    store.handleGroupClick(["b", "c"], META_SHIFT, environmentRow("env"));
    store.handleClick("a", SHIFT, row("a"));
    expect(store.getSelected()).toEqual(["a", "b", "c"]);
  });

  it("leaves the selection alone on an environment row click without shift", () => {
    renderSidebar(["a", { environment: "env", threadIds: ["b"] }]);
    const store = new ThreadSelectionStore();
    store.handleClick("a", META_SHIFT, row("a"));
    expect(store.handleGroupClick(["b"], META, environmentRow("env"))).toBe(
      false,
    );
    expect(store.getSelected()).toEqual(["a"]);
  });
});
