import { describe, expect, it } from "vite-plus/test";

import { closedTabsOf } from "./DoCodePanels.logic";

const tab = (id: string) => ({ id });

describe("closedTabsOf", () => {
  const wanted = [tab("panel-a"), tab("panel-b"), tab("plugin-c")];

  it("is what had a tab once and has none now, in the order the tabs are wanted", () => {
    expect(
      closedTabsOf(
        wanted,
        new Set(["panel-b"]),
        new Set(["panel-a", "panel-b", "plugin-c"]),
      ),
    ).toEqual([tab("panel-a"), tab("plugin-c")]);
  });

  it("leaves out a tab that is open, and one that never had a tab yet", () => {
    expect(
      closedTabsOf(wanted, new Set(["panel-a"]), new Set(["panel-a"])),
    ).toEqual([]);
    expect(closedTabsOf(wanted, new Set(), new Set())).toEqual([]);
  });

  it("leaves out what is no longer beside the thread, though it was closed", () => {
    expect(
      closedTabsOf([tab("panel-a")], new Set(), new Set(["panel-a", "gone"])),
    ).toEqual([tab("panel-a")]);
  });
});
