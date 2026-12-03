import { describe, expect, it } from "vitest";
import { receivePageMessage } from "./receive-page-message";

const SERVER = "https://bee.getbb.app";
const APP_DOCUMENT = `${SERVER}/projects/proj_1/threads/thr_1`;
const FILE_PREVIEW = `${SERVER}/api/v1/file-previews/prv_1/index.html`;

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
  it("accepts native presentation from the app document's main frame", () => {
    for (const data of [chrome, actionSheet]) {
      expect(
        receivePageMessage(
          { data, url: APP_DOCUMENT, isTopFrame: true },
          SERVER,
        ).ok,
      ).toBe(true);
    }
  });

  it("rejects native presentation from a child frame or an unknown frame", () => {
    for (const data of [chrome, actionSheet]) {
      expect(
        receivePageMessage(
          { data, url: APP_DOCUMENT, isTopFrame: false },
          SERVER,
        ),
      ).toMatchObject({ ok: false });
      expect(
        receivePageMessage({ data, url: APP_DOCUMENT }, SERVER),
      ).toMatchObject({ ok: false });
    }
  });

  it("rejects native presentation from a raw file loaded as the main frame", () => {
    for (const data of [chrome, actionSheet]) {
      for (const url of [
        FILE_PREVIEW,
        `${SERVER}/api/v1/plugins/demo/http/page`,
        "https://evil.example/projects/proj_1/threads/thr_1",
        "about:blank",
      ]) {
        expect(
          receivePageMessage({ data, url, isTopFrame: true }, SERVER),
        ).toMatchObject({ ok: false });
      }
      expect(
        receivePageMessage({ data, url: APP_DOCUMENT, isTopFrame: true }, null),
      ).toMatchObject({ ok: false });
    }
  });

  it("leaves the document rule off messages that predate it", () => {
    expect(
      receivePageMessage(
        { data: badge, url: FILE_PREVIEW, isTopFrame: false },
        SERVER,
      ).ok,
    ).toBe(true);
    expect(
      receivePageMessage({ data: badge, url: FILE_PREVIEW }, null).ok,
    ).toBe(true);
  });
});
