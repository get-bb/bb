import { makeThreadQueuedMessage } from "@bb/test-helpers/domain-fixtures";
import { describe, expect, it } from "vitest";
import {
  getQueuedMessagesDrawerHeight,
  QUEUED_MESSAGES_TIMELINE_RESERVE,
} from "@/components/promptbox/banner/queued-messages-layout";

const tenRows = Array.from({ length: 10 }, (_, index) =>
  makeThreadQueuedMessage({ id: `q_${index}`, waitingOn: null }),
);

function drawerHeight({
  viewportHeight = 2000,
  compactTouch = false,
  availableSurfaceHeight = null,
  queuedMessages = tenRows,
}: {
  viewportHeight?: number;
  compactTouch?: boolean;
  availableSurfaceHeight?: number | null;
  queuedMessages?: typeof tenRows;
}): number {
  return getQueuedMessagesDrawerHeight({
    queuedMessages,
    processingMessageId: null,
    viewport: { viewportHeight, compactTouch },
    availableSurfaceHeight,
  });
}

describe("getQueuedMessagesDrawerHeight", () => {
  it.each([
    { viewportHeight: 600, height: 198 },
    { viewportHeight: 1000, height: 300 },
    { viewportHeight: 2000, height: 360 },
  ])(
    "lets a long queue use 30% of a $viewportHeight px viewport, within 198-360 px",
    ({ viewportHeight, height }) => {
      expect(drawerHeight({ viewportHeight })).toBe(height);
    },
  );

  it("fits a short queue exactly instead of filling the cap", () => {
    expect(drawerHeight({ queuedMessages: tenRows.slice(0, 2) })).toBe(135);
  });

  it("ignores the composer pane budget on desktop", () => {
    expect(
      drawerHeight({ viewportHeight: 516, availableSurfaceHeight: 80 }),
    ).toBe(198);
    expect(
      drawerHeight({
        availableSurfaceHeight: 140,
        queuedMessages: tenRows.slice(0, 2),
      }),
    ).toBe(135);
  });

  it("keeps the viewport share on touch when the composer pane has room to spare", () => {
    expect(
      drawerHeight({
        viewportHeight: 1000,
        compactTouch: true,
        availableSurfaceHeight: 700,
      }),
    ).toBe(300);
  });

  it("leaves readable timeline space on touch when the keyboard shrinks the pane", () => {
    const availableSurfaceHeight = 260;
    const height = drawerHeight({
      viewportHeight: 516,
      compactTouch: true,
      availableSurfaceHeight,
    });
    expect(height).toBe(
      availableSurfaceHeight - QUEUED_MESSAGES_TIMELINE_RESERVE,
    );
  });

  it.each([194, 46, 0])(
    "keeps the chrome and one full touch row when the pane leaves %i px",
    (availableSurfaceHeight) => {
      expect(
        drawerHeight({
          viewportHeight: 300,
          compactTouch: true,
          availableSurfaceHeight,
        }),
      ).toBe(118);
    },
  );

  it("sizes touch rows and the group divider band between them", () => {
    expect(
      drawerHeight({ compactTouch: true, queuedMessages: tenRows.slice(0, 1) }),
    ).toBe(118);
    expect(
      drawerHeight({ compactTouch: true, queuedMessages: tenRows.slice(0, 2) }),
    ).toBe(211);
  });
});
