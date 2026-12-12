import {
  experimental_useEnvironment as useEnvironment,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import type { PullRequest } from "../contract";
import {
  describePullRequestStatus,
  getPullRequestGithubCheckStatus,
  getPullRequestShortStatus,
  PULL_REQUEST_NEXT_STEP_TONE_CLASS,
  PULL_REQUEST_STATE_DISPLAY,
} from "./display";
import { GithubFaviconIcon } from "./GithubFaviconIcon";
import type { PullRequestListLine } from "./pull-request-list";
import type { EnvironmentPullRequestEntry } from "./queries";

export type PullRequestLine = PullRequestListLine<EnvironmentPullRequestEntry>;

const DEPTH_CLASS = ["", "pl-1.25", "pl-6.5", "pl-11.75"] as const;

export function pullRequestLineKey(line: PullRequestLine): string {
  return line.entry.pullRequest.url;
}

export function useOpenPullRequest(url: string): () => void {
  const navigate = useBbNavigate();
  return () => {
    if (!navigate.openUrl(url)) {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };
}

export function usePullRequestLineTitle(
  line: PullRequestLine,
  showWorktree = true,
): string {
  const { environmentId, pullRequest } = line.entry;
  const worktree = useEnvironment(showWorktree ? environmentId : "").environment
    ?.workspaceTag;
  return [
    `#${pullRequest.number} ${pullRequest.title}`,
    `${pullRequest.headRefName} → ${pullRequest.baseRefName}`,
    worktree === undefined ? null : `Worktree ${worktree}`,
    describePullRequestStatus(pullRequest),
  ]
    .filter((part) => part !== null)
    .join("\n");
}

export function PullRequestLineLabel({ line }: { line: PullRequestLine }) {
  const { pullRequest } = line.entry;
  const state = PULL_REQUEST_STATE_DISPLAY[pullRequest.state];
  return (
    <span
      data-pull-request-line={pullRequest.number}
      data-depth={line.depth}
      className={cn(
        "flex min-w-0 flex-1 items-center gap-2",
        DEPTH_CLASS[Math.min(line.depth, DEPTH_CLASS.length - 1)],
      )}
    >
      {line.depth > 0 ? (
        <Icon
          name="CornerDownRight"
          className="-mr-1 size-3 shrink-0 text-subtle-foreground"
        />
      ) : null}
      <GithubFaviconIcon
        status={getPullRequestGithubCheckStatus(pullRequest)}
        className="size-3.5"
      />
      <span
        className={cn(
          "shrink-0 font-mono tabular-nums",
          pullRequest.state === "draft"
            ? "text-subtle-foreground"
            : state.className,
        )}
      >
        #{pullRequest.number}
      </span>
      <span className="min-w-0 truncate text-muted-foreground">
        {pullRequest.title}
      </span>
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
