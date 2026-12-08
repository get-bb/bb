import {
  experimental_InfoList as InfoList,
  experimental_InfoSection as InfoSection,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  useSettings,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";
import { SHOW_PULL_REQUEST_SETTING } from "../contract";
import { listPullRequestLines } from "./pull-request-list";
import {
  PullRequestRowMenu,
  usePullRequestRowHandlers,
} from "./PullRequestContextCardRow";
import { useOpenUrlClick } from "./PullRequestContextSegment";
import {
  PullRequestLineLabel,
  PullRequestLineStatus,
  pullRequestLineKey,
  usePullRequestLineTitle,
  type PullRequestLine,
} from "./PullRequestListParts";
import {
  useThreadPullRequests,
  type EnvironmentPullRequestEntry,
} from "./queries";

const LIST_LIMIT = 6;

function usePullRequestLines(
  entries: readonly EnvironmentPullRequestEntry[],
): readonly PullRequestLine[] {
  return useMemo(() => listPullRequestLines(entries), [entries]);
}

function CardLine({ line }: { line: PullRequestLine }) {
  const { environmentId, pullRequest } = line.entry;
  const handlers = usePullRequestRowHandlers(environmentId, pullRequest);
  return (
    <li className="list-none">
      <ThreadContextCardRow
        label={<PullRequestLineLabel line={line} />}
        title={usePullRequestLineTitle(line)}
        trailing={<PullRequestLineStatus pullRequest={pullRequest} />}
        onClick={handlers.onOpen}
        action={
          <PullRequestRowMenu
            pullRequest={pullRequest}
            handlers={handlers}
            offersMerge={line.chainSize === 1}
          />
        }
      />
    </li>
  );
}

export function PullRequestsContextCardSection({
  threadId,
  environment,
}: ExperimentalThreadContextCardProps) {
  const enabled = useSettings().values?.[SHOW_PULL_REQUEST_SETTING] === true;
  const lines = usePullRequestLines(
    useThreadPullRequests({ threadId, environment }, { enabled }),
  );
  if (lines.length < 2) return null;
  return (
    <InfoSection label="Pull requests" count={lines.length}>
      <InfoList
        items={lines}
        getKey={pullRequestLineKey}
        limit={LIST_LIMIT}
        renderItem={(line) => <CardLine line={line} />}
      />
    </InfoSection>
  );
}

function InfoLine({ line }: { line: PullRequestLine }) {
  const { pullRequest } = line.entry;
  return (
    <li className="list-none">
      <a
        href={pullRequest.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={useOpenUrlClick(pullRequest.url)}
        title={usePullRequestLineTitle(line)}
        className="flex min-w-0 items-center gap-2 rounded py-1 text-xs text-foreground no-underline transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <PullRequestLineLabel line={line} />
        <PullRequestLineStatus pullRequest={pullRequest} />
      </a>
    </li>
  );
}

export function PullRequestsInfoSection({
  threadId,
  environment,
}: ExperimentalThreadInfoProps) {
  const lines = usePullRequestLines(
    useThreadPullRequests({ threadId, environment }),
  );
  if (lines.length < 2) return null;
  return (
    <InfoSection label="Pull requests" count={lines.length}>
      <InfoList
        items={lines}
        getKey={pullRequestLineKey}
        limit={LIST_LIMIT}
        renderItem={(line) => <InfoLine line={line} />}
      />
    </InfoSection>
  );
}
