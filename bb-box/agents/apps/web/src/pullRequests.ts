// agents: a thread's pull requests as the web app shows them (the sidebar's badge and mini-list,
// the palette, the thread's panel, the header), read straight from Agents' own facts
// (`PullRequestFact`, a row's `facts.pullRequests`: the github plugin's tracked pull requests). A
// pull request whose branches were not read yet (no `head`/`base`) is "waiting for the host": it
// shows as open, without a title. Chains are the pull requests whose base branch is another's head,
// in one repository. See docs/backend-for-front.md, "Pull requests and source control".
import type { PullRequestFact } from "@bb-box/agents-protocol";
import { parseChangeRequestUrl } from "@bb-box/agents-shared/changeRequestUrl";
import { canonicalRepositoryKey } from "@bb-box/agents-shared/sourceControl";

export type { PullRequestFact };

/** What was read of a pull request at its host, once its branches were. */
export interface PullRequestRead {
  readonly state: PullRequestFact["state"];
  readonly title: string;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly isDraft: boolean;
  /** ISO times, as the panel's relative times take them. */
  readonly updatedAt: string;
  readonly syncedAt: string;
  readonly closedAt: string | null;
  readonly mergedAt: string | null;
  readonly reviewDecision:
    | "approved"
    | "changes-requested"
    | "review-required"
    | null;
  readonly checksState: "passing" | "failing" | "pending" | null;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const REVIEW = {
  approved: "approved",
  changes_requested: "changes-requested",
  review_required: "review-required",
} as const;
const nonBlank = (
  text: string | null | undefined,
  fallback: string,
): string => {
  const trimmed = (text ?? "").trim();
  return trimmed === "" ? fallback : trimmed;
};

/** The host as a link names it: lower case, without a port. */
export const pullRequestHost = (pr: PullRequestFact): string =>
  pr.host.toLowerCase().replace(/:\d+$/, "");

/** `owner/repo`. */
export const pullRequestRepository = (pr: PullRequestFact): string =>
  `${pr.owner}/${pr.repo}`;

/** When the thread began to track it (ISO). */
export const pullRequestTrackedAt = (pr: PullRequestFact): string =>
  iso(pr.trackedAt ?? pr.updatedAt);

/** Who tracked it: a person linked it, or the agent's tools did. */
export const pullRequestTrackedBy = (
  pr: PullRequestFact,
): "manual" | "agent" => (pr.trackedBy === "user" ? "manual" : "agent");

const reads = new WeakMap<PullRequestFact, PullRequestRead | null>();

/** What was read of it at its host; null while its branches are not known yet. */
export function pullRequestRead(pr: PullRequestFact): PullRequestRead | null {
  const known = reads.get(pr);
  if (known !== undefined) return known;
  const read: PullRequestRead | null =
    pr.head === undefined || pr.base === undefined
      ? null
      : {
          state: pr.state,
          title: nonBlank(pr.title, `#${pr.number}`),
          headBranch: pr.head,
          baseBranch: pr.base,
          isDraft: pr.draft,
          updatedAt: iso(pr.updatedAt),
          syncedAt: iso(pr.updatedAt),
          closedAt:
            (pr.closedAt ?? pr.mergedAt) == null
              ? null
              : iso((pr.closedAt ?? pr.mergedAt)!),
          mergedAt: pr.mergedAt == null ? null : iso(pr.mergedAt),
          reviewDecision: pr.review == null ? null : REVIEW[pr.review],
          checksState:
            pr.checks === undefined || pr.checks === "none" ? null : pr.checks,
        };
  reads.set(pr, read);
  return read;
}

const keys = new WeakMap<
  PullRequestFact,
  { host: string; repository: string; number: number }
>();

/** Its host, repository and number as a link compares them (an Azure DevOps-style key made canonical). */
function normalizedKeyOf(pr: PullRequestFact) {
  let key = keys.get(pr);
  if (key === undefined) {
    const repository = pullRequestRepository(pr);
    const parsed = parseChangeRequestUrl(pr.url);
    const authority =
      parsed?.repository === repository.trim().toLowerCase() &&
      parsed.number === pr.number
        ? parsed.authority
        : undefined;
    const canonical = canonicalRepositoryKey(
      `${(authority ?? pullRequestHost(pr)).trim().toLowerCase()}/${repository.trim().toLowerCase()}`,
    );
    const separator = canonical.indexOf("/");
    key = {
      host: canonical.slice(0, separator),
      repository: canonical.slice(separator + 1),
      number: pr.number,
    };
    keys.set(pr, key);
  }
  return key;
}

/** `host/owner/repo#number`, the same for one pull request however it was named. */
export function pullRequestKeyOf(pr: PullRequestFact): string {
  const key = normalizedKeyOf(pr);
  return `${key.host}/${key.repository}#${key.number}`;
}

/** Whether a pull request is this one: an address parsed by `parseChangeRequestUrl`. */
export function isPullRequest(
  pr: PullRequestFact,
  other: {
    readonly host: string;
    readonly repository: string;
    readonly number: number;
    readonly authority?: string;
  },
): boolean {
  const canonical = canonicalRepositoryKey(
    `${(other.authority ?? other.host).trim().toLowerCase()}/${other.repository.trim().toLowerCase()}`,
  );
  return pullRequestKeyOf(pr) === `${canonical}#${other.number}`;
}

const isOpen = (pr: PullRequestFact): boolean => {
  const read = pullRequestRead(pr);
  return read === null || read.state === "open";
};

const latestUpdatedAt = (pr: PullRequestFact): number =>
  pullRequestRead(pr) === null ? (pr.trackedAt ?? pr.updatedAt) : pr.updatedAt;

/** Pull requests whose base branch is another's head, bottom first; `depths` 0 at the base. */
export interface PullRequestChain {
  readonly layers: ReadonlyArray<PullRequestFact>;
  readonly depths: ReadonlyArray<number>;
}

export function pullRequestChains(
  prs: ReadonlyArray<PullRequestFact>,
): ReadonlyArray<PullRequestChain> {
  const chains: Array<PullRequestChain> = [];
  const placed = new Set<string>();
  const branchKey = (pr: PullRequestFact, branch: string) => {
    const key = normalizedKeyOf(pr);
    return `${key.host}/${key.repository}:${branch}`;
  };
  const byHead = new Map<string, PullRequestFact | null>();
  for (const pr of prs) {
    const read = pullRequestRead(pr);
    if (read === null) continue;
    const key = branchKey(pr, read.headBranch);
    byHead.set(key, byHead.has(key) ? null : pr);
  }
  const parentOf = (pr: PullRequestFact) => {
    const read = pullRequestRead(pr);
    if (read === null) return undefined;
    const parent = byHead.get(branchKey(pr, read.baseBranch));
    return parent == null || parent === pr ? undefined : parent;
  };
  const children = new Map<string, Array<PullRequestFact>>();
  for (const pr of prs) {
    const parent = parentOf(pr);
    if (parent === undefined) continue;
    const key = pullRequestKeyOf(parent);
    const siblings = children.get(key) ?? [];
    siblings.push(pr);
    children.set(key, siblings);
  }
  for (const base of prs) {
    if (parentOf(base) !== undefined) continue;
    const layers: Array<PullRequestFact> = [];
    const depths: Array<number> = [];
    const pending: Array<{
      readonly pr: PullRequestFact;
      readonly depth: number;
    }> = [{ pr: base, depth: 0 }];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const key = pullRequestKeyOf(next.pr);
      // Two pull requests with one identity would otherwise share a child list and expand forever.
      if (placed.has(key)) continue;
      placed.add(key);
      layers.push(next.pr);
      depths.push(next.depth);
      const below = children.get(key) ?? [];
      for (let index = below.length - 1; index >= 0; index -= 1) {
        pending.push({ pr: below[index]!, depth: next.depth + 1 });
      }
    }
    if (layers.length > 0) chains.push({ layers, depths });
  }
  for (const pr of prs) {
    if (!placed.has(pullRequestKeyOf(pr)))
      chains.push({ layers: [pr], depths: [0] });
  }
  return chains;
}

function layersFromTop(chain: PullRequestChain): Array<PullRequestFact> {
  return chain.layers
    .map((pr, index) => ({ pr, index, depth: chain.depths[index]! }))
    .sort((left, right) => right.depth - left.depth || right.index - left.index)
    .map((entry) => entry.pr);
}

/**
 * The one a thread is shown with: the only open one; of several open, the top of the chain
 * tracked last; of none open, the top of the only chain, else the last updated.
 */
export function currentPullRequest(
  prs: ReadonlyArray<PullRequestFact>,
): PullRequestFact | null {
  if (prs.length === 0) return null;
  const open = prs.filter(isOpen);
  if (open.length === 1) return open[0]!;
  const chains = pullRequestChains(prs);
  if (open.length > 1) {
    const trackedAt = (pr: PullRequestFact) => pr.trackedAt ?? pr.updatedAt;
    const openChains = chains
      .map((chain) => layersFromTop(chain).filter(isOpen))
      .filter((layers) => layers.length > 0)
      .sort(
        (left, right) =>
          Math.max(...right.map(trackedAt)) - Math.max(...left.map(trackedAt)),
      );
    return openChains.flat()[0]!;
  }
  if (chains.length === 1) return layersFromTop(chains[0]!)[0]!;
  return [...prs].sort(
    (left, right) => latestUpdatedAt(right) - latestUpdatedAt(left),
  )[0]!;
}

export type PullRequestBadge = {
  readonly state: "open" | "closed" | "merged" | "draft";
} & (
  | { readonly kind: "stack"; readonly layers: number }
  | { readonly kind: "pull-request"; readonly others: number }
);

/** The row's badge: one pull request (and how many others), or a chain of them. */
export function pullRequestBadge(
  prs: ReadonlyArray<PullRequestFact> | undefined,
): PullRequestBadge | null {
  const all = prs ?? [];
  if (all.length === 0) return null;
  const states = all.map((pr) => pullRequestRead(pr)?.state ?? "open");
  const state = all.every((pr) => {
    const read = pullRequestRead(pr);
    return read?.state === "open" && read.isDraft;
  })
    ? "draft"
    : states.includes("open")
      ? "open"
      : states.every((entry) => entry === "merged")
        ? "merged"
        : "closed";
  const chains = pullRequestChains(all);
  if (all.length > 1 && chains.length === 1)
    return { kind: "stack", layers: all.length, state };
  return { kind: "pull-request", others: all.length - 1, state };
}

/** What a search of rows matches a thread's pull requests by. */
export function pullRequestSearchTerms(thread: {
  readonly pullRequests?: ReadonlyArray<PullRequestFact> | undefined;
}): string[] {
  return (thread.pullRequests ?? []).flatMap((pr) => [
    `#${pr.number}`,
    `${pullRequestRepository(pr)}#${pr.number}`,
    pr.url,
    pullRequestRead(pr)?.title ?? "",
  ]);
}

export interface PullRequestListLine {
  readonly pr: PullRequestFact;
  readonly depth: number;
  readonly chainKey: string;
  /** On a chain's first line: how many it has. */
  readonly chain: { readonly size: number } | null;
}

/** The panel's and the mini-list's lines: chains updated last first, each from its base. */
export function pullRequestListLines(
  chains: ReadonlyArray<PullRequestChain>,
): ReadonlyArray<PullRequestListLine> {
  const ordered = [...chains].sort(
    (left, right) =>
      Math.max(...right.layers.map(latestUpdatedAt)) -
      Math.max(...left.layers.map(latestUpdatedAt)),
  );
  return ordered.flatMap((chain) => {
    const bottom = chain.layers[0]!;
    const chainKey = `${pullRequestHost(bottom)}/${pullRequestRepository(bottom)}#${bottom.number}`;
    return chain.layers.map((pr, index) => ({
      pr,
      depth: chain.depths[index]!,
      chainKey,
      chain:
        index === 0 && chain.layers.length > 1
          ? { size: chain.layers.length }
          : null,
    }));
  });
}

export interface ThreadReferenceCopyTarget {
  readonly kind: "pull-request" | "thread";
  readonly value: string;
  readonly clipboardTarget: string;
  readonly successTitle: string;
  readonly failureTitle: string;
}

/** What "Copy reference" copies: the address of the pull request a thread shows, else its id. */
export function threadReferenceCopyTarget(input: {
  readonly threadId: string;
  readonly pullRequests: ReadonlyArray<PullRequestFact>;
  readonly linkedPullRequestUrl?: string | null;
}): ThreadReferenceCopyTarget {
  const pullRequestUrl =
    currentPullRequest(input.pullRequests)?.url ?? input.linkedPullRequestUrl;
  return pullRequestUrl
    ? {
        kind: "pull-request",
        value: pullRequestUrl,
        clipboardTarget: "pull request link",
        successTitle: "PR link copied",
        failureTitle: "Failed to copy PR link",
      }
    : {
        kind: "thread",
        value: input.threadId,
        clipboardTarget: "thread ID",
        successTitle: "Thread ID copied",
        failureTitle: "Failed to copy thread ID",
      };
}

/**
 * The thread, of these, that tracks this GitHub pull request (a prompt link names one): the one
 * updated last.
 */
export function threadOfPullRequest<
  T extends {
    readonly updatedAt: string;
    readonly pullRequests?: ReadonlyArray<PullRequestFact> | undefined;
  },
>(
  threads: ReadonlyArray<T>,
  pullRequest: {
    readonly owner: string;
    readonly name: string;
    readonly number: number;
  },
): T | undefined {
  const key = `${canonicalRepositoryKey(`github.com/${`${pullRequest.owner}/${pullRequest.name}`.trim().toLowerCase()}`)}#${pullRequest.number}`;
  let latest: T | undefined;
  for (const thread of threads) {
    if (latest !== undefined && thread.updatedAt <= latest.updatedAt) continue;
    if ((thread.pullRequests ?? []).some((pr) => pullRequestKeyOf(pr) === key))
      latest = thread;
  }
  return latest;
}
