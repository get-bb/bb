import { describe, expect, it } from "vitest";
import { presentActionSheet, settleActionSheet } from "./action-sheet-presence";

const a = { page: "p1", id: "sheet-0" };
const b = { page: "p1", id: "sheet-1" };

describe("action sheet presence", () => {
  it("cancels the sheet a newer one displaces", () => {
    const first = presentActionSheet(null, a);
    expect(first.displaced).toBeNull();
    const second = presentActionSheet(first.visible, b);
    expect(second).toEqual({ visible: b, displaced: "sheet-0" });
  });

  it("ignores a late result from a displaced sheet so the visible one stays", () => {
    const { visible } = presentActionSheet(
      presentActionSheet(null, a).visible,
      b,
    );
    expect(settleActionSheet(visible, a)).toEqual({
      visible: b,
      report: false,
    });
    expect(settleActionSheet(visible, b)).toEqual({
      visible: null,
      report: true,
    });
  });

  it("does not answer a sheet from a page that has since reloaded", () => {
    const reloaded = { page: "p2", id: "sheet-0" };
    expect(presentActionSheet(a, reloaded).displaced).toBeNull();
    expect(settleActionSheet(reloaded, a)).toEqual({
      visible: reloaded,
      report: false,
    });
  });
});
