import { describe, expect, it } from "vitest";
import type { PullRequest } from "../contract";
import { listPullRequestLines } from "./pull-request-list";

function entry(
  number: number,
  headRefName: string,
  baseRefName = "main",
  repository = "acme/bb",
) {
  return {
    pullRequest: {
      number,
      headRefName,
      baseRefName,
      url: `https://github.com/${repository}/pull/${number}`,
    } as PullRequest,
  };
}

function shape(entries: ReturnType<typeof entry>[]) {
  return listPullRequestLines(entries).map(
    (line) =>
      `${"  ".repeat(line.depth)}#${line.entry.pullRequest.number}${line.startsChain ? ` chain·${line.chainSize}` : ""}`,
  );
}

describe("listPullRequestLines", () => {
  it("puts each pull request under the one whose head is its base, and orders the rest by number", () => {
    expect(
      shape([
        entry(14, "feat/c", "feat/b"),
        entry(9, "fix/typo"),
        entry(12, "feat/a"),
        entry(13, "feat/b", "feat/a"),
        entry(20, "feat/a2", "feat/a"),
      ]),
    ).toEqual(["#9", "#12 chain·4", "  #13", "    #14", "  #20"]);
  });

  it("says which lines are in a chain, so that a lone pull request is told apart", () => {
    const lines = listPullRequestLines([
      entry(1, "solo"),
      entry(2, "base"),
      entry(3, "top", "base"),
    ]);
    expect(lines.map((line) => line.chainSize)).toEqual([1, 2, 2]);
    expect(lines.map((line) => line.startsChain)).toEqual([false, true, false]);
  });

  it("chains only within one repository", () => {
    expect(
      shape([
        entry(5, "feat/a", "main", "acme/bb"),
        entry(6, "feat/b", "feat/a", "acme/other"),
      ]),
    ).toEqual(["#5", "#6"]);
  });

  it("does not guess a parent when two pull requests share the head branch", () => {
    expect(
      shape([
        entry(5, "feat/a"),
        entry(6, "feat/a", "release"),
        entry(7, "feat/b", "feat/a"),
      ]),
    ).toEqual(["#5", "#6", "#7"]);
  });

  it("lists every pull request once when their branches point at each other", () => {
    expect(
      shape([entry(5, "feat/a", "feat/b"), entry(6, "feat/b", "feat/a")]),
    ).toEqual(["#5 chain·2", "  #6"]);
  });
});
