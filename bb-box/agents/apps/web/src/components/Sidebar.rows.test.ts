// The sidebar's reading of a thread's row as the backend's facts make it (threadShell.ts): its
// status, pill, pull request badge and plan. Moved from the former packages/front's translate tests, which
// read Agents' shell row of the same facts.
import type {
  PullRequestFact,
  ThreadFacts,
  ThreadSummary,
  ThreadViewer,
} from "@bb-box/agents-protocol";
import { NO_VIEWER, shownPullRequest } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import { pullRequestBadge as resolveThreadPullRequestBadge } from "../pullRequests";
import { threadShellOf } from "../threadShell";
import {
  resolveSidebarThreadStatus,
  resolveThreadStatusPill,
} from "./Sidebar.logic";

const T0 = Date.parse("2026-01-01T00:00:00.000Z");
const s = (seconds: number) => T0 + seconds * 1000;

const summaryOf = (over: Partial<ThreadSummary> = {}): ThreadSummary =>
  ({
    id: "thr_1",
    title: "A thread",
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
    createdAt: T0,
    updatedAt: s(1),
    archivedAt: null,
    unread: false,
    pinnedAt: null,
    ...over,
  }) as ThreadSummary;

const facts = (patch: Partial<ThreadFacts> = {}): ThreadFacts => ({
  latestRun: {
    id: "u1",
    status: "completed",
    requestedAt: s(1),
    startedAt: s(1),
    endedAt: s(3),
  },
  pending: null,
  lastUserMessageAt: s(1),
  latestMessage: { id: "m2", role: "assistant", text: "Hello there", at: s(3) },
  queued: 0,
  queueHeld: false,
  lastError: null,
  pullRequests: [],
  ...patch,
});
const running = {
  id: "u1",
  status: "running" as const,
  requestedAt: s(1),
  startedAt: s(1),
  endedAt: null,
};
const viewer = (patch: Partial<ThreadViewer>): ThreadViewer => ({
  ...NO_VIEWER,
  role: "owner" as ThreadViewer["role"],
  inboxAt: T0,
  ...patch,
});
const rowOf = (
  patch: Partial<ThreadFacts> = {},
  over: Partial<ThreadSummary> = {},
) => threadShellOf(summaryOf({ facts: facts(patch), ...over }));

describe("the sidebar row", () => {
  it("reads as working, ready, failed, approval and input", () => {
    const status = (patch: Partial<ThreadFacts>) =>
      resolveSidebarThreadStatus(rowOf(patch));
    expect(status({ latestRun: running })).toBe("working");
    expect(status({})).toBe("ready");
    expect(
      status({
        latestRun: { ...running, status: "interrupted", endedAt: s(3) },
      }),
    ).toBe("ready");
    expect(
      status({
        latestRun: { ...running, status: "failed", endedAt: s(3) },
        lastError: { message: "boom" },
      }),
    ).toBe("failed");
    expect(
      status({
        latestRun: { ...running, status: "failed", endedAt: s(3) },
        lastError: { message: "limit", class: "usage_limit" },
      }),
    ).toBe("limited");
    expect(
      status({
        latestRun: running,
        pending: { id: "req_1", kind: "approval", createdAt: s(2) },
      }),
    ).toBe("approval");
    expect(
      status({
        latestRun: running,
        pending: { id: "req_2", kind: "question", createdAt: s(2) },
      }),
    ).toBe("input");
    // A secret is asked for on a card in the timeline: the row waits for input, not an approval.
    expect(
      status({
        latestRun: running,
        pending: { id: "sec_1", kind: "secret", createdAt: s(2) },
      }),
    ).toBe("input");
    expect(
      status({ latestRun: null, latestMessage: null, lastUserMessageAt: null }),
    ).toBe("ready");
  });

  it("names the run of a thread just launched after its first message, before the backend's facts say so", () => {
    const summary = summaryOf({ status: "working", updatedAt: s(1) });
    expect(threadShellOf(summary, "u1")).toMatchObject({
      latestRun: { runId: "run:u1", status: "running" },
      runtime: { activeRunId: "run:u1", status: "running" },
    });
    // Without it there is only the thread to name the run after; with facts, the facts say.
    expect(threadShellOf(summary).latestRun?.runId).toBe("run:thr_1");
    expect(
      threadShellOf(
        { ...summary, facts: facts({ latestRun: { ...running, id: "u9" } }) },
        "u1",
      ).latestRun?.runId,
    ).toBe("run:u9");
  });

  it("says a new title is on its way while a model writes one, and not otherwise", () => {
    expect(rowOf().titleRegeneration).toBeNull();
    expect(rowOf({ retitling: { startedAt: s(7) } }).titleRegeneration).toEqual(
      {
        requestId: `retitle:${s(7)}`,
        startedAt: new Date(s(7)).toISOString(),
      },
    );
  });

  it("shows a pull request's badge as draft, open, merged and closed", () => {
    const pr = (patch: Partial<PullRequestFact> = {}): PullRequestFact => ({
      url: "https://github.com/acme/widgets/pull/12",
      host: "github.com",
      owner: "acme",
      repo: "widgets",
      number: 12,
      title: "Add b",
      state: "open",
      draft: false,
      checks: "passing",
      review: "changes_requested",
      updatedAt: s(4),
      mergedAt: null,
      closedAt: null,
      head: "feature",
      base: "main",
      trackedAt: s(2),
      ...patch,
    });
    const shellOf = (...pullRequests: PullRequestFact[]) =>
      rowOf({ pullRequests });
    const badge = (...pullRequests: PullRequestFact[]) =>
      resolveThreadPullRequestBadge(shellOf(...pullRequests).pullRequests);
    expect(badge()).toBeNull();
    // The same thread as its pull request goes from draft to open to merged.
    expect(badge(pr({ draft: true }))).toEqual({
      kind: "pull-request",
      others: 0,
      state: "draft",
    });
    expect(badge(pr())).toEqual({
      kind: "pull-request",
      others: 0,
      state: "open",
    });
    expect(
      badge(pr({ state: "merged", mergedAt: s(9), closedAt: s(9) })),
    ).toEqual({
      kind: "pull-request",
      others: 0,
      state: "merged",
    });
    expect(badge(pr({ state: "closed", closedAt: s(9) }))).toEqual({
      kind: "pull-request",
      others: 0,
      state: "closed",
    });
    // One that has not been read yet reads as open.
    const { head: _head, base: _base, ...unread } = pr();
    expect(badge(unread)).toMatchObject({ state: "open" });
    // The row carries the facts as they are.
    expect(shellOf(pr()).pullRequests).toEqual([pr()]);
    // The one shown where a list is not: the last that is still open, else the last.
    const pr13 = { number: 13, url: "https://github.com/acme/widgets/pull/13" };
    const two = shellOf(
      pr({ state: "merged", mergedAt: s(9) }),
      pr(pr13),
      pr({
        number: 14,
        url: "https://github.com/acme/widgets/pull/14",
        state: "closed",
      }),
    );
    expect(shownPullRequest(two.pullRequests)?.number).toBe(13);
    expect(shownPullRequest(rowOf().pullRequests)).toBeNull();
  });

  it("carries the fields the pills and timers are read from", () => {
    const idle = rowOf({
      latestRun: null,
      latestMessage: null,
      lastUserMessageAt: null,
    });
    expect(idle).toMatchObject({
      latestRun: null,
      runtime: null,
      hasPendingApprovals: false,
    });
    const working = rowOf({ latestRun: running });
    expect(working.runtime).toMatchObject({
      status: "running",
      activeRunId: "run:u1",
    });
    expect(working.runtime?.activityStartedAt).toBe(
      new Date(s(1)).toISOString(),
    );
    const done = rowOf(
      {},
      { viewer: viewer({ visitedAt: s(2), pinnedAt: s(1), pinOrderKey: "m" }) },
    );
    expect(done).toMatchObject({ pinOrderKey: "m", settledOverride: null });
    expect(done.runtime).toMatchObject({
      status: "completed",
      activeRunId: null,
    });
    expect(done.latestRun?.completedAt).toBe(new Date(s(3)).toISOString());
    // Finished after the last visit: the pill's "Completed".
    expect(resolveThreadStatusPill({ thread: done })?.label).toBe("Completed");
    expect(
      resolveThreadStatusPill({
        thread: rowOf({}, { viewer: viewer({ visitedAt: s(9) }) }),
      }),
    ).toBeNull();
    expect(resolveThreadStatusPill({ thread: working })?.label).toBe("Working");
    expect(
      rowOf(
        {},
        {
          viewer: viewer({
            settledAt: s(5),
            snoozedUntil: s(99),
            snoozedAt: s(4),
          }),
        },
      ),
    ).toMatchObject({ settledOverride: "settled" });
  });
});

describe("a thread saved in plan mode", () => {
  it("reads as any other thread: plan mode is gone, and the row has no mode", () => {
    // What a server from before plan mode was cut said of such a thread.
    const old = { interactionMode: "plan" } as Partial<ThreadSummary>;
    const pill = (status?: "running") => {
      const shell = rowOf(
        {
          latestRun:
            status === "running"
              ? running
              : { ...running, status: "completed", endedAt: s(3) },
          ...({ hasPlan: true } as Partial<ThreadFacts>),
        },
        { ...old, viewer: viewer({ visitedAt: s(9) }) },
      );
      expect(shell).not.toHaveProperty("interactionMode");
      expect(shell).not.toHaveProperty("hasActionableProposedPlan");
      return resolveThreadStatusPill({ thread: shell })?.label ?? null;
    };
    expect(pill()).toBeNull();
    expect(pill("running")).toBe("Working");
  });
});
