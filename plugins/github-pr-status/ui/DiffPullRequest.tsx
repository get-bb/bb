import { useObserveKeys, useService } from "@get-bb/plugin/app";
import { PullRequestBadge } from "./PullRequestRowMetadata";
import { useOpenUrlClick } from "./PullRequestContextSegment";
import { PullRequestStatus, type PullRequest } from "../contract";

function DiffPullRequestLink({ pullRequest }: { pullRequest: PullRequest }) {
  const onClick = useOpenUrlClick(pullRequest.url);
  return (
    <a
      href={pullRequest.url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={onClick}
      title={pullRequest.title}
      className="inline-flex shrink-0 items-center rounded-md px-1.5 py-1 no-underline hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <PullRequestBadge pullRequest={pullRequest} />
    </a>
  );
}

export function DiffPullRequest({ environmentId }: { environmentId: string }) {
  const { pullRequests } = useService(PullRequestStatus);
  const row = useObserveKeys(pullRequests, [environmentId]).data[environmentId];
  return row?.outcome === "available" ? (
    <DiffPullRequestLink pullRequest={row.pullRequest} />
  ) : null;
}
