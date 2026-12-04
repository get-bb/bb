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
