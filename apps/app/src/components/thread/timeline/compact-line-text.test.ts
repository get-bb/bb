import { describe, expect, it } from "vitest";
import {
  compactLineStart,
  compactLineText,
  lineStartsWithSenderTaskKey,
} from "./compact-line-text";

describe("compactLineText", () => {
  it("drops markdown syntax and keeps link text", () => {
    expect(
      compactLineText(
        "**[tasks]** BB-3 `Final`: see [the PR](https://example.com/pr/1)",
        [],
      ),
    ).toBe("[tasks] BB-3 Final: see the PR");
  });

  it("replaces mention ranges with their labels", () => {
    const text = "Ask @thread:thr_crew about it";
    expect(
      compactLineText(text, [
        {
          start: 4,
          end: 20,
          resource: { kind: "thread", threadId: "thr_crew", label: "BB-3" },
        },
      ]),
    ).toBe("Ask BB-3 about it");
  });
});

describe("compactLineStart", () => {
  it("keeps a prose first line", () => {
    expect(compactLineStart("Rebased onto main\n\n| a | b |")).toBe(0);
  });

  it.each([
    ["a code fence", "```diff\n- old\n+ new\n```\nTail line", "Tail line"],
    [
      "raw HTML",
      "<details>\n<summary>Log</summary>\nThe run passed",
      "The run passed",
    ],
    [
      "a table",
      "| suite | result |\n| --- | --- |\nAll suites pass",
      "All suites pass",
    ],
  ])("skips %s to the first prose line", (_name, text, prose) => {
    expect(text.slice(compactLineStart(text))).toBe(prose);
  });

  it("falls back to the first line when no prose follows", () => {
    expect(compactLineStart("```\nonly code\n```")).toBe(0);
  });
});

describe("lineStartsWithSenderTaskKey", () => {
  const title = "BB-3 Fix the login redirect loop on Safari";

  it.each([
    ["[tasks] BB-3 Final: ready", true],
    ["BB-3 Final: ready", true],
    ["BB-30 Final: ready", false],
    ["@thread:thr_bb7 Port the fix", false],
    ["[tasks] BB-7 Final: ready", false],
    ["UTF-8 decoding is fixed", false],
    ["SHA-256 hashes match", false],
  ])("%s owns its sender: %s", (text, owned) => {
    expect(lineStartsWithSenderTaskKey(text, title)).toBe(owned);
  });

  it("never hides a sender whose title has no task key", () => {
    expect(
      lineStartsWithSenderTaskKey(
        "UTF-8 decoding is fixed",
        "Fix UTF-8 decoding",
      ),
    ).toBe(false);
    expect(lineStartsWithSenderTaskKey("[tasks] BB-3 Final", "Captain")).toBe(
      false,
    );
  });
});
