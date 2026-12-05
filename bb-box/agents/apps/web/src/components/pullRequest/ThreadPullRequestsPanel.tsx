import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import {
  type PullRequestFact,
  type PullRequestListLine,
  pullRequestChains,
  pullRequestHost,
  pullRequestListLines,
  pullRequestRead,
  pullRequestRepository,
  pullRequestTrackedAt,
  pullRequestTrackedBy,
} from "~/pullRequests";
import {
  ArrowUpRightIcon,
  LinkIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from "~/lib/icons";
import { LegendList } from "@legendapp/list/react";
import { memo, type MouseEvent } from "react";

import {
  COMPOSER_PULL_REQUEST_DRAG_TYPE,
  encodePullRequestDragPayload,
} from "~/components/chat/composerMentionDrag";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { unlinkPullRequest } from "~/state/pullRequestLinks";
import { useAtomCommand } from "~/state/use-atom-command";
import { RelativeTime } from "~/components/RelativeTime";
import { Button } from "@astryxdesign/core/Button";
import { ContextMenu } from "@astryxdesign/core/ContextMenu";
import {
  DropdownMenu,
  type DropdownMenuOption,
} from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { IconButton } from "@astryxdesign/core/IconButton";
import { MiddleTruncate } from "~/components/common/MiddleTruncate";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { openLinkPullRequestDialog } from "./LinkPullRequestDialog";
import {
  PULL_REQUEST_ROW_CLASS,
  PULL_REQUEST_ROW_NUMBER_CLASS,
  PullRequestRowBranches,
  PullRequestRowGlyph,
  PullRequestRowLines,
} from "./PullRequestListRow";
import {
  PullRequestDiffStat,
  PullRequestReviewDecisionGlyph,
  pullRequestChecksStatePresentation,
} from "./pullRequestPresentation";
import { PullRequestGlyph } from "./pullRequestIcons";

const SOURCE_LABELS: Record<ReturnType<typeof pullRequestTrackedBy>, string> = {
  manual: "Linked by you",
  agent: "Linked by the agent",
};

function ChecksGlyph({ state }: { state: "passing" | "failing" | "pending" }) {
  const presentation = pullRequestChecksStatePresentation(state);
  return (
    <Tooltip content={presentation.label}>
      <span className="inline-flex shrink-0">
        <presentation.Icon
          role="img"
          aria-label={presentation.label}
          className={cn("size-3.5", presentation.toneClassName)}
        />
      </span>
    </Tooltip>
  );
}

function LinkRowImpl({
  line,
  threadRef,
  onUnlink,
}: {
  line: PullRequestListLine;
  threadRef: ScopedThreadRef;
  onUnlink: (link: PullRequestFact) => void;
}) {
  const openPrLink = useOpenPrLink(threadRef);
  const { pr: link, depth, chain: stack } = line;
  const snapshot = pullRequestRead(link);
  const open = snapshot === null || snapshot.state === "open";
  const repository = pullRequestRepository(link);
  const actions: DropdownMenuOption[] = [
    {
      icon: LinkIcon,
      label: "Copy link",
      onClick: () => void writeTextToClipboard(link.url, "link"),
    },
    {
      icon: ArrowUpRightIcon,
      label: "Open",
      onClick: (event) =>
        openPrLink(event as MouseEvent<HTMLElement>, link.url, threadRef),
    },
    {
      icon: PullRequestGlyph.unlink,
      label: "Unlink from thread",
      onClick: () => onUnlink(link),
    },
  ];
  return (
    <ContextMenu
      presentation="adaptive"
      label={`Actions for #${link.number}`}
      menuWidth={200}
      items={actions}
    >
      <div
        className={cn(PULL_REQUEST_ROW_CLASS, "relative hover:bg-accent")}
        style={{ paddingLeft: `${0.5 + Math.min(depth, 3) * 1.25}rem` }}
      >
        {depth > 0 ? (
          <span aria-hidden className="-ml-2 h-6 w-px shrink-0 bg-border" />
        ) : null}
        {snapshot === null ? (
          <PullRequestGlyph.pullRequest
            aria-label="Waiting for host state"
            className="size-4 shrink-0 text-muted-foreground"
          />
        ) : (
          <PullRequestRowGlyph
            state={snapshot.state}
            isDraft={snapshot.isDraft}
            baseBranch={snapshot.baseBranch}
          />
        )}
        <a
          href={link.url}
          onClick={(event) => openPrLink(event, link.url, threadRef)}
          // The link's own URL still rides along for drops outside the app; the composer takes
          // this payload instead and adds the pull request as a context chip.
          onDragStart={
            snapshot === null
              ? undefined
              : (event) =>
                  event.dataTransfer.setData(
                    COMPOSER_PULL_REQUEST_DRAG_TYPE,
                    encodePullRequestDragPayload({
                      number: link.number,
                      title: snapshot.title,
                      url: link.url,
                      headBranch: snapshot.headBranch,
                      baseBranch: snapshot.baseBranch,
                      state: snapshot.state,
                      isDraft: snapshot.isDraft,
                    }),
                  )
          }
          className="flex min-w-0 flex-1"
        >
          <PullRequestRowLines
            number={
              <Tooltip
                content={
                  <>
                    {SOURCE_LABELS[pullRequestTrackedBy(link)]}{" "}
                    <RelativeTime timestamp={pullRequestTrackedAt(link)} />
                  </>
                }
              >
                <span className={PULL_REQUEST_ROW_NUMBER_CLASS}>
                  #{link.number}
                </span>
              </Tooltip>
            }
            title={snapshot?.title ?? repository}
            signals={
              open ? (
                <>
                  {snapshot?.checksState ? (
                    <ChecksGlyph state={snapshot.checksState} />
                  ) : null}
                  {snapshot?.reviewDecision ? (
                    <PullRequestReviewDecisionGlyph
                      decision={snapshot.reviewDecision}
                    />
                  ) : null}
                </>
              ) : null
            }
            status={
              <PullRequestDiffStat
                additions={0}
                deletions={0}
                className="font-mono"
              />
            }
            meta={
              <>
                {stack ? (
                  <Tooltip
                    content={
                      <>{`${stack.size} pull requests chained by base branch.`}</>
                    }
                  >
                    <span className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground">
                      <PullRequestGlyph.stack aria-hidden className="size-3" />
                      {stack.size}
                    </span>
                  </Tooltip>
                ) : null}
                {snapshot !== null ? (
                  <>
                    <Tooltip content={repository}>
                      <span className="flex min-w-0 max-w-32 font-mono">
                        <MiddleTruncate value={repository} showTitle={false} />
                      </span>
                    </Tooltip>
                    <PullRequestRowBranches
                      head={snapshot.headBranch}
                      base={snapshot.baseBranch}
                    />
                  </>
                ) : (
                  <span className="truncate font-mono">
                    {pullRequestHost(link)}/{repository}
                  </span>
                )}
              </>
            }
            updatedAt={snapshot?.updatedAt}
          />
        </a>

        <span
          className={cn(
            "absolute right-0 bottom-0.5 flex items-center rounded-r-md bg-background pr-1 pl-5",
            "[mask-image:linear-gradient(to_right,transparent,black_1rem)]",
            // Hidden means untouchable too: on a touch screen there is no hover, and an invisible
            // layer over the right of the row would otherwise swallow the tap meant for the link.
            "pointer-events-none opacity-0 group-hover/pr-row:pointer-events-auto group-hover/pr-row:opacity-100",
            "has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-100",
            "has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100",
            "group-has-[[data-pull-request-action-pending=true]]/pr-row:hidden",
          )}
        >
          <span aria-hidden className="absolute inset-0 bg-accent" />
          <DropdownMenu
            presentation="adaptive"
            menuWidth={200}
            alignment="end"
            renderTrigger={(triggerProps) => (
              <IconButton
                {...triggerProps}
                label={`Actions for #${link.number}`}
                variant="ghost"
                size="sm"
                className="relative"
                icon={<MoreHorizontalIcon className="size-3.5" />}
              />
            )}
            items={actions}
          />
        </span>
      </div>
    </ContextMenu>
  );
}

/** Memoized so a modifier key or a sync of one link re-renders only the rows that changed. */
const LinkRow = memo(LinkRowImpl);

function latestSyncedAt(links: ReadonlyArray<PullRequestFact>): string | null {
  let latest: string | null = null;
  for (const link of links) {
    const at = pullRequestRead(link)?.syncedAt;
    if (at !== undefined && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

const lineKey = (line: PullRequestListLine) =>
  `${pullRequestHost(line.pr)}/${pullRequestRepository(line.pr)}#${line.pr.number}`;

export function ThreadPullRequestsPanel({
  threadRef,
}: {
  threadRef: ScopedThreadRef;
}) {
  const thread = useThreadShell(threadRef);
  // LegendList re-renders its rows when `data` changes identity. `links` and values derived
  // from it go through plain functions only here, before the next hook, so the compiler keeps
  // `lines` in its own cache scope.
  const links = thread?.pullRequests ?? [];
  const lines = pullRequestListLines(pullRequestChains(links));
  const openCount = links.filter((link) => {
    const read = pullRequestRead(link);
    return read === null || read.state === "open";
  }).length;
  const lastSynced = latestSyncedAt(links);
  const linkCount = links.length;
  const openLinkDialog = () => openLinkPullRequestDialog(threadRef);
  const unlink = useAtomCommand(unlinkPullRequest, { reportFailure: true });
  const handleUnlink = (link: PullRequestFact) => {
    void unlink({
      threadId: threadRef.threadId,
      host: pullRequestHost(link),
      repository: pullRequestRepository(link),
      number: link.number,
    });
  };

  if (linkCount === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState
          icon={
            <PullRequestGlyph.link className="size-6 text-muted-foreground" />
          }
          title="No linked pull requests"
          description="Pull requests the agent opens from this thread land here. Link one yourself from a URL or a number."
          actions={
            <Button
              label="Link pull request"
              size="sm"
              variant="secondary"
              icon={<PlusIcon className="size-3.5" />}
              onClick={openLinkDialog}
            />
          }
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Threads that run a stack or a sweep link hundreds of pull requests; only the rows in
          view are mounted. */}
      <LegendList<PullRequestListLine>
        data={lines}
        keyExtractor={lineKey}
        renderItem={({ item: line }) => (
          <LinkRow line={line} threadRef={threadRef} onUnlink={handleUnlink} />
        )}
        estimatedItemSize={44}
        drawDistance={440}
        className="min-h-0 flex-1 overscroll-contain p-1.5"
      />
      <footer className="flex items-center justify-between border-t border-border px-2 py-1 text-xs text-muted-foreground">
        <span>
          {openCount} open, {linkCount} linked
          {lastSynced ? (
            <>
              {", synced "}
              <RelativeTime timestamp={lastSynced} />
            </>
          ) : null}
        </span>
        <Button
          label="Link"
          size="sm"
          variant="ghost"
          icon={<PlusIcon className="size-3.5" />}
          onClick={openLinkDialog}
        />
      </footer>
    </div>
  );
}
