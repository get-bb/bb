import type { PullRequest } from "../contract";
import { describe, expect, it } from "vitest";
import {
  getPullRequestGithubCheckStatus,
  describePullRequestStatus,
  getPullRequestMark,
  getPullRequestNextStep,
  getPullRequestShortStatus,
  getPullRequestStateDisplay,
  isPullRequestAutoMergeOn,
} from "./display";

function pullRequest(overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    number: 42,
    title: "Change",
    url: "https://github.com/acme/bb/pull/42",
    state: "open",
    baseRefName: "main",
    headRefName: "change",
    updatedAt: "2026-09-25T12:00:00Z",
    autoMerge: false,
    inMergeQueue: false,
    checks: {
      state: "passing",
      totalCount: 1,
      passedCount: 1,
      failedCount: 0,
      pendingCount: 0,
    },
    review: { state: "approved", reviewRequestCount: 0 },
    mergeability: {
      state: "blocked",
      mergeStateStatus: "BLOCKED",
      mergeable: "MERGEABLE",
    },
    attention: "blocked",
    ...overrides,
  };
}

describe("pull request list line", () => {
  it.each([
    ["checks_failed", "failing", "open", "2 failing", "action", "blocked"],
    [
      "changes_requested",
      "passing",
      "open",
      "Changes requested",
      "action",
      "blocked",
    ],
    ["conflicts", "passing", "open", "Conflicts", "action", "blocked"],
    ["blocked", "passing", "open", "Blocked", "action", "blocked"],
    ["checks_pending", "pending", "open", "3 running", "waiting", "running"],
    [
      "review_requested",
      "passing",
      "open",
      "Review requested",
      "waiting",
      null,
    ],
    ["queued", "passing", "open", "Queued", "waiting", null],
    ["ready_to_merge", "passing", "open", "Ready", "ready", null],
    ["draft", "failing", "draft", "2 failing", "action", "blocked"],
    ["draft", "pending", "draft", "3 running", "waiting", "running"],
    ["draft", "passing", "draft", "Passing", "waiting", null],
    ["merged", "failing", "merged", "Merged", "waiting", null],
    ["closed", "pending", "closed", "Closed", "waiting", null],
  ] as const)(
    "says %s with %s checks on a %s pull request in a few words, and marks it",
    (attention, checksState, state, label, tone, mark) => {
      const pr = pullRequest({ attention, state });
      pr.checks = {
        state: checksState,
        totalCount: 6,
        passedCount: 1,
        failedCount: 2,
        pendingCount: 3,
      };
      expect(getPullRequestShortStatus(pr)).toEqual({ label, tone });
      expect(getPullRequestMark(pr)).toBe(mark);
    },
  );

  it("says nothing when there are no checks to speak of, and keeps the words when a count is missing", () => {
    const quiet = pullRequest({ attention: "none" });
    quiet.checks.state = "no_checks";
    expect(getPullRequestShortStatus(quiet)).toBeNull();
    expect(getPullRequestMark(quiet)).toBeNull();

    const failing = pullRequest({ attention: "checks_failed" });
    failing.checks = { ...failing.checks, state: "failing", failedCount: 0 };
    expect(getPullRequestShortStatus(failing)?.label).toBe("Checks failing");

    const behind = pullRequest({ attention: "blocked" });
    behind.mergeability.mergeStateStatus = "BEHIND";
    expect(getPullRequestShortStatus(behind)?.label).toBe("Behind main");
  });
});

describe("pull request signals", () => {
  it.each([
    ["checks_failed", "failing", "Checks failing", "action"],
    ["changes_requested", "passing", "Changes requested", "action"],
    ["conflicts", "passing", "Conflicts with main", "action"],
    ["checks_pending", "pending", "Checks running", "waiting"],
    ["review_requested", "passing", "Review requested", "waiting"],
    ["queued", "passing", "Queued to merge", "waiting"],
    ["ready_to_merge", "passing", "Ready to merge", "ready"],
    ["none", "no_checks", "No checks", "waiting"],
    ["draft", "pending", "Checks running", "waiting"],
    ["draft", "unknown", "Checks unknown", "waiting"],
  ] as const)(
    "names one next step for %s with %s checks",
    (attention, checksState, label, tone) => {
      const pr = pullRequest({ attention });
      pr.checks.state = checksState;
      expect(getPullRequestNextStep(pr)).toMatchObject({ label, tone });
    },
  );

  it.each([
    ["BEHIND", "Behind main"],
    ["BLOCKED", "Blocked by rules"],
  ] as const)("explains a %s block", (mergeStateStatus, label) => {
    const pr = pullRequest();
    pr.mergeability.mergeStateStatus = mergeStateStatus;
    expect(getPullRequestNextStep(pr)).toMatchObject({ label, tone: "action" });
  });

  it("marks only running checks as animated", () => {
    const pending = pullRequest({ attention: "checks_pending" });
    expect(getPullRequestNextStep(pending)).toMatchObject({
      icon: "Clock",
      running: true,
    });
    const passing = pullRequest({ attention: "none" });
    expect(getPullRequestNextStep(passing)).toMatchObject({
      icon: "CircleCheck",
      running: false,
    });
    expect(getPullRequestNextStep(pullRequest())?.icon).toBeNull();
  });

  it("separates review required from a requested review", () => {
    const pr = pullRequest({
      attention: "review_requested",
      review: { state: "review_required", reviewRequestCount: 0 },
    });
    expect(getPullRequestNextStep(pr)?.label).toBe("Review required");
  });

  it.each(["merged", "closed"] as const)(
    "has no next step once a pull request is %s",
    (state) => {
      const pr = pullRequest({ state, attention: state, autoMerge: true });
      expect(getPullRequestNextStep(pr)).toBeNull();
      expect(isPullRequestAutoMergeOn(pr)).toBe(false);
      expect(getPullRequestGithubCheckStatus(pr)).toBeNull();
      expect(getPullRequestStateDisplay(pr).label).toBe(
        state[0]!.toUpperCase() + state.slice(1),
      );
    },
  );

  it("describes lifecycle, next step, and auto-merge for assistive text", () => {
    const pr = pullRequest({
      state: "draft",
      attention: "draft",
      autoMerge: true,
    });
    expect(describePullRequestStatus(pr)).toBe("Draft, Checks passing");
    const open = pullRequest({ autoMerge: true, attention: "queued" });
    expect(describePullRequestStatus(open)).toBe(
      "Open, Queued to merge, auto-merge on",
    );
  });

  it("keeps auto-merge out of the next step", () => {
    const pr = pullRequest({ autoMerge: true, attention: "checks_pending" });
    pr.checks.state = "pending";
    expect(getPullRequestNextStep(pr)?.label).toBe("Checks running");
    expect(isPullRequestAutoMergeOn(pr)).toBe(true);
  });

  it.each([
    ["passing", "success"],
    ["failing", "failure"],
    ["pending", "pending"],
    ["no_checks", null],
    ["unknown", null],
  ] as const)("maps checks %s to the favicon badge", (state, status) => {
    const pr = pullRequest();
    pr.checks.state = state;
    expect(getPullRequestGithubCheckStatus(pr)).toBe(status);
  });
});
