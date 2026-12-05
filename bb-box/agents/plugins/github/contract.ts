import { contract, op, Type } from "@bb-box/agents-plugin";
import type { Resource } from "@bb-box/agents-protocol";

/** A person's connection to GitHub as every operation gives it. Never the token. */
export type GithubConnection = {
  connected: boolean;
  login?: string;
  name?: string;
  avatarUrl?: string;
  /** What the token may do, where GitHub says: a classic token's or an OAuth token's scopes. */
  scopes?: string[];
  /** When the token stops working, where GitHub says. */
  expiresAt?: number;
  connectedAt?: number;
  /**
   * Whether this server can connect by a code typed in at GitHub (`startConnect`), which
   * needs an OAuth app's client id. Where it is false, a token is the only way in.
   */
  deviceFlow?: boolean;
};

/** What a `pull-request` resource carries so it can be read again. */
export type PullRequestData = {
  host: string;
  owner: string;
  repo: string;
  number: number;
  url: string;
  /** Who put it on the thread's list: a person who linked it, else the agent's tools. */
  linkedBy?: "user" | "agent";
};

/** What was last read of a pull request. Times are milliseconds since the epoch. */
export type PullRequestState = {
  title: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  mergeable: "mergeable" | "conflicting" | "unknown";
  review: "approved" | "changes_requested" | "review_required" | null;
  /** The head commit's commit statuses and check runs, counted together. */
  checks: {
    state: "passing" | "failing" | "pending" | "none";
    passing: number;
    failing: number;
    pending: number;
  };
  head: string;
  base: string;
  headSha: string;
  author: string | null;
  updatedAt: number;
  mergedAt: number | null;
  closedAt: number | null;
  /** When it was last read. */
  syncedAt: number;
};

/** One of the caller's own pull requests, as the new thread page lists it. */
export type MyPullRequest = {
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: "open" | "draft" | "merged" | "closed";
  url: string;
  /** Milliseconds since the epoch. */
  updatedAt: number;
  mergedAt: number | null;
};

/** A page of the caller's pull requests, newest change first. */
export type MyPullRequests = {
  connected: boolean;
  items: MyPullRequest[];
  /** The page to ask for next; null at the end. */
  nextPage: number | null;
  /** How many of them were merged from `mergedSince` on, where it was asked. */
  mergedSinceCount?: number;
};

const ConnectionShape = Type.Unsafe<GithubConnection>(Type.Any());
const OnWork = {
  threadId: Type.String(),
  resourceId: Type.Optional(Type.String()),
};
const Opened = Type.Object({
  resourceId: Type.String(),
  url: Type.String(),
  number: Type.Number(),
  /** False when the branch already had an open pull request, which is the one tracked. */
  created: Type.Boolean(),
  message: Type.String(),
});

/** Every store operation here is the person's own (`own`): from a page the caller's, from a thread its starter's. */
export const github = contract("github", {
  connection: op({
    scope: "store",
    own: () => true,
    audit: false,
    input: Type.Object({}),
    output: ConnectionShape,
    description:
      "Whether the caller has connected GitHub, and as whom. Never the token.",
    doors: { http: { method: "GET", path: "/github/connection" } },
  }),
  connect: op({
    scope: "store",
    own: () => true,
    kind: "write",
    secret: ["token"],
    input: Type.Object({
      token: Type.String({ minLength: 1, maxLength: 1000 }),
    }),
    output: ConnectionShape,
    description:
      "Connect the caller's GitHub account with a personal access token",
    doors: { http: { method: "POST", path: "/github/connection" } },
  }),
  startConnect: op({
    scope: "store",
    own: () => true,
    kind: "write",
    input: Type.Object({}),
    output: Type.Object({
      userCode: Type.String(),
      verificationUri: Type.String(),
      expiresAt: Type.Number(),
      /** Seconds to leave between two calls of `pollConnect`. */
      interval: Type.Number(),
    }),
    description:
      "Begin connecting GitHub by a code the person types in at GitHub",
    doors: { http: { method: "POST", path: "/github/connection/device" } },
  }),
  pollConnect: op({
    scope: "store",
    own: () => true,
    kind: "write",
    input: Type.Object({}),
    output: Type.Object({
      status: Type.Union([
        Type.Literal("pending"),
        Type.Literal("done"),
        Type.Literal("expired"),
        Type.Literal("denied"),
      ]),
      interval: Type.Optional(Type.Number()),
      connection: Type.Optional(ConnectionShape),
    }),
    description: "Ask whether the person has typed the code in yet",
    doors: { http: { method: "POST", path: "/github/connection/device/poll" } },
  }),
  disconnect: op({
    scope: "store",
    own: () => true,
    kind: "write",
    input: Type.Object({}),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Forget the caller's GitHub connection",
    doors: { http: { method: "DELETE", path: "/github/connection" } },
  }),
  /** The caller's own pull requests across GitHub, newest change first, a page at a time. */
  pullRequests: op({
    scope: "store",
    own: () => true,
    audit: false,
    input: Type.Object({
      page: Type.Optional(Type.Number()),
      /** Also count those merged from this moment on (ms), with the first page. */
      mergedSince: Type.Optional(Type.Number()),
    }),
    output: Type.Unsafe<MyPullRequests>(Type.Any()),
    description:
      "The caller's own pull requests on GitHub, most recently changed first",
    doors: { http: { method: "GET", path: "/github/pull-requests" } },
  }),
  /** A person's connection as it is kept, for the thread that is about to use it. */
  sealed: op({
    scope: "store",
    own: () => true,
    internal: true,
    audit: false,
    input: Type.Object({}),
    // `store`: the store it is kept in, which what is sealed is bound to.
    output: Type.Object({
      sealed: Type.Union([Type.String(), Type.Null()]),
      store: Type.String(),
    }),
  }),

  /**
   * Whether the thread's creator is connected: what its pushes and pull requests would be as.
   * Theirs alone to ask, as the thread acts as them.
   */
  status: op({
    scope: "thread",
    thread: "write",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({
      connected: Type.Boolean(),
      login: Type.Optional(Type.String()),
    }),
    description: "Whether a thread's owner has connected GitHub, by login only",
    doors: { http: { method: "GET", path: "/github/:threadId/status" } },
  }),
  push: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    input: Type.Object({
      ...OnWork,
      setUpstream: Type.Optional(
        Type.Boolean({
          description:
            "Have the branch follow what it is pushed to. Default: yes.",
        }),
      ),
      force: Type.Optional(
        Type.Boolean({
          description:
            "Overwrite the branch on the remote (with --force-with-lease). Only when the person asked for it.",
        }),
      ),
    }),
    output: Type.Object({
      resourceId: Type.String(),
      branch: Type.String(),
      remote: Type.String(),
      message: Type.String(),
    }),
    description:
      "Push a worktree's or repository's branch to its remote, as the thread's owner",
    doors: {
      agent: {
        name: "push",
        description:
          "Push the branch of a tracked worktree or repository to its remote, as the person this thread belongs to. Without `resourceId` it is the worktree you are standing in. Never forces unless `force` is set.",
      },
      http: { method: "POST", path: "/github/:threadId/push" },
    },
  }),
  openPullRequest: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    input: Type.Object({
      ...OnWork,
      /** Default: the subject of the branch's last commit. */
      title: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
      body: Type.Optional(Type.String({ maxLength: 60_000 })),
      /** Default: the base the worktree was made from, else the repository's default branch. */
      base: Type.Optional(Type.String()),
      draft: Type.Optional(Type.Boolean()),
      /** `owner/repo`, where the remote's address does not say. */
      repository: Type.Optional(Type.String()),
    }),
    output: Opened,
    description:
      "Push a branch and open a pull request for it as the thread's owner",
    doors: {
      http: {
        method: "POST",
        path: "/github/:threadId/pull-requests",
        status: 201,
      },
    },
  }),
  track: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    input: Type.Object({
      threadId: Type.String(),
      url: Type.String({ minLength: 1 }),
    }),
    output: Type.Unsafe<Resource>(Type.Any()),
    description: "Put a pull request on a thread's list by its address",
    doors: {
      http: { method: "POST", path: "/github/:threadId/pull-requests/track" },
    },
  }),
  /** Read every tracked pull request that is not over again. What the thread's alarm does. */
  refresh: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    audit: false,
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({
      /** Pull requests asked about, how many of them had changed, and requests GitHub
       * answered with "not modified", which cost nothing against the rate limit. */
      checked: Type.Number(),
      changed: Type.Number(),
      notModified: Type.Number(),
      requests: Type.Number(),
    }),
    description: "Read a thread's open pull requests again",
    doors: { http: { method: "POST", path: "/github/:threadId/refresh" } },
  }),
});
