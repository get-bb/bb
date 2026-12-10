import { describe, expect, it } from "vitest";
import {
  EXPOSED_NAME_MAX_LENGTH,
  exposedId,
  exposedName,
  exposedUri,
  parseExposedId,
  parseExposedUri,
  slugOfExposedName,
} from "./names.js";

describe("aggregate tool and prompt names", () => {
  it("prefixes a name with its connection", () => {
    expect(exposedName("linear", "create_issue")).toBe("linear__create_issue");
    expect(slugOfExposedName("linear__create_issue")).toBe("linear");
    expect(slugOfExposedName("create_issue")).toBeNull();
    expect(slugOfExposedName("__x")).toBeNull();
  });

  it("keeps long and unusual names distinct and within the limit", () => {
    const long = "a".repeat(80);
    const first = exposedName("linear", `${long}_one`);
    const second = exposedName("linear", `${long}_two`);
    expect(first.length).toBeLessThanOrEqual(EXPOSED_NAME_MAX_LENGTH);
    expect(first).not.toBe(second);
    expect(slugOfExposedName(first)).toBe("linear");

    const dotted = exposedName("fs", "read.file");
    expect(dotted).toMatch(/^fs__read_file_[0-9a-f]{6}$/u);
    expect(dotted).not.toBe(exposedName("fs", "read/file"));
  });
});

describe("aggregate resource URIs", () => {
  it("keeps a skill's relative references inside the skill", () => {
    const exposed = exposedUri("docs", "skill://acme/refunds/SKILL.md");
    const resolved = new URL("references/GUIDE.md", exposed).href;
    expect(parseExposedUri(resolved)).toEqual({
      slug: "docs",
      uri: "skill://acme/refunds/references/GUIDE.md",
    });
  });

  const cases: [string, string, string][] = [
    [
      "pg_staging",
      "postgres://db/public/users",
      "pg-staging+postgres://db/public/users",
    ],
    ["fs", "file:///home/a.txt", "fs+file:///home/a.txt"],
    ["git", "git+ssh://host/repo", "git+git+ssh://host/repo"],
    [
      "docs",
      "skill://acme/billing/refunds/SKILL.md",
      "skill://docs/acme/billing/refunds/SKILL.md",
    ],
    ["my_docs", "skill://git/SKILL.md", "skill://my-docs/git/SKILL.md"],
    ["docs", "Skill://Git/SKILL.md", "Skill://docs/Git/SKILL.md"],
    ["docs", "skill:///root/SKILL.md", "skill://docs//root/SKILL.md"],
    ["docs", "skill:opaque", "docs+skill:opaque"],
    ["docs", "file:///{path}", "docs+file:///{path}"],
    ["docs", "{+base}/x", "docs+{+base}/x"],
    ["linear", "ui://issue-card/view", "ui://linear.issue-card/view"],
    ["linear", "UI://Card", "UI://linear.Card"],
    ["linear", "ui:///root", "ui://linear./root"],
    ["linear", "ui:opaque", "linear+ui:opaque"],
    ["ui", "ui://x", "ui://ui.x"],
    ["ui", "uix://x", "ui+uix://x"],
    ["a_b", "no scheme", "a-b+no scheme"],
  ];

  it.each(cases)("%s %s becomes %s and comes back", (slug, uri, exposed) => {
    expect(exposedUri(slug, uri)).toBe(exposed);
    expect(parseExposedUri(exposed)).toEqual({ slug, uri });
  });

  it("gives the same URI from two connections two different addresses", () => {
    const seen = new Set<string>();
    for (const slug of ["a", "a_b", "ab", "a_bc", "ui"]) {
      for (const uri of [
        "ui://b.c",
        "b+c://d",
        "ui+x://y",
        "x",
        "skill://b/c",
        "skill://c",
      ]) {
        const exposed = exposedUri(slug, uri);
        expect(seen.has(exposed)).toBe(false);
        seen.add(exposed);
        expect(parseExposedUri(exposed)).toEqual({ slug, uri });
      }
    }
  });

  it("refuses an address that names no connection", () => {
    expect(parseExposedUri("file:///etc/passwd")).toBeNull();
    expect(parseExposedUri("+file:///x")).toBeNull();
    expect(parseExposedUri("Linear+file:///x")).toBeNull();
    expect(parseExposedUri("a--b+file:///x")).toBeNull();
    expect(parseExposedUri("ui://issue-card/view")).toBeNull();
    expect(parseExposedUri("ui://.x")).toBeNull();
    expect(parseExposedUri("skill://git-workflow")).toBeNull();
    expect(parseExposedUri("skill:///x")).toBeNull();
    expect(parseExposedUri("skill://No_Such/x")).toBeNull();
  });
});

describe("aggregate ids", () => {
  it("prefixes an id and splits it at the first dot", () => {
    expect(exposedId("sentry", "7f.3a")).toBe("sentry.7f.3a");
    expect(parseExposedId("sentry.7f.3a")).toEqual({
      slug: "sentry",
      id: "7f.3a",
    });
    expect(parseExposedId(".x")).toBeNull();
  });
});
