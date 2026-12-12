import {
  experimental_copyToClipboard as copyToClipboard,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  useSettings,
  type ExperimentalThreadContextCardProps,
} from "@get-bb/plugin-sdk/app";
import { useRef, useState } from "react";
import {
  getThreadContextCardMenuOffsets,
  type ThreadContextCardMenuOffsets,
  THREAD_CONTEXT_CARD_MENU_CONTENT_CLASS,
  THREAD_CONTEXT_CARD_MENU_TRIGGER_CLASS,
} from "@bb/shared-ui/chrome-style-tokens";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { Icon } from "@bb/shared-ui/icon";
import {
  SHOW_PULL_REQUEST_SETTING,
  type PullRequest,
  type PullRequestMergeMethod,
} from "../contract";
import { MERGE_ACTIONS } from "./PullRequestContextSegment";
import {
  PullRequestLineLabel,
  PullRequestLineStatus,
  useOpenPullRequest,
  usePullRequestLineTitle,
  type PullRequestLine,
} from "./PullRequestListParts";
import { usePullRequestActions, useThreadPullRequests } from "./queries";

export interface PullRequestRowHandlers {
  isPending: boolean;
  onOpen(): void;
  onCopyLink(): void;
  onMarkReady(): void;
  onMarkDraft(): void;
  onMerge(method: PullRequestMergeMethod): void;
}

export function PullRequestRowMenu({
  pullRequest,
  handlers,
  offersMerge = true,
}: {
  pullRequest: PullRequest;
  handlers: PullRequestRowHandlers;
  offersMerge?: boolean;
}) {
  const canMerge =
    offersMerge &&
    pullRequest.state === "open" &&
    pullRequest.mergeability.state === "mergeable";
  const canChangeStatus =
    pullRequest.state === "open" || pullRequest.state === "draft";
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [offsets, setOffsets] = useState<ThreadContextCardMenuOffsets>({
    sideOffset: 0,
    alignOffset: 0,
  });
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open && triggerRef.current !== null) {
          setOffsets(getThreadContextCardMenuOffsets(triggerRef.current));
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-label="Pull request actions"
          className={THREAD_CONTEXT_CARD_MENU_TRIGGER_CLASS}
        >
          <Icon name="MoreHorizontal" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        alignOffset={offsets.alignOffset}
        sideOffset={offsets.sideOffset}
        className={THREAD_CONTEXT_CARD_MENU_CONTENT_CLASS}
        mobileTitle={`PR #${pullRequest.number}`}
      >
        <DropdownMenuItem textValue="Open on GitHub" onSelect={handlers.onOpen}>
          <Icon name="ExternalLink" />
          Open on GitHub
        </DropdownMenuItem>
        <DropdownMenuItem textValue="Copy link" onSelect={handlers.onCopyLink}>
          <Icon name="Link" />
          Copy link
        </DropdownMenuItem>
        {canMerge ? (
          <>
            <DropdownMenuSeparator />
            {MERGE_ACTIONS.map((action) => (
              <DropdownMenuItem
                key={action.method}
                textValue={action.label}
                disabled={handlers.isPending}
                onSelect={() => handlers.onMerge(action.method)}
              >
                <Icon name="GitMerge" />
                {action.label}
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
        {canChangeStatus ? (
          <>
            <DropdownMenuSeparator />
            {pullRequest.state === "draft" ? (
              <DropdownMenuItem
                textValue="Mark ready for review"
                disabled={handlers.isPending}
                onSelect={handlers.onMarkReady}
              >
                <Icon name="GitPullRequestArrow" />
                Mark ready for review
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                textValue="Convert to draft"
                disabled={handlers.isPending}
                onSelect={handlers.onMarkDraft}
              >
                <Icon name="GitPullRequestDraft" />
                Convert to draft
              </DropdownMenuItem>
            )}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function PullRequestContextCardRowView({
  line,
  handlers,
  offersMerge = true,
  showWorktree = true,
}: {
  line: PullRequestLine;
  handlers: PullRequestRowHandlers;
  offersMerge?: boolean;
  showWorktree?: boolean;
}) {
  const { pullRequest } = line.entry;
  return (
    <ThreadContextCardRow
      label={<PullRequestLineLabel line={line} />}
      title={usePullRequestLineTitle(line, showWorktree)}
      trailing={<PullRequestLineStatus pullRequest={pullRequest} />}
      onClick={handlers.onOpen}
      action={
        <PullRequestRowMenu
          pullRequest={pullRequest}
          handlers={handlers}
          offersMerge={offersMerge}
        />
      }
    />
  );
}

export function usePullRequestRowHandlers(
  environmentId: string,
  pullRequest: PullRequest,
): PullRequestRowHandlers {
  const onOpen = useOpenPullRequest(pullRequest.url);
  const actions = usePullRequestActions(environmentId);
  return {
    isPending: actions.isPending,
    onOpen,
    onCopyLink: () => void copyToClipboard({ text: pullRequest.url }),
    onMarkReady: () => void actions.markReady(),
    onMarkDraft: () => void actions.markDraft(),
    onMerge: (method) => void actions.merge(method),
  };
}

function PullRequestRow({
  environmentId,
  pullRequest,
  showWorktree,
}: {
  environmentId: string;
  pullRequest: PullRequest;
  showWorktree: boolean;
}) {
  return (
    <PullRequestContextCardRowView
      line={{
        entry: { environmentId, pullRequest },
        depth: 0,
        chainSize: 1,
        startsChain: false,
      }}
      handlers={usePullRequestRowHandlers(environmentId, pullRequest)}
      showWorktree={showWorktree}
    />
  );
}

export function PullRequestContextCardRow({
  threadId,
  environment,
}: ExperimentalThreadContextCardProps) {
  const enabled = useSettings().values?.[SHOW_PULL_REQUEST_SETTING] === true;
  const entries = useThreadPullRequests({ threadId, environment }, { enabled });
  if (entries.length > 1) return null;
  return entries.map(({ environmentId, pullRequest }) => (
    <PullRequestRow
      key={environmentId}
      environmentId={environmentId}
      pullRequest={pullRequest}
      showWorktree={environment === null}
    />
  ));
}
