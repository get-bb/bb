import { describe, expect, it } from "vitest";
import { visibleServerPanel } from "./dashboard-live-state.js";

describe("dashboard live state", () => {
  it("hides a stale setup panel as soon as pairing completes", () => {
    expect(visibleServerPanel(true, "setup")).toBe("none");
    expect(visibleServerPanel(false, "setup")).toBe("setup");
    expect(visibleServerPanel(true, "repair")).toBe("repair");
  });
});
