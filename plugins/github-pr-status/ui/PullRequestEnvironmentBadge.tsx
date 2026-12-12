import {
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { SHOW_PULL_REQUEST_SETTING } from "../contract";
import { pullRequestsReadContract } from "../read-contract";
import { PullRequestBadge } from "./PullRequestRowMetadata";

export function PullRequestEnvironmentBadge({
  environmentId,
}: {
  environmentId: string;
}) {
  const enabled = useSettings().values?.[SHOW_PULL_REQUEST_SETTING] === true;
  const query = useRpcKeyedQuery({
    contract: pullRequestsReadContract,
    method: "pullRequests",
    keys: [environmentId],
    enabled,
  });
  const row = query.data?.[environmentId];
  if (!enabled || row?.outcome !== "available") return null;
  return <PullRequestBadge pullRequest={row.pullRequest} />;
}
