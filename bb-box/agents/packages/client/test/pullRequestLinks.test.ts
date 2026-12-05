// Linking a pull request to a thread and taking one off (`createPullRequestLinks`): which
// operation each is, on which resource, and that each is a command on the thread's row.
import type { Resource } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vitest";
import {
  createPullRequestLinks,
  NOT_TRACKED,
} from "../src/pullRequestLinks.ts";

const T0 = 1_700_000_000_000;
const THREAD = "thr_1";
const resource = (id: string, kind: string, number: number): Resource =>
  ({
    id,
    kind,
    ownership: "referenced",
    title: `#${number}`,
    data: {
      host: "github.com",
      owner: "acme",
      repo: "widgets",
      number,
      url: `https://github.com/acme/widgets/pull/${number}`,
    },
    addedBy: { type: "user" },
    addedAt: T0,
  }) as Resource;

function links(resources: Resource[] | undefined) {
  const acted: {
    threadId: string;
    op: string;
    input: Record<string, unknown>;
  }[] = [];
  const made = createPullRequestLinks({
    rows: {
      act: async (threadId, op, input) => {
        acted.push({ threadId, op, input });
        return { ok: true };
      },
    },
    state: async () => (resources === undefined ? {} : { resources }),
  });
  return { made, acted };
}

describe("a pull request on a thread", () => {
  it("is linked by its address", async () => {
    const { made, acted } = links([]);
    await made.link(THREAD, "https://github.com/acme/widgets/pull/12");
    expect(acted).toEqual([
      {
        threadId: THREAD,
        op: "github.track",
        input: { url: "https://github.com/acme/widgets/pull/12" },
      },
    ]);
  });

  it("is unlinked as the resource that is that pull request, by host, repository and number", async () => {
    const key = { host: "GitHub.com", repository: "Acme/Widgets", number: 12 };
    const { made, acted } = links([
      resource("res_a", "worktree", 12),
      resource("res_b", "pull-request", 11),
      resource("res_c", "pull-request", 12),
    ]);
    await made.unlink(THREAD, key);
    expect(acted).toEqual([
      {
        threadId: THREAD,
        op: "resources.untrack",
        input: { resourceId: "res_c" },
      },
    ]);
    await expect(made.unlink(THREAD, { ...key, number: 13 })).rejects.toThrow(
      NOT_TRACKED,
    );
    // With nothing known of the thread there is nothing to take off.
    await expect(links(undefined).made.unlink(THREAD, key)).rejects.toThrow(
      NOT_TRACKED,
    );
  });
});
