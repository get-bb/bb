import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";
import { useMeStore } from "./me";

vi.mock(import("./api"), async (original) => {
  const actual = await original();
  const get = async (path: string) => {
    if (path === "/credentials") return { items: [] };
    if (path === "/github/connection") return { connected: false, deviceFlow: false };
    throw new actual.ApiError(`Nothing for ${path}`, 404, null);
  };
  return { ...actual, api: { ...actual.api, get: get as typeof actual.api.get } };
});

import { CredentialsPage } from "./CredentialsPage";
import { GitHubSettings } from "./GitHubSettings";
import { accountTitle } from "./ModelSignInsPage";
import { MonthLine, PullRequestRow } from "./NewThreadOverview";
import { RepositoryTile } from "./RepositoryTile";

const ready = () =>
  useMeStore.setState({ status: "ready", error: null, me: { id: "user_1" } as never });

// do-code: bb box has no sandboxes: threads work on people's own computers, and the pages say
// so, and nothing else, in words a person reads without knowing Do Code's insides.
describe("Settings words", () => {
  it.each(["personal", "workspace"] as const)(
    "Credentials (%s) speak of computers, and say none here takes what is kept",
    async (scope) => {
      ready();
      await using screen = await render(<CredentialsPage scope={scope} />, {
        router: scope === "personal" ? "/settings/credentials" : "/settings/workspace-credentials",
      });
      await expect.poll(() => screen.container.textContent).toContain("Stored credentials");
      const text = screen.container.textContent ?? "";
      expect(text).not.toMatch(/sandbox/i);
      expect(text).toContain("There is none here");
    },
  );

  it("GitHub speaks of computers, not sandboxes", async () => {
    ready();
    await using screen = await render(<GitHubSettings />, { router: "/settings/github" });
    await expect.poll(() => screen.container.textContent).toContain("Not connected");
    const text = screen.container.textContent ?? "";
    expect(text).not.toMatch(/sandbox/i);
    expect(text).toContain("never put on a computer");
  });

  it("a repository is drawn with a repository's mark, not initials that read as read-only", async () => {
    await using screen = await render(<RepositoryTile name="repo" />, { router: false });
    expect(screen.container.textContent).toBe("");
    expect(screen.container.querySelector("svg[data-repository-tile='repo']")).not.toBeNull();
  });
});

// No "·" between the parts of a line a person reads (bb box's rule).
describe("No dots", () => {
  it("a Models account named apart from its sign-in reads as words", () => {
    expect(accountTitle({ label: "Work", name: "ada@example.com" })).toBe("Work (ada@example.com)");
    expect(accountTitle({ label: "ada@example.com", name: "ada@example.com" })).toBe(
      "ada@example.com",
    );
  });

  it.each(["open", "draft", "closed", "merged"] as const)(
    "a %s pull request's line on the new-thread overview",
    async (state) => {
      const now = Date.UTC(2026, 11, 4, 12);
      const pull = {
        owner: "ada",
        repo: "repo",
        number: 12,
        title: "Fix it",
        state,
        url: "https://github.com/ada/repo/pull/12",
        updatedAt: now - 3 * 3_600_000,
        mergedAt: state === "merged" ? now : null,
      };
      await using screen = await render(<PullRequestRow pull={pull} now={now} />, {
        router: false,
      });
      const text = screen.container.textContent ?? "";
      expect(text).not.toContain("·");
      expect(text).toContain("repo #12");
      expect(text).toContain("3h");
    },
  );

  it("this month's line on the new-thread overview", async () => {
    await using screen = await render(
      <MonthLine messages={{ count: 9, change: 12 }} merged={3} connected />,
      { router: false },
    );
    const text = screen.container.textContent ?? "";
    expect(text).not.toContain("·");
    expect(text).toContain("9messages this month");
    expect(text).toContain("3PRs merged");
  });
});
