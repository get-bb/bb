import { describe, expect, it } from "vite-plus/test";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { resolveThreadDetailsCardLayout } from "./threadDetailsCardLayout";

describe("chat canvas layout", () => {
  it("centers chat in the whole container", () => {
    expect(
      resolveChatCanvasLayout({
        container: { width: 1344, height: 900 },
        composerHeight: 180,
      }).chat,
    ).toEqual({ left: 288, width: 768, insetStart: 0, insetEnd: 0 });
    expect(
      resolveChatCanvasLayout({
        container: { width: 390, height: 900 },
        padding: 12,
      }).chat,
    ).toEqual({ left: 12, width: 366, insetStart: 0, insetEnd: 0 });
  });
});

describe("workspace card beside chat", () => {
  // do-code: the card is 240px wide, 12px in from the panel's edge, and the column keeps 16px
  // clear of it.
  const withCard = (width: number, maxChatWidth = 736) =>
    resolveChatCanvasLayout({
      container: { width, height: 900 },
      maxChatWidth,
      composerHeight: 180,
      detailsCard: { left: width - 252, right: width - 12, bottom: 400 },
    });
  it("keeps chat centered while the card fits beside it", () => {
    expect(withCard(1272).chat).toEqual({
      left: 268,
      width: 736,
      insetStart: 0,
      insetEnd: 0,
    });
  });
  it("narrows chat on the panel's centre line rather than moving it", () => {
    expect(withCard(1271).chat).toEqual({
      left: 268,
      width: 735,
      insetStart: 220,
      insetEnd: 220,
    });
    expect(withCard(1196).chat).toEqual({
      left: 268,
      width: 660,
      insetStart: 220,
      insetEnd: 220,
    });
    expect(withCard(1136).chat).toEqual({
      left: 268,
      width: 600,
      insetStart: 220,
      insetEnd: 220,
    });
  });
  it("moves chat left only once a centred column would be too narrow to read", () => {
    expect(withCard(1135).chat).toEqual({
      left: 267,
      width: 600,
      insetStart: 219,
      insetEnd: 220,
    });
    expect(withCard(1088).chat).toEqual({
      left: 220,
      width: 600,
      insetStart: 172,
      insetEnd: 220,
    });
  });
  it("keeps a readable column clear of the card at every width where the card fits", () => {
    for (let width = 956; width <= 1440; width++) {
      const container = { width, height: 900 };
      const card = resolveThreadDetailsCardLayout({
        container,
        lane: { padding: 48, minChatWidth: 640 },
      })!;
      const chat = withCard(width).chat;
      expect(chat.left).toBeGreaterThanOrEqual(48);
      expect(chat.width).toBeGreaterThanOrEqual(600);
      expect(card.x - chat.left - chat.width).toBeGreaterThanOrEqual(16);
      // On the centre line wherever a 600px column fits there.
      if (width >= 1136) expect(chat.left + chat.width / 2).toBe(width / 2);
    }
  });
  it("lets a full-width chat take all the room left of the card", () => {
    expect(withCard(1191, 10_000).chat).toEqual({
      left: 48,
      width: 875,
      insetStart: 0,
      insetEnd: 220,
    });
  });
});
