import { describe, expect, it } from "vitest";
import { receivePageMessage } from "./receive-page-message";

const SERVER = "https://bee.getbb.app";
const THREAD = `${SERVER}/projects/proj_1/threads/thr_1`;
const HOME = `${SERVER}/`;
const FILE_PREVIEW = `${SERVER}/api/v1/file-previews/prv_1/index.html`;
const ENCODED_PREVIEW = `${SERVER}/%61pi/v1/file-previews/prv_1/index.html`;

const snapshot = (items: unknown[]) =>
  JSON.stringify({
    type: "chrome",
    snapshot: { revision: 1, colorScheme: "light", items },
  });
const toolbar = snapshot([
  {
    id: "sidebar-toggle",
    label: "Toggle sidebar",
    symbol: "sidebar.left",
    frame: { x: 12, y: 68, width: 36, height: 36 },
    hidden: false,
  },
]);
const cleared = snapshot([]);
const actionSheet = JSON.stringify({
  type: "action-sheet",
  sheet: { id: "sheet-0", entries: [{ id: "delete", label: "Delete" }] },
});
const badge = JSON.stringify({ type: "badge", count: 2 });

describe("receivePageMessage", () => {
  it("presents only for the main frame of a thread document", () => {
    for (const data of [toolbar, actionSheet]) {
      expect(
        receivePageMessage({ data, url: THREAD, isTopFrame: true }, SERVER).ok,
      ).toBe(true);
    }
  });

  it("refuses presentation from any other document and hands it back to clear or cancel", () => {
    for (const data of [toolbar, actionSheet]) {
      for (const url of [
        HOME,
        FILE_PREVIEW,
        ENCODED_PREVIEW,
        `${SERVER}/projects/proj_1/threads/%74hr_1`,
        "https://evil.example/projects/proj_1/threads/thr_1",
        "about:blank",
      ]) {
        const received = receivePageMessage(
          { data, url, isTopFrame: true },
          SERVER,
        );
        expect(received.ok).toBe(false);
        expect("refused" in received).toBe(true);
      }
      expect(
        receivePageMessage({ data, url: THREAD, isTopFrame: true }, null).ok,
      ).toBe(false);
    }
  });

  it("drops child-frame and unknown-frame messages without acting on them", () => {
    for (const data of [toolbar, actionSheet, cleared]) {
      for (const isTopFrame of [false, undefined]) {
        const received = receivePageMessage(
          {
            data,
            url: THREAD,
            ...(isTopFrame === undefined ? {} : { isTopFrame }),
          },
          SERVER,
        );
        expect(received.ok).toBe(false);
        expect("refused" in received).toBe(false);
      }
    }
  });

  it("lets any main-frame page clear the toolbar", () => {
    expect(
      receivePageMessage({ data: cleared, url: HOME, isTopFrame: true }, SERVER)
        .ok,
    ).toBe(true);
  });

  it("leaves the document rule off messages that predate it", () => {
    expect(
      receivePageMessage(
        { data: badge, url: FILE_PREVIEW, isTopFrame: false },
        SERVER,
      ).ok,
    ).toBe(true);
  });
});
