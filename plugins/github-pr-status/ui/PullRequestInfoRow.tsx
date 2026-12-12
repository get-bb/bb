import {
  experimental_DetailRow as DetailRow,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  PullRequestRowMenu,
  usePullRequestRowHandlers,
  type PullRequestRowHandlers,
} from "./PullRequestContextCardRow";
import { useOpenUrlClick } from "./PullRequestContextSegment";
import {
  PullRequestLineLabel,
  PullRequestLineStatus,
  usePullRequestLineTitle,
  type PullRequestLine,
} from "./PullRequestListParts";
import { useThreadPullRequests } from "./queries";

const MENU_REVEAL_CLASS =
  "hover:[&_[data-pull-request-status]]:invisible has-[:focus-visible]:[&_[data-pull-request-status]]:invisible has-[[data-state=open]]:[&_[data-pull-request-status]]:invisible hover:[&_[data-pull-request-menu]]:opacity-100 has-[:focus-visible]:[&_[data-pull-request-menu]]:opacity-100 has-[[data-state=open]]:[&_[data-pull-request-menu]]:opacity-100";

export function PullRequestInfoLine({
  line,
  handlers,
  offersMerge = true,
  showWorktree = true,
  className,
}: {
  line: PullRequestLine;
  handlers: PullRequestRowHandlers;
  offersMerge?: boolean;
  showWorktree?: boolean;
  className?: string;
}) {
  const { pullRequest } = line.entry;
  return (
    <div
      className={cn(
        "relative -mx-1 flex min-w-0 items-center gap-1.5 rounded px-1 text-xs transition-colors has-[:focus-visible]:bg-state-hover",
        MENU_REVEAL_CLASS,
        className,
      )}
    >
      <a
        href={pullRequest.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={useOpenUrlClick(pullRequest.url)}
        title={usePullRequestLineTitle(line, showWorktree)}
        className="flex min-w-0 flex-1 cursor-pointer items-center leading-5 text-foreground no-underline after:absolute after:inset-0 after:rounded after:content-[''] focus-visible:outline-none"
      >
        <PullRequestLineLabel line={line} />
      </a>
      <PullRequestLineStatus pullRequest={pullRequest} />
      <span
        data-pull-request-menu=""
        className="absolute inset-y-0 right-0 z-10 flex items-center opacity-0 pointer-coarse:static pointer-coarse:opacity-100"
      >
        <PullRequestRowMenu
          pullRequest={pullRequest}
          handlers={handlers}
          offersMerge={offersMerge}
        />
      </span>
    </div>
  );
}

export function PullRequestRow({
  line,
  handlers,
  showWorktree,
}: {
  line: PullRequestLine;
  handlers: PullRequestRowHandlers;
  showWorktree?: boolean;
}) {
  return (
    <DetailRow icon="GitPullRequestArrow" label="Pull request">
      <PullRequestInfoLine
        line={line}
        handlers={handlers}
        showWorktree={showWorktree}
        className="h-5"
      />
    </DetailRow>
  );
}

function ThreadPullRequestRow({
  line,
  showWorktree,
}: {
  line: PullRequestLine;
  showWorktree: boolean;
}) {
  const { environmentId, pullRequest } = line.entry;
  return (
    <PullRequestRow
      line={line}
      handlers={usePullRequestRowHandlers(environmentId, pullRequest)}
      showWorktree={showWorktree}
    />
  );
}

export function PullRequestInfoRow({
  threadId,
  environment,
}: ExperimentalThreadInfoProps) {
  const entries = useThreadPullRequests({ threadId, environment });
  if (entries.length > 1) return null;
  return entries.map((entry) => (
    <ThreadPullRequestRow
      key={entry.environmentId}
      line={{ entry, depth: 0, chainSize: 1, startsChain: false }}
      showWorktree={environment === null}
    />
  ));
}
