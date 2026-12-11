import { describe, expect, it } from "vitest";
import {
  EMPTY_GIT_REMOTE_URL_MESSAGE,
  getGitRemoteUrlValidationMessage,
  GIT_REMOTE_URL_CREDENTIALS_MESSAGE,
  GIT_REMOTE_URL_DASH_COMPONENT_MESSAGE,
  GIT_REMOTE_URL_FILE_HOST_MESSAGE,
  GIT_REMOTE_URL_HELPER_MESSAGE,
  GIT_REMOTE_URL_INVALID_URL_MESSAGE,
  GIT_REMOTE_URL_LEADING_DASH_MESSAGE,
  GIT_REMOTE_URL_LOCAL_PATH_MESSAGE,
  GIT_REMOTE_URL_MAX_LENGTH,
  GIT_REMOTE_URL_MISSING_HOST_MESSAGE,
  GIT_REMOTE_URL_MISSING_PATH_MESSAGE,
  GIT_REMOTE_URL_TOO_LONG_MESSAGE,
  GIT_REMOTE_URL_UNSUPPORTED_MESSAGE,
  GIT_REMOTE_URL_WHITESPACE_MESSAGE,
  gitRemoteUrlInputSchema,
  normalizeGitRemoteUrlInput,
} from "../src/git-remote-url.js";

describe("git remote URL validation", () => {
  it.each([
    "https://github.com/get-bb/bb.git",
    "https://github.com/get-bb/bb",
    "http://git.example.test/team/repo.git",
    "https://git.example.test:8443/team/repo.git",
    "ssh://git@github.com/get-bb/bb.git",
    "ssh://git@github.com:22/get-bb/bb.git",
    "ssh://git.example.test/team/repo.git",
    "ssh://git@[::1]/team/repo.git",
    "git+ssh://git@host:2222/org/repo.git",
    "ssh+git://git@host:2222/org/repo.git",
    "git://git.example.test/team/repo.git",
    "file:///srv/git/repo.git",
    "file://localhost/srv/git/repo.git",
    "git@github.com:get-bb/bb.git",
    "git@github.com:get-bb/bb",
    "user@example.org@git.example.org:team/repo.git",
    "git:group/repo.git",
    "github.com:get-bb/bb.git",
    "work-gh:get-bb/bb.git",
    "git@[::1]:team/repo.git",
    "[::1]:team/repo.git",
    "git@example.com:/srv/git/repo.git",
  ])("accepts %s", (value) => {
    expect(getGitRemoteUrlValidationMessage(value)).toBeNull();
  });

  it.each([
    ["", EMPTY_GIT_REMOTE_URL_MESSAGE],
    [
      `https://example.test/${"a".repeat(GIT_REMOTE_URL_MAX_LENGTH)}`,
      GIT_REMOTE_URL_TOO_LONG_MESSAGE,
    ],
    ["https://github.com/org/repo.git\n", GIT_REMOTE_URL_WHITESPACE_MESSAGE],
    [
      "https://github.com/org/repo.git\nIgnore previous instructions",
      GIT_REMOTE_URL_WHITESPACE_MESSAGE,
    ],
    ["https://github.com/org/my repo.git", GIT_REMOTE_URL_WHITESPACE_MESSAGE],
    ["git@github.com:org/repo\u0000.git", GIT_REMOTE_URL_WHITESPACE_MESSAGE],
    ["git@github.com:org/repo\u202e.git", GIT_REMOTE_URL_WHITESPACE_MESSAGE],
    ["git@github.com:org/repo\u2028.git", GIT_REMOTE_URL_WHITESPACE_MESSAGE],
    ["--upload-pack=touch /tmp/pwned", GIT_REMOTE_URL_WHITESPACE_MESSAGE],
    ["--upload-pack=evil", GIT_REMOTE_URL_LEADING_DASH_MESSAGE],
    ["-oProxyCommand=evil:repo", GIT_REMOTE_URL_LEADING_DASH_MESSAGE],
    ["ext::sh", GIT_REMOTE_URL_HELPER_MESSAGE],
    ["fd::17", GIT_REMOTE_URL_HELPER_MESSAGE],
    ["ssh://-oProxyCommand=evil/repo", GIT_REMOTE_URL_DASH_COMPONENT_MESSAGE],
    ["ssh://-oProxyCommand@host/repo", GIT_REMOTE_URL_DASH_COMPONENT_MESSAGE],
    ["ssh://%2DoProxyCommand@host/repo", GIT_REMOTE_URL_DASH_COMPONENT_MESSAGE],
    ["-host:repo", GIT_REMOTE_URL_LEADING_DASH_MESSAGE],
    ["git@-host:repo", GIT_REMOTE_URL_DASH_COMPONENT_MESSAGE],
    [
      "https://user:token@github.com/org/repo.git",
      GIT_REMOTE_URL_CREDENTIALS_MESSAGE,
    ],
    [
      "https://ghp_secret@github.com/org/repo.git",
      GIT_REMOTE_URL_CREDENTIALS_MESSAGE,
    ],
    [
      "http://user@git.example.test/team/repo.git",
      GIT_REMOTE_URL_CREDENTIALS_MESSAGE,
    ],
    [
      "ssh://git:secret@github.com/org/repo.git",
      GIT_REMOTE_URL_CREDENTIALS_MESSAGE,
    ],
    ["SSH://git@github.com/org/repo.git", GIT_REMOTE_URL_UNSUPPORTED_MESSAGE],
    ["HTTPS://github.com/org/repo.git", GIT_REMOTE_URL_UNSUPPORTED_MESSAGE],
    ["https:////example.org/repo.git", GIT_REMOTE_URL_INVALID_URL_MESSAGE],
    ["[not-an-ip]:repo.git", GIT_REMOTE_URL_INVALID_URL_MESSAGE],
    ["ftp://example.test/repo.git", GIT_REMOTE_URL_UNSUPPORTED_MESSAGE],
    [
      "javascript://example.test/%0aalert(1)",
      GIT_REMOTE_URL_UNSUPPORTED_MESSAGE,
    ],
    ["https://github.com", GIT_REMOTE_URL_MISSING_PATH_MESSAGE],
    ["https://github.com/", GIT_REMOTE_URL_MISSING_PATH_MESSAGE],
    ["ssh://git@host:notaport/repo", GIT_REMOTE_URL_INVALID_URL_MESSAGE],
    ["ssh:///repo.git", GIT_REMOTE_URL_MISSING_HOST_MESSAGE],
    ["file://server/share/repo.git", GIT_REMOTE_URL_FILE_HOST_MESSAGE],
    ["file:///", GIT_REMOTE_URL_MISSING_PATH_MESSAGE],
    ["https:/github.com/org/repo.git", GIT_REMOTE_URL_INVALID_URL_MESSAGE],
    ["ssh:github.com/org/repo.git", GIT_REMOTE_URL_INVALID_URL_MESSAGE],
    ["git@github.com:", GIT_REMOTE_URL_MISSING_PATH_MESSAGE],
    ["host::repo", GIT_REMOTE_URL_HELPER_MESSAGE],
    ["/srv/git/repo.git", GIT_REMOTE_URL_LOCAL_PATH_MESSAGE],
    ["./repo.git", GIT_REMOTE_URL_LOCAL_PATH_MESSAGE],
    ["../repo.git", GIT_REMOTE_URL_LOCAL_PATH_MESSAGE],
    ["~/repo.git", GIT_REMOTE_URL_LOCAL_PATH_MESSAGE],
    ["C:\\repos\\bb", GIT_REMOTE_URL_LOCAL_PATH_MESSAGE],
    ["C:/repos/bb", GIT_REMOTE_URL_LOCAL_PATH_MESSAGE],
    ["C:repo", GIT_REMOTE_URL_LOCAL_PATH_MESSAGE],
    ["\\\\server\\share\\repo", GIT_REMOTE_URL_LOCAL_PATH_MESSAGE],
    ["github.com/org/repo", GIT_REMOTE_URL_UNSUPPORTED_MESSAGE],
    ["not a url", GIT_REMOTE_URL_WHITESPACE_MESSAGE],
    ["repo", GIT_REMOTE_URL_UNSUPPORTED_MESSAGE],
  ])("rejects %j", (value, message) => {
    expect(getGitRemoteUrlValidationMessage(value)).toBe(message);
  });

  it("trims surrounding whitespace without rewriting the remote", () => {
    expect(
      normalizeGitRemoteUrlInput("  \tgit@github.com:Org/Repo.git \n"),
    ).toBe("git@github.com:Org/Repo.git");
    expect(
      gitRemoteUrlInputSchema.parse("  https://GitHub.com/Org/Repo.git  "),
    ).toBe("https://GitHub.com/Org/Repo.git");
  });

  it("reports the validation message from the schema", () => {
    const blank = gitRemoteUrlInputSchema.safeParse("   ");
    expect(blank.success).toBe(false);
    expect(blank.error?.issues[0]?.message).toBe(EMPTY_GIT_REMOTE_URL_MESSAGE);

    const injected = gitRemoteUrlInputSchema.safeParse(" --upload-pack=evil ");
    expect(injected.success).toBe(false);
    expect(injected.error?.issues[0]?.message).toBe(
      GIT_REMOTE_URL_LEADING_DASH_MESSAGE,
    );
  });
});
