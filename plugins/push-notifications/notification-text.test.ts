import { describe, expect, it } from "vitest";
import { notificationPreviewText, truncate } from "./notification-text.js";

const TITLES = new Map([
  ["thr_aedn9u3q8i", "Fix scroll jumps"],
  ["thr_23456789ab", "Ship the release"],
]);

function longBlock(prefix: string, lines: number): string[] {
  return Array.from({ length: lines }, (_, index) =>
    index % 5 === 4 ? "" : `${prefix}line ${index} of a long block`,
  );
}

function preview(lines: readonly string[]): Promise<string> {
  return notificationPreviewText(lines.join("\n"), async (threadId) =>
    Promise.resolve(TITLES.get(threadId) ?? null),
  );
}

describe("truncate", () => {
  it("never leaves half of an emoji before the ellipsis", () => {
    const text = `${"a".repeat(8)}\u{1F600}${"b".repeat(10)}`;

    const truncated = truncate(text, 10);

    expect(truncated).toBe(`${"a".repeat(8)}…`);
    expect(truncated).not.toMatch(/[\uD800-\uDFFF]/u);
  });
});

describe("notificationPreviewText", () => {
  it("previews the first list item, not the whole list", async () => {
    await expect(
      preview(["- Fixed the timer race", "- Added a test"]),
    ).resolves.toBe("Fixed the timer race");
  });

  it("skips setext headings, HTML and JSON before the first paragraph", async () => {
    await expect(
      preview([
        "Summary",
        "=======",
        "",
        "<details>",
        "",
        '{ "ok": true }',
        "",
        "Done \\*for real\\* with [the fix](https://x.test).",
      ]),
    ).resolves.toBe("Done *for real* with the fix.");
  });

  it("names every thread reference chat links, including message links and short forms", async () => {
    await expect(
      preview([
        "See @thread:thr_aedn9u3q8i#msg=4, `thr_23456789ab` and @thr_aedn9u3q8i;",
        "thr_8quy6y32b5 stays, as do /tmp/thr_aedn9u3q8i and a@thread:thr_aedn9u3q8i.",
      ]),
    ).resolves.toBe(
      "See “Fix scroll jumps”, “Ship the release” and “Fix scroll jumps”; thr_8quy6y32b5 stays, as do /tmp/thr_aedn9u3q8i and a@thread:thr_aedn9u3q8i.",
    );
  });

  it("joins lines but keeps spacing and port-like colons inside a line", async () => {
    await expect(
      preview(["Up on :23048 as `a  b`", "since 11:21:49."]),
    ).resolves.toBe("Up on :23048 as a  b since 11:21:49.");
  });

  it("treats a line glued to a table as a table row, as chat renders it", async () => {
    await expect(
      preview(["| Step | After |", "|---|---|", "| Template | Set |", "Done."]),
    ).resolves.toBe("");
  });

  it("resolves a reference link whose definition comes after a long message", async () => {
    await expect(
      preview([
        "See [the fix][fix] and [docs].",
        "",
        ...longBlock("", 60),
        "",
        "[fix]: https://x.test",
        "[docs]: https://d.test",
      ]),
    ).resolves.toBe("See the fix and docs.");
  });

  it("skips front matter longer than the first parse", async () => {
    await expect(
      preview(["---", ...longBlock("key: ", 60), "---", "", "Body."]),
    ).resolves.toBe("Body.");
  });

  it("finds the paragraph after long code, math and tables", async () => {
    await expect(
      preview(["```ts", ...longBlock("const ", 60), "```", "", "After code."]),
    ).resolves.toBe("After code.");
    await expect(
      preview(["$$", ...longBlock("x + ", 60), "$$", "", "After math."]),
    ).resolves.toBe("After math.");
    await expect(
      preview([
        "| A | B |",
        "|---|---|",
        ...Array.from({ length: 60 }, (_, index) => `| ${index} | row |`),
        "",
        "After the table.",
      ]),
    ).resolves.toBe("After the table.");
  });

  it("keeps looking past long JSON for a list item paragraph", async () => {
    await expect(
      preview([
        ...Array.from({ length: 40 }, (_, index) => `{ "step": ${index} }\n`),
        "- Real text",
        "  continued",
      ]),
    ).resolves.toBe("Real text continued");
  });
});
