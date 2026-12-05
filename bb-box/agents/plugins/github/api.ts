import { withTimeout } from "@bb-box/agents-runtime";
import type {
  MyPullRequest,
  PullRequestData,
  PullRequestState,
} from "./contract.ts";

/** Where GitHub is: the API, and the site people and git use. */
export type GithubPlace = { apiUrl: string; webUrl: string; host: string };

export function placeFrom(
  env: Record<string, string | undefined>,
): GithubPlace {
  const trim = (value: string) => value.replace(/\/+$/, "");
  const webUrl = trim(env.AGENTS_GITHUB_WEB_URL ?? "https://github.com");
  return {
    apiUrl: trim(env.AGENTS_GITHUB_API_URL ?? "https://api.github.com"),
    webUrl,
    host: env.AGENTS_GITHUB_HOST ?? new URL(webUrl).host,
  };
}

export type Answer = {
  status: number;
  json: any;
  etag: string | null;
  headers: Headers;
};

/** One call of the REST API. With `etag` it is conditional: a 304 costs nothing. */
export async function call(
  place: GithubPlace,
  token: string,
  method: string,
  path: string,
  options: { body?: unknown; etag?: string | undefined } = {},
): Promise<Answer> {
  // A thread looks in on its pull requests from an alarm, every few minutes for as long as they
  // are open: the time limit is one that is cleared (see `withTimeout`).
  const { response, text } = await withTimeout(20_000, async (signal) => {
    const response = await fetch(`${place.apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "agents",
        ...(options.body === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...(options.etag === undefined
          ? {}
          : { "if-none-match": options.etag }),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
      signal,
    });
    return {
      response,
      text: response.status === 304 ? "" : await response.text(),
    };
  });
  let json: unknown = null;
  try {
    json = text === "" ? null : JSON.parse(text);
  } catch {
    json = null;
  }
  return {
    status: response.status,
    json,
    etag: response.headers.get("etag"),
    headers: response.headers,
  };
}

/** What GitHub said went wrong, in a line. */
export const reason = (answer: Answer): string => {
  const errors = Array.isArray(answer.json?.errors)
    ? answer.json.errors
        .map((one: any) => one?.message ?? one?.code)
        .filter(Boolean)
        .join("; ")
    : "";
  return `${answer.status} ${answer.json?.message ?? ""}${errors === "" ? "" : ` (${errors})`}`.trim();
};

/**
 * The rows of a search for pull requests (`/search/issues`), as the new thread page lists them.
 * An item that is not a pull request, or that lacks what a row needs, is left out.
 */
export function myPullRequests(json: any): MyPullRequest[] {
  const items: unknown[] = Array.isArray(json?.items) ? json.items : [];
  const rows: MyPullRequest[] = [];
  for (const item of items as any[]) {
    if (item?.pull_request === undefined || item.pull_request === null)
      continue;
    const where = /\/repos\/([^/]+)\/([^/]+)$/.exec(
      String(item.repository_url ?? ""),
    );
    const updatedAt = Date.parse(String(item.updated_at ?? ""));
    if (
      where === null ||
      typeof item.number !== "number" ||
      !Number.isFinite(updatedAt)
    )
      continue;
    const merged = Date.parse(String(item.pull_request.merged_at ?? ""));
    const mergedAt = Number.isFinite(merged) ? merged : null;
    rows.push({
      owner: decodeURIComponent(where[1]!),
      repo: decodeURIComponent(where[2]!),
      number: item.number,
      title: typeof item.title === "string" ? item.title : "",
      state:
        mergedAt !== null
          ? "merged"
          : item.state === "closed"
            ? "closed"
            : item.draft === true
              ? "draft"
              : "open",
      url:
        typeof item.html_url === "string"
          ? item.html_url
          : String(item.pull_request.html_url ?? ""),
      updatedAt,
      mergedAt,
    });
  }
  return rows;
}

/** A pull request's address, taken apart. Null for anything else. */
export function parsePullRequestUrl(
  text: string,
  place: GithubPlace,
): PullRequestData | null {
  const match = /https?:\/\/([^/\s]+)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/.exec(
    text,
  );
  if (match === null) return null;
  const [, host, owner, repo, number] = match;
  if (host !== place.host && host !== "github.com") return null;
  return {
    host: host!,
    owner: owner!,
    repo: repo!,
    number: Number(number),
    url: `${text.startsWith("http://") || match[0].startsWith("http://") ? "http" : "https"}://${host}/${owner}/${repo}/pull/${number}`,
  };
}

/** `owner/repo` from a remote's address, https or ssh. Null for a path or another host's. */
export function repositoryOfRemote(
  address: string,
): { owner: string; repo: string } | null {
  const match =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?[^/]+\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      address,
    ) ?? /^[\w.-]+@[\w.-]+:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(address);
  return match === null ? null : { owner: match[1]!, repo: match[2]! };
}

const at = (value: unknown): number | null => {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : null;
};

/** Commit statuses and check runs of one commit, counted as one. */
export function countChecks(
  status: any,
  runs: any,
): PullRequestState["checks"] {
  let passing = 0;
  let failing = 0;
  let pending = 0;
  for (const one of Array.isArray(status?.statuses) ? status.statuses : []) {
    if (one?.state === "success") passing++;
    else if (one?.state === "pending") pending++;
    else failing++;
  }
  for (const run of Array.isArray(runs?.check_runs) ? runs.check_runs : []) {
    if (run?.status !== "completed") pending++;
    else if (["success", "neutral", "skipped"].includes(run?.conclusion))
      passing++;
    else failing++;
  }
  const state =
    failing > 0
      ? "failing"
      : pending > 0
        ? "pending"
        : passing > 0
          ? "passing"
          : "none";
  return { state, passing, failing, pending };
}

/** What the reviews of a pull request come to: each reviewer's last word counts. */
export function reviewOf(
  reviews: any,
  requested: number,
): PullRequestState["review"] {
  const last = new Map<string, string>();
  for (const review of Array.isArray(reviews) ? reviews : []) {
    const who = review?.user?.login;
    if (typeof who !== "string") continue;
    if (review.state === "APPROVED" || review.state === "CHANGES_REQUESTED")
      last.set(who, review.state);
    else if (review.state === "DISMISSED") last.delete(who);
  }
  const words = [...last.values()];
  if (words.includes("CHANGES_REQUESTED")) return "changes_requested";
  if (words.includes("APPROVED")) return "approved";
  return requested > 0 ? "review_required" : null;
}

/** The ETags of what was last read of one pull request. */
export type Tags = { pull?: string; status?: string; runs?: string };

export type Read = {
  /** Undefined when nothing had changed. */
  state: PullRequestState | undefined;
  tags: Tags;
  requests: number;
  notModified: number;
};

/**
 * Read a pull request: itself, and for one that is open its head commit's statuses and check
 * runs. Every request is conditional on what was read before, so one that has not changed is
 * answered with 304s, which GitHub does not count. Reviews are read only when the pull request
 * itself changed, which a review makes it do.
 */
export async function readPullRequest(
  place: GithubPlace,
  token: string,
  data: PullRequestData,
  before: { state: PullRequestState | undefined; tags: Tags },
  now: number,
): Promise<Read> {
  const repo = `/repos/${data.owner}/${data.repo}`;
  const known = before.state;
  const tags: Tags = { ...before.tags };
  let requests = 1;
  let notModified = 0;
  const pull = await call(place, token, "GET", `${repo}/pulls/${data.number}`, {
    etag: known === undefined ? undefined : before.tags.pull,
  });
  if (pull.status !== 200 && pull.status !== 304) {
    throw new Error(
      `GitHub would not show ${data.owner}/${data.repo}#${data.number}: ${reason(pull)}`,
    );
  }
  let next: PullRequestState | undefined;
  if (pull.status === 304) notModified++;
  else {
    const body = pull.json;
    if (pull.etag !== null) tags.pull = pull.etag;
    requests++;
    const reviews = await call(
      place,
      token,
      "GET",
      `${repo}/pulls/${data.number}/reviews?per_page=100`,
    );
    const merged = body.merged === true || body.merged_at != null;
    next = {
      title: String(body.title ?? ""),
      state: merged ? "merged" : body.state === "closed" ? "closed" : "open",
      draft: body.draft === true,
      mergeable:
        body.mergeable === true
          ? "mergeable"
          : body.mergeable === false
            ? "conflicting"
            : "unknown",
      review: reviewOf(
        reviews.status === 200 ? reviews.json : [],
        Array.isArray(body.requested_reviewers)
          ? body.requested_reviewers.length
          : 0,
      ),
      checks:
        known?.headSha === body.head?.sha && known !== undefined
          ? known.checks
          : { state: "none", passing: 0, failing: 0, pending: 0 },
      head: String(body.head?.ref ?? ""),
      base: String(body.base?.ref ?? ""),
      headSha: String(body.head?.sha ?? ""),
      author: typeof body.user?.login === "string" ? body.user.login : null,
      updatedAt: at(body.updated_at) ?? now,
      mergedAt: at(body.merged_at),
      closedAt: at(body.closed_at),
      syncedAt: now,
    };
    if (known?.headSha !== next.headSha) {
      delete tags.status;
      delete tags.runs;
    }
  }
  const current = next ?? known!;
  // What a commit's checks say is asked while the pull request is open, and once more as it
  // is found to be over.
  if (
    current.headSha !== "" &&
    (current.state === "open" || next !== undefined)
  ) {
    const sha = current.headSha;
    requests += 2;
    const [status, runs] = await Promise.all([
      call(place, token, "GET", `${repo}/commits/${sha}/status`, {
        etag: tags.status,
      }),
      call(
        place,
        token,
        "GET",
        `${repo}/commits/${sha}/check-runs?per_page=100`,
        {
          etag: tags.runs,
        },
      ),
    ]);
    if (status.status === 304) notModified++;
    if (runs.status === 304) notModified++;
    if (status.status === 200 || runs.status === 200) {
      // The half that had not changed is not sent again, so it is asked for outright.
      const whole = async (answer: Answer, path: string) => {
        if (answer.status !== 304)
          return answer.status === 200 ? answer.json : null;
        requests++;
        const again = await call(place, token, "GET", path);
        return again.status === 200 ? again.json : null;
      };
      const checks = countChecks(
        await whole(status, `${repo}/commits/${sha}/status`),
        await whole(runs, `${repo}/commits/${sha}/check-runs?per_page=100`),
      );
      if (status.status === 200 && status.etag !== null)
        tags.status = status.etag;
      if (runs.status === 200 && runs.etag !== null) tags.runs = runs.etag;
      if (
        next !== undefined ||
        JSON.stringify(checks) !== JSON.stringify(current.checks)
      ) {
        next = { ...current, checks, syncedAt: now };
      }
    }
  }
  return { state: next, tags, requests, notModified };
}

/** What `gh pr view --json` is asked for on a machine: the fields `stateFromGh` reads. */
export const GH_VIEW_FIELDS =
  "state,isDraft,title,headRefName,baseRefName,headRefOid,mergedAt,closedAt,updatedAt,reviewDecision,statusCheckRollup,mergeable,author";

/** Where a person's own `gh` is commonly installed, beside what the machine's PATH names. */
const GH_PLACES = [
  "$HOME/.local/bin",
  "$HOME/bin",
  "/usr/local/bin",
  "/opt/homebrew/bin",
  "/home/linuxbrew/.linuxbrew/bin",
];

/**
 * The command that asks `gh` on a machine about one pull request, by its address. The
 * machine's own PATH comes first; after it the places a person's `gh` is usually in. A
 * daemon is often started from somewhere whose PATH is short (a desktop session, a service),
 * and `gh` in `~/.local/bin` or Homebrew's directory was then not found at all: the owner's
 * was not (2026-10-14).
 */
export const ghViewCommand = (url: string): string =>
  `PATH="$PATH:${GH_PLACES.join(":")}" gh pr view '${url.replaceAll("'", `'\\''`)}' --json ${GH_VIEW_FIELDS} 2>/dev/null`;

/**
 * A pull request's state from what `gh pr view --json` printed, in the words the API's answer
 * is kept in. Undefined for anything that is not that: an error, a sign-in prompt, nothing.
 */
export function stateFromGh(
  output: string,
  now: number,
): PullRequestState | undefined {
  let body: any;
  try {
    body = JSON.parse(output.slice(Math.max(0, output.indexOf("{"))));
  } catch {
    return undefined;
  }
  if (typeof body !== "object" || body === null) return undefined;
  const state =
    body.state === "MERGED"
      ? "merged"
      : body.state === "CLOSED"
        ? "closed"
        : body.state === "OPEN"
          ? "open"
          : undefined;
  if (state === undefined) return undefined;
  let passing = 0;
  let failing = 0;
  let pending = 0;
  for (const one of Array.isArray(body.statusCheckRollup)
    ? body.statusCheckRollup
    : []) {
    if (one?.status === undefined && typeof one?.state === "string") {
      // A commit status says its state outright.
      if (one.state === "SUCCESS") passing++;
      else if (one.state === "PENDING" || one.state === "EXPECTED") pending++;
      else failing++;
    } else if (one?.status !== "COMPLETED") pending++;
    else if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(one?.conclusion))
      passing++;
    else failing++;
  }
  return {
    title: String(body.title ?? ""),
    state,
    draft: body.isDraft === true,
    mergeable:
      body.mergeable === "MERGEABLE"
        ? "mergeable"
        : body.mergeable === "CONFLICTING"
          ? "conflicting"
          : "unknown",
    review:
      body.reviewDecision === "APPROVED"
        ? "approved"
        : body.reviewDecision === "CHANGES_REQUESTED"
          ? "changes_requested"
          : body.reviewDecision === "REVIEW_REQUIRED"
            ? "review_required"
            : null,
    checks: {
      state:
        failing > 0
          ? "failing"
          : pending > 0
            ? "pending"
            : passing > 0
              ? "passing"
              : "none",
      passing,
      failing,
      pending,
    },
    head: String(body.headRefName ?? ""),
    base: String(body.baseRefName ?? ""),
    headSha: String(body.headRefOid ?? ""),
    author: typeof body.author?.login === "string" ? body.author.login : null,
    updatedAt: at(body.updatedAt) ?? now,
    mergedAt: at(body.mergedAt),
    closedAt: at(body.closedAt),
    syncedAt: now,
  };
}

/**
 * When to look again. Every `activeMs` while the thread is being worked in, which it counts as
 * for `activeForMs` after the last thing that happened in it; every `idleMs` after that while
 * someone has it open. With nobody looking, the longer it has been quiet the less often: each
 * step of `unwatched` holds once the thread has been quiet for its `quietForMs`.
 *
 * Every look wakes the thread, and a pull request that is never merged is looked at for good, so
 * this is what a thread nobody uses costs. All of it is here, to be changed in one place (or to
 * give way to GitHub telling us, with a webhook).
 */
export type Cadence = {
  activeMs: number;
  idleMs: number;
  activeForMs: number;
  /** In rising order of `quietForMs`. */
  unwatched: readonly { quietForMs: number; everyMs: number }[];
};
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DEFAULT_CADENCE: Cadence = {
  activeMs: MINUTE,
  idleMs: 5 * MINUTE,
  activeForMs: HOUR,
  unwatched: [
    { quietForMs: 2 * HOUR, everyMs: 30 * MINUTE },
    { quietForMs: 24 * HOUR, everyMs: 2 * HOUR },
  ],
};

/**
 * The steps of `Cadence.unwatched` as a deployment writes them: `quietForMs:everyMs`, with commas
 * between. Undefined for anything else.
 */
export function unwatchedSteps(
  text: string | undefined,
): Cadence["unwatched"] | undefined {
  if (text === undefined || text.trim() === "") return undefined;
  const steps = text.split(",").map((step) => {
    const [quietForMs, everyMs] = step
      .split(":")
      .map((part) => Number(part.trim()));
    return {
      quietForMs: quietForMs ?? Number.NaN,
      everyMs: everyMs ?? Number.NaN,
    };
  });
  return steps.every((step) => step.quietForMs >= 0 && step.everyMs > 0)
    ? steps.sort((a, b) => a.quietForMs - b.quietForMs)
    : undefined;
}

/**
 * When a thread's pull requests are next read. `watched` is whether someone has the thread open:
 * opening one that was being left alone makes this now, or soon.
 */
export function nextRefreshAt(
  last: { refreshedAt: number; activityAt: number },
  now: number,
  cadence: Cadence = DEFAULT_CADENCE,
  watched = true,
): number {
  const quiet = now - last.activityAt;
  let every = quiet < cadence.activeForMs ? cadence.activeMs : cadence.idleMs;
  if (!watched) {
    for (const step of cadence.unwatched) {
      if (quiet >= step.quietForMs) every = Math.max(every, step.everyMs);
    }
  }
  return Math.max(now, last.refreshedAt + every);
}
