import { useEnvironment } from "@get-bb/plugin/experimental-ui";
import { Navigate } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { cn } from "@bb/shared-ui/lib/utils";
import type { PullRequest } from "../contract";
import {
  describePullRequestStatus,
  getPullRequestMark,
  getPullRequestShortStatus,
  PULL_REQUEST_NEXT_STEP_TONE_CLASS,
} from "./display";
import type { PullRequestListLine } from "./pull-request-list";
import { PullRequestStateIcon } from "./PullRequestStatusPill";
import type { EnvironmentPullRequestEntry } from "./queries";

export type PullRequestLine = PullRequestListLine<EnvironmentPullRequestEntry>;

const DEPTH_CLASS = ["", "pl-3", "pl-6", "pl-9"] as const;
const MARK_CLASS = { blocked: "bg-destructive", running: "bg-attention" };

export function pullRequestLineKey(line: PullRequestLine): string {
  return line.entry.pullRequest.url;
}

export function useOpenPullRequest(url: string): () => void {
  const navigate = useService(Navigate);
  return () => {
    if (!navigate.openUrl(url)) {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };
}

export function usePullRequestLineTitle(line: PullRequestLine): string {
  const { environmentId, pullRequest } = line.entry;
  const worktree = useEnvironment(environmentId).environment?.workspaceTag;
  return [
    `#${pullRequest.number} ${pullRequest.title}`,
    `${pullRequest.headRefName} → ${pullRequest.baseRefName}`,
    worktree === undefined ? null : `Worktree ${worktree}`,
    describePullRequestStatus(pullRequest),
  ]
    .filter((part) => part !== null)
    .join("\n");
}

function PullRequestMarkedIcon({ pullRequest }: { pullRequest: PullRequest }) {
  const mark = getPullRequestMark(pullRequest);
  return (
    <span className="relative flex size-3.5 shrink-0 items-center justify-center">
      <PullRequestStateIcon pullRequest={pullRequest} className="size-3.5" />
      {mark === null ? null : (
        <span
          data-pull-request-mark={mark}
          className={cn(
            "absolute -right-0.5 bottom-0 size-1.5 rounded-full ring-1 ring-background",
            MARK_CLASS[mark],
          )}
        />
      )}
    </span>
  );
}

export function PullRequestLineLabel({ line }: { line: PullRequestLine }) {
  const { pullRequest } = line.entry;
  return (
    <span
      data-pull-request-line={pullRequest.number}
      data-depth={line.depth}
      className={cn(
        "flex min-w-0 flex-1 items-center gap-2",
        DEPTH_CLASS[Math.min(line.depth, DEPTH_CLASS.length - 1)],
      )}
    >
      <PullRequestMarkedIcon pullRequest={pullRequest} />
      <span className="shrink-0 font-mono tabular-nums">
        #{pullRequest.number}
      </span>
      <span className="min-w-0 truncate text-muted-foreground">
        {pullRequest.title}
      </span>
      {line.startsChain ? (
        <span className="shrink-0 text-2xs text-muted-foreground">
          chain · {line.chainSize}
        </span>
      ) : null}
    </span>
  );
}

export function PullRequestLineStatus({
  pullRequest,
}: {
  pullRequest: PullRequest;
}) {
  const status = getPullRequestShortStatus(pullRequest);
  return status === null ? null : (
    <span
      data-pull-request-status=""
      className={cn(
        "shrink-0 whitespace-nowrap",
        PULL_REQUEST_NEXT_STEP_TONE_CLASS[status.tone],
      )}
    >
      {status.label}
    </span>
  );
}
