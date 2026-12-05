import { describe, expect, it } from "vitest";
import { isCompactInputRow } from "./incoming-message-display";

describe("isCompactInputRow", () => {
  it("compacts a message another thread sent in", () => {
    expect(
      isCompactInputRow({
        initiator: "agent",
        presentation: "message",
        senderThreadId: "thr_crew",
      }),
    ).toBe(true);
  });

  it("compacts a message sent as a notification", () => {
    expect(
      isCompactInputRow({
        initiator: "user",
        presentation: "notification",
        senderThreadId: null,
      }),
    ).toBe(true);
  });

  it("keeps typed and plugin-relayed messages full", () => {
    expect(
      isCompactInputRow({
        initiator: "user",
        presentation: "message",
        senderThreadId: null,
      }),
    ).toBe(false);
  });

  it("leaves BB system messages and senderless agent messages alone", () => {
    expect(
      isCompactInputRow({
        initiator: "system",
        presentation: "notification",
        senderThreadId: null,
      }),
    ).toBe(false);
    expect(
      isCompactInputRow({
        initiator: "agent",
        presentation: "message",
        senderThreadId: null,
      }),
    ).toBe(false);
  });
});
