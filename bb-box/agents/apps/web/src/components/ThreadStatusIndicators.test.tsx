import type { PullRequestFact } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import { pullRequestStatusOf } from "./ThreadStatusIndicators";

describe("a pull request's status on a row", () => {
  const pr: PullRequestFact = {
    host: "gitlab.example.com",
    owner: "acme",
    repo: "web",
    number: 42,
    url: "https://gitlab.example.com/acme/web/-/merge_requests/42",
    title: "Change",
    state: "merged",
    draft: false,
    updatedAt: Date.parse("2026-01-02T00:00:00Z"),
  };
  it("is unknown until its branches were read", () => {
    expect(pullRequestStatusOf(pr)).toBeNull();
  });
  it("is its state and title, with the kind of host its address is at", () => {
    expect(
      pullRequestStatusOf({ ...pr, head: "feature", base: "main" }),
    ).toEqual({
      pr: {
        number: 42,
        url: pr.url,
        title: "Change",
        state: "merged",
        isDraft: false,
      },
      hostKind: "gitlab",
    });
  });
  it.each([
    ["https://git.cafe/owner/repo/pulls/42", "gitcafe"],
    ["https://staging.git.cafe/owner/repo/pulls/42", "gitcafe"],
    ["https://codeberg.org/owner/repo/pulls/42", "forgejo"],
    ["https://gitlab.example.com/acme/web/-/merge_requests/42", "gitlab"],
    ["https://github.com/owner/repo/pull/42", "github"],
  ])("classifies %s as %s", (url, kind) => {
    expect(
      pullRequestStatusOf({
        ...pr,
        url,
        state: "open",
        head: "feature",
        base: "main",
      })?.hostKind,
    ).toBe(kind);
  });
});
