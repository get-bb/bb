import { describe, expect, it } from "vitest";
import { extractThinkingStatusLine } from "../src/index.js";

describe("extractThinkingStatusLine", () => {
  it("keeps cleaning the first useful line of plain output and skips fenced content", () => {
    expect(
      extractThinkingStatusLine("\n  \n> Reviewing [changes](link)\nmore"),
    ).toBe("Reviewing changes");
    expect(extractThinkingStatusLine("...\nSecond line")).toBe("Second line");
    expect(extractThinkingStatusLine("~~~sh\ninternal\n~~~\nVisible")).toBe(
      "Visible",
    );
    expect(extractThinkingStatusLine("First\rAnother line\r## Latest")).toBe(
      "Latest",
    );
  });

  it("extracts a bold markdown heading and strips its wrapper", () => {
    expect(
      extractThinkingStatusLine(
        "**Investigating GitHub Issue Context**\n\nI am currently examining the target GitHub issue.",
      ),
    ).toBe("Investigating GitHub Issue Context");
  });

  it("extracts a single-line bold heading with no trailing newline", () => {
    expect(
      extractThinkingStatusLine("**Checking pinned automation target**"),
    ).toBe("Checking pinned automation target");
  });

  it("picks the latest standalone heading when thinking has multiple sections", () => {
    expect(
      extractThinkingStatusLine(
        [
          "**Examining detailed component documentation**",
          "",
          "I am diving deeper into the nuances of both packages.",
          "",
          "**Inspecting core harness code**",
          "",
          "I am now analyzing the specific implementations.",
        ].join("\n"),
      ),
    ).toBe("Inspecting core harness code");
  });

  it("keeps the previous complete heading while a new bold heading is still streaming", () => {
    expect(
      extractThinkingStatusLine(
        "**Examining docs**\n\nReading README.\n\n**Inspecting core",
      ),
    ).toBe("Examining docs");
  });

  it("returns null while the very first bold heading has not closed yet", () => {
    expect(extractThinkingStatusLine("**Inspecting")).toBeNull();
    expect(extractThinkingStatusLine("**")).toBeNull();
  });

  it("extracts the latest ATX markdown heading and ignores comments inside fenced code blocks", () => {
    expect(
      extractThinkingStatusLine(
        [
          "### Checking env file",
          "",
          "```bash",
          "# not a markdown heading",
          "echo hi",
          "```",
          "",
          "### Verifying results",
        ].join("\n"),
      ),
    ).toBe("Verifying results");
  });

  it("falls back to the first non-empty prose line when there are no headings", () => {
    expect(
      extractThinkingStatusLine(
        [
          "I'm going to look up `threads.spawn`, then check [the docs](https://example.com).",
          "",
          "```bash",
          "# bash comment",
          "ls -la",
          "```",
        ].join("\n"),
      ),
    ).toBe("I'm going to look up threads.spawn, then check the docs.");
  });

  it("does not treat a prose line with multiple bold spans as a heading", () => {
    expect(
      extractThinkingStatusLine(
        [
          "First line of prose.",
          "**alpha** and **beta** are both involved.",
        ].join("\n"),
      ),
    ).toBe("First line of prose.");
  });

  it("preserves underscores inside identifiers while stripping emphasis", () => {
    expect(
      extractThinkingStatusLine(
        "Checking `thread_run_states` and _active_ `foo_bar_baz`.",
      ),
    ).toBe("Checking thread_run_states and active foo_bar_baz.");
  });

  it("returns null for empty, whitespace, or punctuation-only text", () => {
    expect(extractThinkingStatusLine(null)).toBeNull();
    expect(extractThinkingStatusLine(undefined)).toBeNull();
    expect(extractThinkingStatusLine("   \n\n  ")).toBeNull();
    expect(extractThinkingStatusLine("---\n***")).toBeNull();
  });
});
