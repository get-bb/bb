import { expect, it } from "vitest";
import { parseBrowserImportRecords } from "./browser-import";

it("reads persisted import records defensively", () => {
  expect(parseBrowserImportRecords(null)).toEqual({});
  expect(parseBrowserImportRecords("not json")).toEqual({});
  expect(
    parseBrowserImportRecords(
      JSON.stringify({
        chrome: {
          at: 5,
          profileName: "p",
          imported: 1,
          skipped: 0,
          skippedDomains: ["x", 3],
        },
        firefox: { at: "bad" },
      }),
    ),
  ).toEqual({
    chrome: {
      at: 5,
      profileName: "p",
      imported: 1,
      skipped: 0,
      skippedDomains: ["x"],
    },
  });
});
