import { describe, expect, it, vi } from "vitest";
import { clampDialogContentHeight } from "../src/desktop-dialog-window.js";

vi.mock("electron", () => ({
  BrowserWindow: class {},
  screen: { getDisplayMatching: () => ({ workAreaSize: { height: 0 } }) },
}));

describe("clampDialogContentHeight", () => {
  it("clamps to the work area so the dialog never runs off a short display", () => {
    expect(
      clampDialogContentHeight({ contentHeight: 900, workAreaHeight: 600 }),
    ).toBe(520);
  });

  it("keeps a usable height when the work area is smaller than the margin", () => {
    expect(
      clampDialogContentHeight({ contentHeight: 900, workAreaHeight: 60 }),
    ).toBe(120);
  });
});
