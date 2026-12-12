import type { PullRequest, PullRequestState } from "../contract";
import type { IconName } from "@bb/shared-ui/icon";

interface PullRequestDisplay {
  label: string;
  icon: IconName;
  className: string;
}

export type GithubCheckStatus = "success" | "failure" | "pending";

interface PullRequestStateDisplay extends PullRequestDisplay {
  dotClass: string;
}

export const PULL_REQUEST_STATE_DISPLAY: Record<
  PullRequestState,
  PullRequestStateDisplay
> = {
  open: {
    label: "Open",
    icon: "GitPullRequestArrow",
    className: "text-success-foreground",
    dotClass: "bg-success",
  },
  draft: {
    label: "Draft",
    icon: "GitPullRequestDraft",
    className: "text-muted-foreground",
    dotClass: "bg-muted-foreground",
  },
  merged: {
    label: "Merged",
    icon: "GitMerge",
    className: "text-pr-merged",
    dotClass: "bg-pr-merged",
  },
  closed: {
    label: "Closed",
    icon: "GitPullRequestClosed",
    className: "text-destructive-text",
    dotClass: "bg-destructive",
  },
};

export type PullRequestNextStepTone = "action" | "ready" | "waiting";

export interface PullRequestNextStep {
  label: string;
  tone: PullRequestNextStepTone;
  icon: IconName | null;
  running: boolean;
}

export const PULL_REQUEST_NEXT_STEP_TONE_CLASS: Record<
  PullRequestNextStepTone,
  string
> = {
  action: "text-destructive-text",
  ready: "text-success-foreground",
  waiting: "text-muted-foreground",
};

function action(label: string): PullRequestNextStep {
  return { label, tone: "action", icon: null, running: false };
}

function waiting(label: string): PullRequestNextStep {
  return { label, tone: "waiting", icon: null, running: false };
}

const CHECKS_FAILING_STEP: PullRequestNextStep = {
  label: "Checks failing",
  tone: "action",
  icon: "CircleX",
  running: false,
};

const CHECKS_RUNNING_STEP: PullRequestNextStep = {
  label: "Checks running",
  tone: "waiting",
  icon: "Clock",
  running: true,
};

function checksResult(label: string, icon: IconName): PullRequestNextStep {
  return { label, tone: "waiting", icon, running: false };
}

function blockedStep(pullRequest: PullRequest): PullRequestNextStep {
  switch (pullRequest.mergeability.mergeStateStatus) {
    case "BEHIND":
      return action(`Behind ${pullRequest.baseRefName}`);
    default:
      return action("Blocked by rules");
  }
}

function checksStep(pullRequest: PullRequest): PullRequestNextStep {
  switch (pullRequest.checks.state) {
    case "passing":
      return checksResult("Checks passing", "CircleCheck");
    case "failing":
      return CHECKS_FAILING_STEP;
    case "pending":
      return CHECKS_RUNNING_STEP;
    case "no_checks":
      return checksResult("No checks", "Circle");
    case "unknown":
      return checksResult("Checks unknown", "CircleQuestion");
  }
}

export function getPullRequestNextStep(
  pullRequest: PullRequest,
): PullRequestNextStep | null {
  switch (pullRequest.attention) {
    case "merged":
    case "closed":
      return null;
    case "checks_failed":
      return CHECKS_FAILING_STEP;
    case "changes_requested":
      return action("Changes requested");
    case "conflicts":
      return action(`Conflicts with ${pullRequest.baseRefName}`);
    case "blocked":
      return blockedStep(pullRequest);
    case "checks_pending":
      return CHECKS_RUNNING_STEP;
    case "review_requested":
      return waiting(
        pullRequest.review.state === "review_required"
          ? "Review required"
          : "Review requested",
      );
    case "queued":
      return waiting("Queued to merge");
    case "ready_to_merge":
      return {
        label: "Ready to merge",
        tone: "ready",
        icon: null,
        running: false,
      };
    case "draft":
    case "none":
      return checksStep(pullRequest);
  }
}

export function describePullRequestStatus(pullRequest: PullRequest): string {
  const nextStep = getPullRequestNextStep(pullRequest);
  return [
    PULL_REQUEST_STATE_DISPLAY[pullRequest.state].label,
    nextStep?.label,
    isPullRequestAutoMergeOn(pullRequest) ? "auto-merge on" : null,
  ]
    .filter((part) => part)
    .join(", ");
}

export function isPullRequestAutoMergeOn(pullRequest: PullRequest): boolean {
  return pullRequest.state === "open" && pullRequest.autoMerge;
}

export function getPullRequestGithubCheckStatus(
  pullRequest: PullRequest,
): GithubCheckStatus | null {
  if (pullRequest.state !== "open" && pullRequest.state !== "draft") {
    return null;
  }
  switch (pullRequest.checks.state) {
    case "passing":
      return "success";
    case "failing":
      return "failure";
    case "pending":
      return "pending";
    case "no_checks":
    case "unknown":
      return null;
  }
}

export type PullRequestMark = "blocked" | "running";

export function getPullRequestMark(
  pullRequest: PullRequest,
): PullRequestMark | null {
  if (getPullRequestNextStep(pullRequest)?.tone === "action") return "blocked";
  return getPullRequestGithubCheckStatus(pullRequest) === "pending"
    ? "running"
    : null;
}

export interface PullRequestShortStatus {
  label: string;
  tone: PullRequestNextStepTone;
}

function shortStatus(
  label: string,
  tone: PullRequestNextStepTone,
): PullRequestShortStatus {
  return { label, tone };
}

function counted(count: number, word: string): string {
  return count > 0 ? `${count} ${word}` : `Checks ${word}`;
}

function shortChecksStatus(
  pullRequest: PullRequest,
): PullRequestShortStatus | null {
  const { checks } = pullRequest;
  switch (checks.state) {
    case "failing":
      return shortStatus(counted(checks.failedCount, "failing"), "action");
    case "pending":
      return shortStatus(counted(checks.pendingCount, "running"), "waiting");
    case "passing":
      return shortStatus("Passing", "waiting");
    case "no_checks":
    case "unknown":
      return null;
  }
}

export function getPullRequestShortStatus(
  pullRequest: PullRequest,
): PullRequestShortStatus | null {
  if (pullRequest.state === "merged" || pullRequest.state === "closed") {
    return shortStatus(
      PULL_REQUEST_STATE_DISPLAY[pullRequest.state].label,
      "waiting",
    );
  }
  switch (pullRequest.attention) {
    case "merged":
    case "closed":
      return null;
    case "checks_failed":
      return shortStatus(
        counted(pullRequest.checks.failedCount, "failing"),
        "action",
      );
    case "checks_pending":
      return shortStatus(
        counted(pullRequest.checks.pendingCount, "running"),
        "waiting",
      );
    case "changes_requested":
      return shortStatus("Changes requested", "action");
    case "conflicts":
      return shortStatus("Conflicts", "action");
    case "blocked":
      return shortStatus(
        pullRequest.mergeability.mergeStateStatus === "BEHIND"
          ? `Behind ${pullRequest.baseRefName}`
          : "Blocked",
        "action",
      );
    case "review_requested":
      return shortStatus(
        pullRequest.review.state === "review_required"
          ? "Review required"
          : "Review requested",
        "waiting",
      );
    case "queued":
      return shortStatus("Queued", "waiting");
    case "ready_to_merge":
      return shortStatus("Ready", "ready");
    case "draft":
    case "none": {
      const checks = shortChecksStatus(pullRequest);
      return pullRequest.state === "draft" && checks?.tone !== "action"
        ? shortStatus("Draft", "waiting")
        : checks;
    }
  }
}

export interface PullRequestsSummary {
  count: number;
  failingCount: number;
  checkStatus: GithubCheckStatus | null;
  label: string;
}

export function summarizePullRequests(
  pullRequests: readonly PullRequest[],
): PullRequestsSummary {
  const statuses = pullRequests.map(getPullRequestGithubCheckStatus);
  const failingCount = statuses.filter((status) => status === "failure").length;
  const count = pullRequests.length;
  return {
    count,
    failingCount,
    checkStatus:
      failingCount > 0
        ? "failure"
        : statuses.includes("pending")
          ? "pending"
          : statuses.includes("success")
            ? "success"
            : null,
    label:
      failingCount > 0
        ? `${count} PRs · ${failingCount} failing`
        : `${count} PRs`,
  };
}

export function getPullRequestStateDisplay(
  pullRequest: PullRequest,
): PullRequestStateDisplay {
  return PULL_REQUEST_STATE_DISPLAY[pullRequest.state];
}
