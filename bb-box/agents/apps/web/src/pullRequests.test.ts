// The web's own view of a thread's pull requests (pullRequests.ts). The snapshots were taken
// while Agents' view (the facts made links by the row, read by shared/threadPullRequests) was
// still there, and equalled it for every set of facts here: the badge, the one shown, chains,
// the panel's lines, search terms and what is said of each.
import type { PullRequestFact } from "@bb-box/agents-protocol";
import { parseChangeRequestUrl } from "@bb-box/agents-shared/changeRequestUrl";
import { describe, expect, it } from "vite-plus/test";

import {
  currentPullRequest,
  isPullRequest,
  pullRequestBadge,
  pullRequestChains,
  pullRequestHost,
  pullRequestKeyOf,
  pullRequestListLines,
  pullRequestRead,
  pullRequestRepository,
  pullRequestSearchTerms,
  pullRequestTrackedAt,
  pullRequestTrackedBy,
  threadOfPullRequest,
  threadReferenceCopyTarget,
} from "./pullRequests";

const T0 = 1_700_000_000_000;
let n = 0;
function fact(patch: Partial<PullRequestFact> = {}): PullRequestFact {
  n += 1;
  return {
    url: `https://github.com/acme/app/pull/${patch.number ?? n}`,
    host: "github.com",
    owner: "acme",
    repo: "app",
    number: n,
    title: `Change ${n}`,
    state: "open",
    draft: false,
    updatedAt: T0 + n * 1000,
    trackedAt: T0 + n * 500,
    ...patch,
  };
}
const withoutTrackedAt = ({
  trackedAt: _trackedAt,
  ...pr
}: PullRequestFact): PullRequestFact => pr;
const read = (
  head: string,
  base: string,
  patch: Partial<PullRequestFact> = {},
) => fact({ head, base, ...patch });

const SETS: Record<string, PullRequestFact[]> = {
  none: [],
  unread: [fact()],
  "read open": [read("f1", "main", { checks: "passing", review: "approved" })],
  draft: [read("f1", "main", { draft: true })],
  "all drafts and one unread": [read("f1", "main", { draft: true }), fact()],
  merged: [read("f1", "main", { state: "merged", mergedAt: T0 + 9 })],
  closed: [
    read("f1", "main", {
      state: "closed",
      closedAt: T0 + 8,
      checks: "none",
      review: null,
    }),
  ],
  "merged and closed": [
    read("f1", "main", { state: "merged", mergedAt: T0 }),
    read("g1", "main", { state: "closed", closedAt: T0 }),
  ],
  chain: [
    read("f1", "main"),
    read("f2", "f1"),
    read("f3", "f2", { draft: true }),
  ],
  "chain out of order": [
    read("f3", "f2"),
    read("f1", "main"),
    read("f2", "f1"),
  ],
  "chain, base merged": [
    read("f1", "main", { state: "merged" }),
    read("f2", "f1"),
    read("f3", "f2"),
  ],
  "chain, all over": [
    read("f1", "main", { state: "merged" }),
    read("f2", "f1", { state: "closed" }),
  ],
  "two open, two repos": [
    read("f1", "main", {
      owner: "acme",
      repo: "web",
      url: "https://github.com/acme/web/pull/41",
      number: 41,
    }),
    read("f1", "main", {
      owner: "acme",
      repo: "api",
      url: "https://github.com/acme/api/pull/41",
      number: 41,
      trackedAt: T0 + 99_999,
    }),
  ],
  "siblings on one base": [
    read("f1", "main"),
    read("f2", "f1"),
    read("f3", "f1"),
  ],
  "one head twice": [read("f1", "main"), read("f1", "dev"), read("f2", "f1")],
  "over, several chains": [
    read("a1", "main", { state: "closed", updatedAt: T0 + 50 }),
    read("b1", "main", { state: "merged", updatedAt: T0 + 70 }),
    fact({ state: "closed", trackedAt: T0 + 90 }),
  ],
  "a fake host with a port, linked by a person": [
    read("f1", "main", {
      host: "127.0.0.1:4123",
      url: "http://127.0.0.1:4123/acme/app/pull/8",
      number: 8,
      trackedBy: "user",
      title: "  ",
    }),
  ],
  "the same pull request twice": [
    read("f1", "main", {
      number: 3,
      url: "https://github.com/acme/app/pull/3",
    }),
    fact({ number: 3, url: "https://github.com/acme/app/pull/3" }),
  ],
  "one with no trackedAt": [
    withoutTrackedAt(read("f1", "main")),
    withoutTrackedAt(fact()),
  ],
};

describe("a thread's pull requests, as the web shows them", () => {
  for (const [name, facts] of Object.entries(SETS)) {
    it(`say what they said: ${name}`, () => {
      const current = currentPullRequest(facts);
      const chains = pullRequestChains(facts);
      expect(facts.map(pullRequestTrackedBy)).toEqual(
        facts.map((pr) => (pr.trackedBy === "user" ? "manual" : "agent")),
      );
      expect(facts.map(pullRequestTrackedAt)).toEqual(
        facts.map((pr) => new Date(pr.trackedAt ?? pr.updatedAt).toISOString()),
      );
      expect(
        facts
          .map(pullRequestHost)
          .every((host) => host === host.toLowerCase() && !/:\d+$/.test(host)),
      ).toBe(true);
      expect(facts.map(pullRequestRepository)).toEqual(
        facts.map((pr) => `${pr.owner}/${pr.repo}`),
      );
      expect({
        reads: facts.map(pullRequestRead),
        keys: facts.map(pullRequestKeyOf),
        current: current === null ? null : facts.indexOf(current),
        chains: chains.map((chain) => ({
          layers: chain.layers.map((pr) => facts.indexOf(pr)),
          depths: chain.depths,
        })),
        badge: pullRequestBadge(facts),
        terms: pullRequestSearchTerms({ pullRequests: facts }),
        lines: pullRequestListLines(chains).map((line) => ({
          at: facts.indexOf(line.pr),
          depth: line.depth,
          chainKey: line.chainKey,
          size: line.chain?.size ?? null,
        })),
        is: facts.flatMap((pr) =>
          [
            pr.url,
            "https://github.com/acme/app/pull/1",
            "https://github.com/acme/app/pull/3",
            "http://127.0.0.1:4123/acme/app/pull/8",
          ].map((url) => {
            const parsed = parseChangeRequestUrl(url);
            return parsed === null ? null : isPullRequest(pr, parsed);
          }),
        ),
      }).toMatchSnapshot();
    });
  }
});

describe("the thread a prompt link's pull request opens", () => {
  const tracked = (number: number) =>
    fact({
      number,
      owner: "acme",
      repo: "widgets",
      url: `https://github.com/acme/widgets/pull/${number}`,
    });

  it("is the one updated last that tracks it", () => {
    const threads = [
      {
        id: "old",
        updatedAt: "2026-01-01T00:00:00.000Z",
        pullRequests: [tracked(7)],
      },
      {
        id: "new",
        updatedAt: "2026-02-01T00:00:00.000Z",
        pullRequests: [tracked(7)],
      },
      {
        id: "other",
        updatedAt: "2026-03-01T00:00:00.000Z",
        pullRequests: [tracked(8)],
      },
    ];
    const pullRequest = { owner: "Acme", name: "widgets", number: 7 };
    expect(threadOfPullRequest(threads, pullRequest)?.id).toBe("new");
    expect(
      threadOfPullRequest(threads, { ...pullRequest, number: 9 }),
    ).toBeUndefined();
  });
});

describe("copying a thread's reference", () => {
  it("copies the address of the pull request it shows, else its id", () => {
    const open = read("f1", "main");
    expect(
      threadReferenceCopyTarget({ threadId: "thr_1", pullRequests: [open] }),
    ).toMatchObject({
      kind: "pull-request",
      value: open.url,
    });
    expect(
      threadReferenceCopyTarget({ threadId: "thr_1", pullRequests: [] }),
    ).toMatchObject({
      kind: "thread",
      value: "thr_1",
    });
  });
});
