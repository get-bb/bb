import { experimental_useRpcKeyedQuery } from "@get-bb/plugin-sdk/app";
import { pullRequestsReadContract } from "../read-contract";
import { PullRequestBadge } from "./PullRequestRowMetadata";
import { useOpenUrlClick } from "./PullRequestContextSegment";
import type { PullRequest } from "../contract";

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
  const query = experimental_useRpcKeyedQuery({
    contract: pullRequestsReadContract,
    method: "pullRequests",
    keys: [environmentId],
  });
  const row = query.data?.[environmentId];
  return row?.outcome === "available" ? (
    <DiffPullRequestLink pullRequest={row.pullRequest} />
  ) : null;
}
