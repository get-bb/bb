import { AnimatedDisclosureBody } from "@bb/shared-ui/prompt-stack-disclosure";
import {
  experimental_InfoList as InfoList,
  experimental_InfoSection as InfoSection,
  useSettings,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadContextSegmentProps,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";
import { SHOW_PULL_REQUEST_SETTING } from "../contract";
import { listPullRequestLines } from "./pull-request-list";
import {
  PullRequestContextCardRowView,
  usePullRequestRowHandlers,
} from "./PullRequestContextCardRow";
import {
  PULL_REQUESTS_BODY_ID,
  PULL_REQUESTS_TOGGLE_ID,
} from "./PullRequestContextSegment";
import { PullRequestInfoLine } from "./PullRequestInfoRow";
import {
  pullRequestLineKey,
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
  return (
    <li className="list-none">
      <PullRequestContextCardRowView
        line={line}
        handlers={usePullRequestRowHandlers(environmentId, pullRequest)}
        offersMerge={line.chainSize === 1}
      />
    </li>
  );
}

export function PullRequestSegmentDetails(
  props: ExperimentalThreadContextSegmentProps,
) {
  const lines = usePullRequestLines(useThreadPullRequests(props));
  if (lines.length < 2) return null;
  return (
    <AnimatedDisclosureBody
      collapsedBorder="reserve"
      id={PULL_REQUESTS_BODY_ID}
      labelledBy={PULL_REQUESTS_TOGGLE_ID}
      isExpanded={props.isExpanded}
      collapseLabel="Collapse pull requests"
      collapseRef={props.collapseRef}
      onCollapse={props.onToggle}
    >
      <ul className="max-h-40 overflow-y-auto px-2 py-1.5">
        {lines.map((line) => (
          <CardLine key={pullRequestLineKey(line)} line={line} />
        ))}
      </ul>
    </AnimatedDisclosureBody>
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
  const { environmentId, pullRequest } = line.entry;
  return (
    <li className="list-none">
      <PullRequestInfoLine
        line={line}
        handlers={usePullRequestRowHandlers(environmentId, pullRequest)}
        offersMerge={line.chainSize === 1}
        className="h-6 max-md:pointer-coarse:h-7"
      />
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
