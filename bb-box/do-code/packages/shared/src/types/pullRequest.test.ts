import { describe, expect, it } from "vite-plus/test";

import { pullRequestHostOf } from "./pullRequest.ts";
import { SourceControlProviderKind } from "./sourceControl.ts";

describe("pullRequestHostOf", () => {
  it("separates Forgejo HTTP ports while preserving other provider host identities", () => {
    const identity = {
      canonicalKey: "forge.example/team/repo",
      locator: { remoteUrl: "http://forge.example:3000/team/repo.git" },
    };
    expect(
      pullRequestHostOf(identity, SourceControlProviderKind.make("forgejo")),
    ).toBe("forge.example:3000");
    expect(
      pullRequestHostOf(identity, SourceControlProviderKind.make("gitlab")),
    ).toBe("forge.example");
    expect(
      pullRequestHostOf(
        {
          ...identity,
          locator: { remoteUrl: "ssh://git@forge.example:2222/team/repo.git" },
        },
        SourceControlProviderKind.make("forgejo"),
      ),
    ).toBe("forge.example");
  });
});
