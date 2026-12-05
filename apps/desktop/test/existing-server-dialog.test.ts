import { describe, expect, it } from "vitest";
import { renderExistingServerDialogHtml } from "../src/existing-server-dialog.js";

const NOW = new Date("2026-08-03T12:00:00.000Z");

const DETAILS = {
  dataDir: "/Users/example/.bb",
  entryPath: "/opt/bb/bb-app.js",
  pid: 4_242,
  startedAt: "2026-08-03T11:30:00.000Z",
  surface: "web",
  version: "0.34.0",
};

describe("renderExistingServerDialogHtml", () => {
  it("hides the stop option for a bb that cannot be identified", () => {
    const html = renderExistingServerDialogHtml({
      details: null,
      now: NOW,
      serverUrl: "http://127.0.0.1:38886",
    });

    expect(html).toContain('data-choice="connect"');
    expect(html).toContain('data-choice="quit"');
    expect(html).not.toContain('data-choice="replace"');
    expect(html).not.toContain("agent threads stop too");
  });

  it("escapes values that come from the running bb", () => {
    const html = renderExistingServerDialogHtml({
      details: { ...DETAILS, dataDir: '/tmp/<img src=x onerror="boom">' },
      now: NOW,
      serverUrl: "http://127.0.0.1:38886",
    });

    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img");
  });
});
