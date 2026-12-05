import type {
  PullRequestFact,
  ThreadFacts,
  ThreadSummary,
  ThreadViewer,
} from "@bb-box/agents-protocol";
import { NO_VIEWER } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import { threadShellOf } from "./threadShell";

const s = (n: number) => 1_700_000_000_000 + n * 1000;

const summaryOf = (over: Partial<ThreadSummary> = {}): ThreadSummary =>
  ({
    id: "t1",
    title: "Fix the build",
    kind: "chat",
    status: "idle",
    private: false,
    createdBy: "u1",
    ownerId: "u1",
    settledAt: null,
    settledBy: null,
    autoSettleDisabledAt: null,
    parentId: null,
    place: null,
    model: "anthropic/claude",
    thinking: "medium",
    createdAt: s(0),
    updatedAt: s(1),
    archivedAt: null,
    unread: false,
    pinnedAt: null,
    ...over,
  }) as ThreadSummary;

const factsOf = (over: Partial<ThreadFacts> = {}): ThreadFacts => ({
  latestRun: {
    id: "m1",
    status: "completed",
    requestedAt: s(2),
    startedAt: s(3),
    endedAt: s(9),
  },
  pending: null,
  lastUserMessageAt: s(2),
  latestMessage: { id: "a1", role: "assistant", text: "Done.", at: s(9) },
  queued: 0,
  queueHeld: false,
  lastError: null,
  pullRequests: [],
  ...over,
});

const viewerOf = (over: Partial<ThreadViewer> = {}): ThreadViewer => ({
  ...NO_VIEWER,
  role: "owner" as ThreadViewer["role"],
  inboxAt: s(0),
  ...over,
});

const pr = (over: Partial<PullRequestFact> = {}): PullRequestFact => ({
  url: "https://GitHub.com:443/acme/app/pull/7",
  host: "GitHub.com:443",
  owner: "acme",
  repo: "app",
  number: 7,
  title: "Fix it",
  state: "open",
  draft: false,
  updatedAt: s(20),
  ...over,
});

const read = { head: "fix", base: "main" };

const CASES: Record<string, [ThreadSummary, string?]> = {
  "never ran, no facts": [summaryOf({ updatedAt: s(0) })],
  "no facts, idle after a change": [summaryOf()],
  "no facts, working": [summaryOf({ status: "working" })],
  "no facts, working, launched here": [
    summaryOf({ status: "working" }),
    "u-first",
  ],
  "no facts, waiting": [summaryOf({ status: "waiting" })],
  "no facts, error": [summaryOf({ status: "error" })],
  "no facts, viewer pinned + visited": [
    summaryOf({
      viewer: viewerOf({ pinnedAt: s(4), pinOrderKey: "a", visitedAt: s(5) }),
    }),
  ],
  completed: [summaryOf({ facts: factsOf() })],
  "completed, run id already a run id": [
    summaryOf({
      facts: factsOf({
        latestRun: {
          id: "run:x",
          status: "completed",
          requestedAt: s(2),
          startedAt: null,
          endedAt: null,
        },
      }),
    }),
  ],
  running: [
    summaryOf({
      status: "working",
      facts: factsOf({
        latestRun: {
          id: "m2",
          status: "running",
          requestedAt: s(5),
          startedAt: s(6),
          endedAt: null,
        },
      }),
    }),
  ],
  "running, not started": [
    summaryOf({
      status: "working",
      facts: factsOf({
        latestRun: {
          id: "m2",
          status: "running",
          requestedAt: s(5),
          startedAt: null,
          endedAt: null,
        },
      }),
    }),
  ],
  interrupted: [
    summaryOf({
      facts: factsOf({
        latestRun: {
          id: "m2",
          status: "interrupted",
          requestedAt: s(5),
          startedAt: s(6),
          endedAt: s(7),
        },
      }),
    }),
  ],
  "failed, no class": [
    summaryOf({
      status: "error",
      facts: factsOf({
        latestRun: {
          id: "m2",
          status: "failed",
          requestedAt: s(5),
          startedAt: s(6),
          endedAt: s(7),
        },
        lastError: { message: "Boom" },
      }),
    }),
  ],
  "failed, usage limit": [
    summaryOf({
      status: "error",
      facts: factsOf({
        latestRun: {
          id: "m2",
          status: "failed",
          requestedAt: s(5),
          startedAt: s(6),
          endedAt: null,
        },
        lastError: { message: "Limit", class: "usage_limit", resetAt: s(99) },
      }),
    }),
  ],
  "failed, unknown class": [
    summaryOf({
      facts: factsOf({
        latestRun: {
          id: "m2",
          status: "failed",
          requestedAt: s(5),
          startedAt: s(6),
          endedAt: s(7),
        },
        lastError: { message: "x", class: "weird" },
      }),
    }),
  ],
  "failed, no error": [
    summaryOf({
      facts: factsOf({
        latestRun: {
          id: "m2",
          status: "failed",
          requestedAt: s(5),
          startedAt: s(6),
          endedAt: s(7),
        },
      }),
    }),
  ],
  "no run, a message": [
    summaryOf({ facts: factsOf({ latestRun: null, lastUserMessageAt: null }) }),
  ],
  "no run, no message": [
    summaryOf({
      facts: factsOf({
        latestRun: null,
        latestMessage: null,
        lastUserMessageAt: null,
      }),
    }),
  ],
  "pending approval": [
    summaryOf({
      status: "waiting",
      facts: factsOf({
        pending: { id: "r1", kind: "approval", createdAt: s(8) },
      }),
    }),
  ],
  "pending question": [
    summaryOf({
      status: "waiting",
      facts: factsOf({
        pending: { id: "r1", kind: "question", createdAt: s(8) },
      }),
    }),
  ],
  "pending secret": [
    summaryOf({
      status: "waiting",
      facts: factsOf({
        pending: { id: "r1", kind: "secret", createdAt: s(8) },
      }),
    }),
  ],
  "pending other": [
    summaryOf({
      status: "waiting",
      facts: factsOf({ pending: { id: "r1", kind: "other", createdAt: s(8) } }),
    }),
  ],
  "pending while running": [
    summaryOf({
      status: "waiting",
      facts: factsOf({
        latestRun: {
          id: "m2",
          status: "running",
          requestedAt: s(5),
          startedAt: s(6),
          endedAt: null,
        },
        pending: { id: "r1", kind: "question", createdAt: s(8) },
      }),
    }),
  ],
  // What a server from before plan mode was cut said of a thread in plan mode with a plan.
  "saved in plan mode with a plan": [
    summaryOf({
      ...({ interactionMode: "plan" } as Partial<ThreadSummary>),
      facts: { ...factsOf(), hasPlan: true } as ThreadFacts,
    }),
  ],
  "stored facts without pullRequests": [
    summaryOf({
      facts: {
        ...factsOf(),
        pullRequests: undefined,
      } as unknown as ThreadFacts,
    }),
  ],
  retitling: [
    summaryOf({ facts: factsOf({ retitling: { startedAt: s(11) } }) }),
  ],
  "blank title": [summaryOf({ title: "  ", facts: factsOf() })],
  "pull requests of each state": [
    summaryOf({
      facts: factsOf({
        pullRequests: [
          pr({
            ...read,
            number: 1,
            state: "merged",
            mergedAt: s(30),
            review: "approved",
            checks: "passing",
            trackedAt: s(10),
          }),
          pr({
            ...read,
            number: 2,
            state: "closed",
            closedAt: s(31),
            review: "changes_requested",
            checks: "failing",
            trackedBy: "user",
          }),
          pr({
            ...read,
            number: 3,
            draft: true,
            review: "review_required",
            checks: "pending",
            title: " ",
          }),
          pr({ ...read, number: 4, review: null, checks: "none" }),
          pr({ number: 5 }),
        ],
      }),
    }),
  ],
  "pull requests none open": [
    summaryOf({
      facts: factsOf({
        pullRequests: [
          pr({ ...read, state: "closed" }),
          pr({ ...read, number: 9, state: "merged" }),
        ],
      }),
    }),
  ],
  "a place: worktree with a remote": [
    summaryOf({
      facts: factsOf({
        workplace: {
          machine: "bee",
          path: "/home/me/wt",
          resourceId: "r",
          git: true,
          branch: "fix",
          repository: " app ",
          remote: " acme/app ",
        },
      }),
    }),
  ],
  "a place: home of a machine": [
    summaryOf({
      facts: factsOf({
        workplace: {
          machine: "bee",
          path: null,
          resourceId: null,
          git: false,
          branch: null,
        },
      }),
    }),
  ],
  "a place: blank repository and remote": [
    summaryOf({
      facts: factsOf({
        workplace: {
          machine: "bee",
          path: "/x",
          resourceId: null,
          git: true,
          branch: "b",
          repository: "",
          remote: "",
        },
      }),
    }),
  ],
  "no thinking, blank model": [
    summaryOf({ model: " ", thinking: "off", facts: factsOf() }),
  ],
  "empty thinking": [
    summaryOf({ thinking: "" as ThreadSummary["thinking"], facts: factsOf() }),
  ],
  "started by a schedule": [summaryOf({ createdBy: null, facts: factsOf() })],
  "a sub-thread": [
    summaryOf({
      parentId: "p1",
      title: "Subagent: /root/work/fix_tests",
      facts: factsOf(),
    }),
  ],
  "a sub-thread, plain title": [
    summaryOf({ parentId: "p1", title: "Look around", facts: factsOf() }),
  ],
  archived: [summaryOf({ archivedAt: s(40), facts: factsOf() })],
  "settled for all": [
    summaryOf({
      settledAt: s(12),
      settledBy: "auto",
      viewer: viewerOf(),
      facts: factsOf(),
    }),
  ],
  "settled by the viewer": [
    summaryOf({ viewer: viewerOf({ settledAt: s(13) }), facts: factsOf() }),
  ],
  "settled by a viewer who stopped watching": [
    summaryOf({
      viewer: viewerOf({
        role: null,
        inboxAt: null,
        settledAt: s(13),
        snoozedUntil: s(50),
        snoozedAt: s(14),
      }),
      facts: factsOf(),
    }),
  ],
  unsettled: [
    summaryOf({ viewer: viewerOf({ unsettledAt: s(15) }), facts: factsOf() }),
  ],
  "settled and unsettled": [
    summaryOf({
      settledAt: s(12),
      viewer: viewerOf({ unsettledAt: s(15) }),
      facts: factsOf(),
    }),
  ],
  snoozed: [
    summaryOf({
      viewer: viewerOf({ snoozedUntil: s(50), snoozedAt: s(14) }),
      facts: factsOf(),
    }),
  ],
  "pinned by the viewer, keys": [
    summaryOf({
      viewer: viewerOf({
        pinnedAt: s(16),
        pinOrderKey: "k1",
        activeOrderKey: "k2",
      }),
      facts: factsOf(),
    }),
  ],
  "pinned on the summary, no viewer": [
    summaryOf({ pinnedAt: s(17), facts: factsOf() }),
  ],
  "visited / never visited": [
    summaryOf({ viewer: viewerOf({ visitedAt: s(18) }), facts: factsOf() }),
  ],
  "viewer who never visited": [
    summaryOf({ viewer: viewerOf(), facts: factsOf() }),
  ],
  "auto-settle disabled": [
    summaryOf({ autoSettleDisabledAt: s(19), facts: factsOf() }),
  ],
};

describe("threadShellOf", () => {
  // Frozen while Agents' shell row (`threadRowOf` + `presentThreadShell`) still existed, each
  // asserted equal to it then.
  it.each(Object.entries(CASES))(
    "%s: as Agents' shell row presented it",
    (_name, [summary, first]) => {
      expect(threadShellOf(summary, first)).toMatchSnapshot();
    },
  );
});
