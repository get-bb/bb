import { useState } from "react";
import { useMemo } from "react";
import {
  experimental_useRpcKeyedQuery,
  type ExperimentalThreadRowMetadataDataInput,
  type ExperimentalThreadRowMetadataProps,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { EnvironmentPullRequest, PullRequest } from "../contract";
import { pullRequestsReadContract } from "../read-contract";
import {
  PULL_REQUEST_STATE_DISPLAY,
  describePullRequestStatus,
  getPullRequestGithubCheckStatus,
  getPullRequestMark,
  getPullRequestNextStep,
  type GithubCheckStatus,
  type PullRequestMark,
} from "./display";
import { listPullRequestLines } from "./pull-request-list";
import { useRefetchOnShowAndFocus } from "./refetch-on-show";

function checkCounts(pullRequest: PullRequest): string | null {
  const { totalCount, passedCount, failedCount, pendingCount } =
    pullRequest.checks;
  if (totalCount === 0) return null;
  return [
    `${passedCount} passed`,
    failedCount > 0 ? `${failedCount} failed` : null,
    pendingCount > 0 ? `${pendingCount} pending` : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
}

const CHECKS_LABEL: Record<GithubCheckStatus, string> = {
  success: "checks passing",
  failure: "checks failing",
  pending: "checks running",
};

function AttentionGlyph({ kind }: { kind: "blocked" | "running" }) {
  return kind === "running" ? (
    <span className="flex size-3 shrink-0 items-center justify-center">
      <span className="size-1.5 rounded-full bg-attention" />
    </span>
  ) : (
    <Icon
      name="X"
      className="size-3 shrink-0 text-destructive-text [&_path]:stroke-[2.75]"
    />
  );
}

export function PullRequestBadge({
  pullRequest,
}: {
  pullRequest: PullRequest;
}) {
  const [hovered, setHovered] = useState(false);
  const state = PULL_REQUEST_STATE_DISPLAY[pullRequest.state];
  const checks = getPullRequestGithubCheckStatus(pullRequest);
  const counts = checks === null ? null : checkCounts(pullRequest);
  const nextStep = getPullRequestNextStep(pullRequest);
  const action =
    nextStep?.tone === "action" ? nextStep.label.toLowerCase() : null;
  const glyph = getPullRequestMark(pullRequest);
  const label = [
    ...new Set([
      `Pull request #${pullRequest.number}`,
      state.label.toLowerCase(),
      action,
      checks === null ? null : CHECKS_LABEL[checks],
    ]),
  ]
    .filter((part) => part !== null)
    .join(", ");
  const badge = (
    <span
      role="img"
      aria-label={label}
      data-pull-request-badge={pullRequest.state}
      className="flex shrink-0 items-center gap-1 text-xs leading-3.5 tabular-nums"
      onPointerEnter={hovered ? undefined : () => setHovered(true)}
    >
      <span
        className={
          pullRequest.state === "draft"
            ? "text-subtle-foreground"
            : state.className
        }
      >
        #{pullRequest.number}
      </span>
      {glyph === null ? null : <AttentionGlyph kind={glyph} />}
    </span>
  );
  if (!hovered) return badge;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent side="top" className="max-w-72">
        <div className="truncate">
          #{pullRequest.number} {pullRequest.title}
        </div>
        <div className="text-primary-foreground/75">
          {describePullRequestStatus(pullRequest)}
          {counts === null ? null : ` · ${counts}`}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

type PullRequestRows = Record<string, EnvironmentPullRequest> | undefined;

function rowEnvironmentIds(thread: PluginSidebarThread): readonly string[] {
  if (thread.environment === null) {
    return thread.experimental_workEnvironmentIds;
  }
  const environmentId = thread.environment.id;
  return environmentId === null ? [] : [environmentId];
}

export function usePullRequestRows({
  threads,
}: ExperimentalThreadRowMetadataDataInput): PullRequestRows {
  const keys = useMemo(
    () => [...new Set(threads.flatMap(rowEnvironmentIds))],
    [threads],
  );
  const query = experimental_useRpcKeyedQuery({
    contract: pullRequestsReadContract,
    method: "pullRequests",
    keys,
    enabled: keys.length > 0,
  });
  useRefetchOnShowAndFocus({
    shown: keys.length > 0 ? "thread-row-metadata" : null,
    loaded: query.data !== undefined && Object.keys(query.data).length > 0,
    refetch: query.refetch,
  });
  return query.data;
}

export function PullRequestRowMetadata({
  thread,
  data,
}: ExperimentalThreadRowMetadataProps<PullRequestRows>) {
  const seen = new Set<string>();
  const pullRequests = rowEnvironmentIds(thread).flatMap((environmentId) => {
    const row = data?.[environmentId];
    if (row?.outcome !== "available" || seen.has(row.pullRequest.url)) {
      return [];
    }
    seen.add(row.pullRequest.url);
    return [row.pullRequest];
  });
  if (pullRequests.length === 0) return null;
  const ordered = listPullRequestLines(
    pullRequests.map((pullRequest) => ({ pullRequest })),
  ).map((line) => line.entry.pullRequest);
  const shown = ordered.slice(0, SHOWN_BADGES);
  const more = ordered.slice(SHOWN_BADGES);
  return (
    <>
      {shown.map((pullRequest) => (
        <PullRequestBadge key={pullRequest.url} pullRequest={pullRequest} />
      ))}
      {more.length === 0 ? null : <MorePullRequestsBadge pullRequests={more} />}
    </>
  );
}

const SHOWN_BADGES = 2;

function worstMark(
  pullRequests: readonly PullRequest[],
): PullRequestMark | null {
  const marks = pullRequests.map(getPullRequestMark);
  if (marks.includes("blocked")) return "blocked";
  return marks.includes("running") ? "running" : null;
}

function MorePullRequestsBadge({
  pullRequests,
}: {
  pullRequests: readonly PullRequest[];
}) {
  const [hovered, setHovered] = useState(false);
  const glyph = worstMark(pullRequests);
  const label = [
    `${pullRequests.length} more pull ${pullRequests.length === 1 ? "request" : "requests"}`,
    glyph === "blocked" ? "one needs action" : null,
    glyph === "running" ? "checks running" : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
  const badge = (
    <span
      role="img"
      aria-label={label}
      data-more-pull-requests={pullRequests.length}
      className="flex shrink-0 items-center gap-1 text-xs leading-3.5 tabular-nums"
      onPointerEnter={hovered ? undefined : () => setHovered(true)}
    >
      <span className="text-subtle-foreground">+{pullRequests.length}</span>
      {glyph === null ? null : <AttentionGlyph kind={glyph} />}
    </span>
  );
  if (!hovered) return badge;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent side="top" className="flex max-w-72 flex-col gap-1">
        {pullRequests.map((pullRequest) => (
          <div key={pullRequest.url} className="min-w-0">
            <div className="truncate">
              #{pullRequest.number} {pullRequest.title}
            </div>
            <div className="text-primary-foreground/75">
              {describePullRequestStatus(pullRequest)}
            </div>
          </div>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}
