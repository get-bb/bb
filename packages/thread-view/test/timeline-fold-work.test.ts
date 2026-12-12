import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("foldTimelineWork", () => {
  it("is written against the public plugin SDK alone, like any plugin's transform", () => {
    const source = readFileSync(
      new URL("../src/timeline-fold-work.ts", import.meta.url),
      "utf8",
    );
    const specifiers = [
      ...source.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g),
    ].map((match) => match[1]);
    expect(new Set(specifiers)).toEqual(new Set(["@get-bb/plugin-sdk"]));
  });
});
