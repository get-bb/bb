import { describe, expect, it } from "vitest";
import { receivePageMessage } from "./receive-page-message";

const chrome = JSON.stringify({
  type: "chrome",
  snapshot: { revision: 1, colorScheme: "light", items: [] },
});
const actionSheet = JSON.stringify({
  type: "action-sheet",
  sheet: { id: "sheet-0", entries: [{ id: "delete", label: "Delete" }] },
});
const badge = JSON.stringify({ type: "badge", count: 2 });

describe("receivePageMessage", () => {
  it("accepts native presentation only from the main frame", () => {
    for (const data of [chrome, actionSheet]) {
      expect(receivePageMessage({ data, isTopFrame: true }).ok).toBe(true);
      expect(receivePageMessage({ data, isTopFrame: false })).toMatchObject({
        ok: false,
      });
      expect(receivePageMessage({ data })).toMatchObject({ ok: false });
    }
  });

  it("leaves the frame rule off messages that predate it", () => {
    expect(receivePageMessage({ data: badge, isTopFrame: false }).ok).toBe(
      true,
    );
    expect(receivePageMessage({ data: badge }).ok).toBe(true);
  });
});
