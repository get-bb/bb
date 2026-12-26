import { useState } from "react";
import { useMemo } from "react";
import type {
  ThreadRowMetadataDataInput,
  ThreadRowMetadataProps,
} from "@get-bb/plugin/experimental-ui";
import type { SidebarThread } from "@get-bb/plugin/ui";
import { useObserveKeys, useRefresh, useService } from "@get-bb/plugin/app";
import { Icon } from "@/components/ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  PullRequestStatus,
  type EnvironmentPullRequest,
  type PullRequest,
} from "../contract";
import {
  PULL_REQUEST_STATE_DISPLAY,
  describePullRequestStatus,
  getPullRequestGithubCheckStatus,
  getPullRequestMark,
  getPullRequestNextStep,
  type GithubCheckStatus,
} from "./display";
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

type PullRequestRows =
  | Readonly<Record<string, EnvironmentPullRequest>>
  | undefined;

function rowEnvironmentIds(thread: SidebarThread): readonly string[] {
  if (thread.environment === null) {
    return thread.experimental_workEnvironmentIds;
  }
  const environmentId = thread.environment.id;
  return environmentId === null ? [] : [environmentId];
}

export function usePullRequestRows({
  threads,
}: ThreadRowMetadataDataInput): PullRequestRows {
  const keys = useMemo(
    () => [...new Set(threads.flatMap(rowEnvironmentIds))],
    [threads],
  );
  const { data } = useObserveKeys(
    useService(PullRequestStatus).pullRequests,
    keys,
  );
  const { refresh } = useRefresh();
  useRefetchOnShowAndFocus({
    shown: keys.length > 0 ? "thread-row-metadata" : null,
    loaded: Object.keys(data).length > 0,
    refetch: async () => refresh(),
  });
  return data;
}

export function PullRequestRowMetadata({
  thread,
  data,
}: ThreadRowMetadataProps<PullRequestRows>) {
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
  return (
    <>
      {pullRequests.map((pullRequest) => (
        <PullRequestBadge key={pullRequest.url} pullRequest={pullRequest} />
      ))}
    </>
  );
}
