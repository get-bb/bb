import { isValidGitBranchName } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { buildSuggestedBranchName } from "../../src/services/threads/thread-create-helpers.js";

function branchName(title: string | null) {
  return buildSuggestedBranchName({
    branchPrefix: "bb/",
    id: "thr_test",
    title,
  });
}

describe("managed branch names", () => {
  it.each([
    ["  Обновить — ПОИСК! ", "обновить-поиск"],
    ["Έλεγχος / φίλτρων", "έλεγχος-φίλτρων"],
    ["検索の修正", "検索の修正"],
    ["खोज सुधारें", "खोज-सुधारें"],
    ["Re\u0301parer: cache", "réparer-cache"],
    ["Update / CACHE v2!", "update-cache-v2"],
  ])("makes a valid readable branch from %j", (title, slug) => {
    const name = branchName(title);
    expect(name).toBe(`bb/${slug}-thr_test`);
    expect(isValidGitBranchName(name)).toBe(true);
  });

  it("keeps the ID-only fallback for absent or punctuation-only titles", () => {
    expect(branchName(null)).toBe("bb/thr_test");
    expect(branchName(" ... /!? ")).toBe("bb/thr_test");
    expect(branchName("\u0301 / \u093f")).toBe("bb/thr_test");
  });

  it("truncates a long slug without splitting a supplementary-plane letter", () => {
    const prefix = "a".repeat(47);
    expect(branchName(`${prefix}𐐀bc`)).toBe(`bb/${prefix}𐐨-thr_test`);
  });
});
