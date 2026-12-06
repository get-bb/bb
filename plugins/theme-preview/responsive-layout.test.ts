import { describe, expect, it } from "vitest";

import {
  frameCompositionForWidth,
  INFO_PANEL_WIDTH,
  SIDEBAR_WIDTH,
  THREAD_COMFORTABLE_WIDTH,
  THREAD_MIN_WIDTH,
} from "./responsive-layout";

describe("Theme Preview responsive layout", () => {
  it("derives every composition threshold from the mock's natural panel widths", () => {
    expect(frameCompositionForWidth(THREAD_MIN_WIDTH)).toEqual({
      sidebar: false,
      infoPanel: false,
      splitColumns: false,
      narrow: true,
    });
    const sidebarJoin = SIDEBAR_WIDTH + THREAD_MIN_WIDTH;
    expect(frameCompositionForWidth(sidebarJoin - 1).sidebar).toBe(false);
    expect(frameCompositionForWidth(sidebarJoin).sidebar).toBe(true);
    const splitJoin = SIDEBAR_WIDTH + 2 * THREAD_MIN_WIDTH;
    expect(frameCompositionForWidth(splitJoin - 1).splitColumns).toBe(false);
    expect(frameCompositionForWidth(splitJoin).splitColumns).toBe(true);
    const infoJoin =
      SIDEBAR_WIDTH + THREAD_COMFORTABLE_WIDTH + INFO_PANEL_WIDTH;
    expect(infoJoin).toBeGreaterThan(splitJoin);
    expect(frameCompositionForWidth(infoJoin - 1).infoPanel).toBe(false);
    expect(frameCompositionForWidth(infoJoin)).toEqual({
      sidebar: true,
      infoPanel: true,
      splitColumns: true,
      narrow: false,
    });
  });
});
