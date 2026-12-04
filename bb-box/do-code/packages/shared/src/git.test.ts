import { describe, expect, it } from "vite-plus/test";

import { normalizeGitRemoteUrl } from "./git.ts";

describe("normalizeGitRemoteUrl", () => {
  it("canonicalizes equivalent GitHub remotes across protocol variants", () => {
    expect(normalizeGitRemoteUrl("git@github.com:AcmeCorp/Widgets.git")).toBe(
      "github.com/acmecorp/widgets",
    );
    expect(
      normalizeGitRemoteUrl("https://github.com/AcmeCorp/Widgets.git"),
    ).toBe("github.com/acmecorp/widgets");
    expect(normalizeGitRemoteUrl("ssh://git@github.com/AcmeCorp/Widgets")).toBe(
      "github.com/acmecorp/widgets",
    );
  });

  it("preserves nested group paths for providers like GitLab", () => {
    expect(
      normalizeGitRemoteUrl("git@gitlab.com:AcmeCorp/platform/Widgets.git"),
    ).toBe("gitlab.com/acmecorp/platform/widgets");
    expect(
      normalizeGitRemoteUrl("https://gitlab.com/AcmeCorp/platform/Widgets.git"),
    ).toBe("gitlab.com/acmecorp/platform/widgets");
  });

  it("drops explicit ports from URL-shaped remotes", () => {
    expect(
      normalizeGitRemoteUrl("https://gitlab.company.com:8443/team/project.git"),
    ).toBe("gitlab.company.com/team/project");
    expect(
      normalizeGitRemoteUrl(
        "ssh://git@gitlab.company.com:2222/team/project.git",
      ),
    ).toBe("gitlab.company.com/team/project");
  });

  it("normalizes SCP-like remotes with non-git SSH users", () => {
    expect(
      normalizeGitRemoteUrl("gitlab@gitlab.example.com:group/project.git"),
    ).toBe("gitlab.example.com/group/project");
    expect(
      normalizeGitRemoteUrl("deploy@bitbucket.org:workspace/repo.git"),
    ).toBe("bitbucket.org/workspace/repo");
    expect(normalizeGitRemoteUrl("code.example.test:team/repo.git")).toBe(
      "code.example.test/team/repo",
    );
    expect(normalizeGitRemoteUrl("git@code.example.test:/team/repo.git")).toBe(
      "code.example.test/team/repo",
    );
    expect(normalizeGitRemoteUrl("C:/repos/project")).toBe("c:/repos/project");
    expect(normalizeGitRemoteUrl("git@x:team/project.git")).toBe(
      "x/team/project",
    );
  });

  it("gives an Azure DevOps repository the same key over SSH as over HTTPS", () => {
    expect(
      normalizeGitRemoteUrl(
        "git@ssh.dev.azure.com:v3/AcmeCorp/Platform/Widgets",
      ),
    ).toBe("dev.azure.com/acmecorp/platform/_git/widgets");
    expect(
      normalizeGitRemoteUrl(
        "ssh://git@ssh.dev.azure.com:22/v3/AcmeCorp/Platform/Widgets",
      ),
    ).toBe("dev.azure.com/acmecorp/platform/_git/widgets");
    expect(
      normalizeGitRemoteUrl(
        "https://AcmeCorp@dev.azure.com/AcmeCorp/Platform/_git/Widgets",
      ),
    ).toBe("dev.azure.com/acmecorp/platform/_git/widgets");
  });

  it("puts the organization back in the host on the name dev.azure.com replaced", () => {
    expect(
      normalizeGitRemoteUrl(
        "AcmeCorp@vs-ssh.visualstudio.com:v3/AcmeCorp/Platform/Widgets",
      ),
    ).toBe("acmecorp.visualstudio.com/platform/_git/widgets");
    expect(
      normalizeGitRemoteUrl(
        "https://AcmeCorp.visualstudio.com/Platform/_git/Widgets",
      ),
    ).toBe("acmecorp.visualstudio.com/platform/_git/widgets");
  });

  it("leaves an Azure SSH host it cannot read as the path it was given", () => {
    expect(
      normalizeGitRemoteUrl(
        "git@ssh.dev.azure.com:v4/AcmeCorp/Platform/Widgets",
      ),
    ).toBe("ssh.dev.azure.com/v4/acmecorp/platform/widgets");
    expect(
      normalizeGitRemoteUrl("git@ssh.dev.azure.com:v3/AcmeCorp/Widgets"),
    ).toBe("ssh.dev.azure.com/v3/acmecorp/widgets");
  });
});
