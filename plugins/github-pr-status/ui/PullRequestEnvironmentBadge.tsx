import { experimental_useRpcKeyedQuery as useRpcKeyedQuery } from "@get-bb/plugin-sdk/app";
import { pullRequestsReadContract } from "../read-contract";
import { PullRequestBadge } from "./PullRequestRowMetadata";

export function PullRequestEnvironmentBadge({
  environmentId,
}: {
  environmentId: string;
}) {
  const query = useRpcKeyedQuery({
    contract: pullRequestsReadContract,
    method: "pullRequests",
    keys: [environmentId],
  });
  const row = query.data?.[environmentId];
  if (row?.outcome !== "available") return null;
  return <PullRequestBadge pullRequest={row.pullRequest} />;
}
