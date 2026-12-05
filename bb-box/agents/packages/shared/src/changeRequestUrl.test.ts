import { ProjectId } from "./types/index.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  matchesLinkedPullRequestUrl,
  parseChangeRequestUrl,
  pullRequestCandidateUrlFromReferenceAutolink,
} from "./changeRequestUrl.ts";

describe("parseChangeRequestUrl", () => {
  it("reads a GitHub pull request, lower-casing the repository", () => {
    expect(
      parseChangeRequestUrl("https://github.com/AcmeCorp/Widgets/pull/123"),
    ).toEqual({
      host: "github.com",
      repository: "acmecorp/widgets",
      number: 123,
    });
  });

  it("reads a pull request on a GitHub Enterprise host", () => {
    expect(
      parseChangeRequestUrl("https://github.acme.test/platform/api/pull/7"),
    ).toEqual({
      host: "github.acme.test",
      repository: "platform/api",
      number: 7,
    });
  });

  it("reads Forgejo URLs even when the hostname contains github", () => {
    expect(
      parseChangeRequestUrl("https://github.internal/team/repo/pulls/7"),
    ).toEqual({
      host: "github.internal",
      authority: "github.internal",
      repository: "team/repo",
      number: 7,
    });
  });

  it("reads a supported GitHub host with a middle DNS label", () => {
    expect(
      parseChangeRequestUrl("https://code.github.example.com/acme/web/pull/42"),
    ).toEqual({
      host: "code.github.example.com",
      repository: "acme/web",
      number: 42,
    });
    expect(
      pullRequestCandidateUrlFromReferenceAutolink(
        "https://code.github.example.com/acme/web/issues/42",
      ),
    ).toBe("https://code.github.example.com/acme/web/pull/42");
  });

  it("reads a GitLab merge request on any host, nested groups and all", () => {
    expect(
      parseChangeRequestUrl(
        "https://gitlab.com/acmecorp/platform/widgets/-/merge_requests/42",
      ),
    ).toEqual({
      host: "gitlab.com",
      repository: "acmecorp/platform/widgets",
      number: 42,
    });
    expect(
      parseChangeRequestUrl(
        "https://code.acme.test/team/project/-/merge_requests/9",
      ),
    ).toEqual({
      host: "code.acme.test",
      repository: "team/project",
      number: 9,
    });
  });

  it("reads Bitbucket and both Azure DevOps URL forms", () => {
    expect(
      parseChangeRequestUrl(
        "https://bitbucket.org/workspace/repo/pull-requests/5",
      ),
    ).toEqual({
      host: "bitbucket.org",
      repository: "workspace/repo",
      number: 5,
    });
    expect(
      parseChangeRequestUrl(
        "https://dev.azure.com/acme/platform/_git/widgets/pullrequest/17",
      ),
    ).toEqual({
      host: "dev.azure.com",
      repository: "acme/platform/_git/widgets",
      number: 17,
    });
    expect(
      parseChangeRequestUrl(
        "https://acme.visualstudio.com/platform/_git/widgets/pullrequest/17",
      ),
    ).toEqual({
      host: "acme.visualstudio.com",
      repository: "platform/_git/widgets",
      number: 17,
    });
  });

  it("reads Azure DevOps Server links and keeps servers on different ports distinct", () => {
    for (const host of [
      "scm.example.test",
      "git.cafe",
      "code.bitbucket.example.test",
    ]) {
      const repository = "tfs/collection/project/_git/repo";
      const linked = {
        projectId: ProjectId.make("project-1"),
        host,
        repository,
        number: 123,
        url: `https://${host.toUpperCase()}:8443/tfs/Collection/Project/_git/Repo/pullrequest/123`,
      };
      const other = { ...linked, url: linked.url.replace(":8443/", ":9443/") };
      expect.soft(parseChangeRequestUrl(linked.url), host).toEqual({
        host,
        authority: `${host}:8443`,
        repository,
        number: 123,
      });
      expect
        .soft(
          matchesLinkedPullRequestUrl(linked, `${linked.url}?view=files`),
          host,
        )
        .toBe(true);
      expect
        .soft(matchesLinkedPullRequestUrl(linked, other.url), host)
        .toBe(false);
    }
  });

  it("survives trailing segments, a trailing slash and a query string", () => {
    expect(
      parseChangeRequestUrl(
        "https://github.com/acmecorp/widgets/pull/123/files?w=1",
      ),
    ).toEqual({
      host: "github.com",
      repository: "acmecorp/widgets",
      number: 123,
    });
    expect(
      parseChangeRequestUrl("https://github.com/acmecorp/widgets/pull/123/"),
    ).toEqual({
      host: "github.com",
      repository: "acmecorp/widgets",
      number: 123,
    });
  });

  it("claims nothing it cannot be sure of", () => {
    for (const link of [
      "https://github.com/acmecorp/widgets/issues/123",
      "https://github.com/acmecorp/widgets/commit/0a1b2c3",
      "https://github.com/acmecorp/widgets",
      "https://github.com/acmecorp/widgets/pull/abc",
      "https://gitlab.com/acmecorp/widgets/-/issues/12",
      "https://blog.example.test/2026/updates/pull/3",
      "https://scm.example.test/tfs/Collection/Project/_git/Repo",
      "https://scm.example.test/tfs/Collection/Project/pullrequest/123",
      "https://scm.example.test/tfs/Collection/Project/_git/Repo/pullrequest/abc",
      "https://scm.example.test/tfs/Collection/Project/_git/Repo/pullrequest/0",
      "https://scm.example.test/tfs/Collection/Project/_git/Repo/pullrequest/9007199254740992",
      "ftp://scm.example.test/tfs/Collection/Project/_git/Repo/pullrequest/123",
      "javascript:alert(1)//github.com/acmecorp/widgets/pull/1",
      "not a url",
    ]) {
      expect(parseChangeRequestUrl(link), link).toBeNull();
    }
  });
});

describe("siblingPullRequestUrl", () => {
  it("recognizes Forgejo on custom HTTP hosts", () => {
    expect(
      parseChangeRequestUrl(
        "http://git.example.test:3000/team/repo/pulls/42/files",
      ),
    ).toEqual({
      host: "git.example.test",
      authority: "git.example.test:3000",
      repository: "team/repo",
      number: 42,
    });
  });
});
