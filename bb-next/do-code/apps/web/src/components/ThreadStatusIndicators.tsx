import { scopedThreadKey, scopeThreadRef } from "~/model/environment";

import { type ScopedThreadRef } from "@do-code/shared/types";
import { TerminalIcon } from "~/lib/icons";
import { useEnvironment, useServerKnown } from "../state/environments";
import { DO_CODE_MACHINE } from "../doCode";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import {
  currentPullRequest,
  pullRequestChains,
  pullRequestHost,
  pullRequestListLines,
  pullRequestRead,
  pullRequestRepository,
  type PullRequestBadge,
  type PullRequestFact,
} from "../pullRequests";
import { type ReactNode, type AnimationEvent, type MouseEvent, type ComponentProps } from "react";
import { cn } from "../lib/utils";
import { revealThreadTerminal } from "../lib/revealThreadTerminal";

import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useUiStateStore } from "../uiStateStore";
import { sourceControlClients } from "~/model/sourceControlClients";
import {
  pullRequestMatchesSearchQuery,
  resolveThreadLastVisitedAt,
  resolveThreadStatusPill,
  type ThreadStatusPill,
} from "./Sidebar.logic";

import type { SidebarThreadSummary } from "../types";
import { HoverCard } from "@astryxdesign/core/HoverCard";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import {
  PULL_REQUEST_STATE_PRESENTATION,
  PullRequestGlyph,
  type PullRequestGlyphIcon,
} from "./pullRequest/pullRequestIcons";
import { resolvePullRequestState } from "./pullRequest/pullRequestPresentation";

export interface PrStatusIndicator {
  label: string;
  colorClass: string;
  Icon: PullRequestGlyphIcon;
  tooltip: string;
  tooltipLead: string;
  tooltipTitle: string;
  url: string;
}

export interface TerminalStatusIndicator {
  label: "Terminal process running";
  colorClass: string;
  pulse: boolean;
}

/** A pull request as a row's status shows it, once read at its host. */
export interface ShownPullRequest {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly state: "open" | "closed" | "merged";
  readonly isDraft: boolean;
}

/** The kind of host a pull request's address is at (GitHub's "PR", GitLab's "MR", ...). */
export type ChangeRequestHostKind = string;

export interface CurrentPullRequestStatus {
  readonly pr: ShownPullRequest;
  readonly hostKind: ChangeRequestHostKind;
}

/** The pull request a row shows (`currentPullRequest`), once read at its host. */
export function currentPullRequestStatus(
  pullRequests: ReadonlyArray<PullRequestFact> | undefined,
): CurrentPullRequestStatus | null {
  const current = currentPullRequest(pullRequests ?? []);
  return current === null ? null : pullRequestStatusOf(current);
}

/** A pull request as a row's status shows it; null while it is not read yet. */
export function pullRequestStatusOf(pr: PullRequestFact): CurrentPullRequestStatus | null {
  const read = pullRequestRead(pr);
  if (read === null) return null;
  return {
    pr: {
      number: pr.number,
      url: pr.url,
      title: read.title,
      state: read.state,
      isDraft: read.isDraft,
    },
    hostKind: (
      sourceControlClients.findByChangeRequestUrl(pr.url) ?? sourceControlClients.get(undefined)
    ).kind,
  };
}

export { pullRequestBadge as resolveThreadPullRequestBadge } from "../pullRequests";

export interface ThreadPullRequestBadgePresentation {
  readonly Icon: PullRequestGlyphIcon;
  readonly toneClassName: string;
  readonly label: string;
  readonly text: string | number;
}

export function resolveThreadPullRequestBadgePresentation({
  badge,
  number,
  url,
  status,
}: {
  readonly badge: PullRequestBadge | null;
  readonly number?: number | undefined;
  readonly url?: string | undefined;
  readonly status: PrStatusIndicator | null;
}): ThreadPullRequestBadgePresentation | null {
  if (badge?.kind === "stack") {
    const aggregate = PULL_REQUEST_STATE_PRESENTATION[badge.state];
    return {
      Icon: PullRequestGlyph.stack,
      toneClassName: aggregate.toneClassName,
      label: `Stack of ${badge.layers} pull requests, ${aggregate.label.toLowerCase()}`,
      text: badge.layers,
    };
  }
  if (number === undefined || url === undefined) return null;

  const tooltip = status?.tooltip ?? `PR #${number}, status pending`;
  if (badge?.kind === "pull-request" && badge.others > 0) {
    const aggregate = PULL_REQUEST_STATE_PRESENTATION[badge.state];
    return {
      Icon: aggregate.Icon,
      toneClassName: aggregate.toneClassName,
      label: `${tooltip}, and ${badge.others} more linked; overall ${aggregate.label.toLowerCase()}`,
      text: `+${badge.others + 1}`,
    };
  }
  return {
    Icon: status?.Icon ?? PullRequestGlyph.pullRequest,
    toneClassName: status?.colorClass ?? "text-muted-foreground",
    label: tooltip,
    text: number,
  };
}

export function ThreadPullRequestBadgeControl({
  badge,
  pullRequests,
  number,
  url,
  status,
  onOpenList,
  onOpenPullRequest,
}: {
  badge: PullRequestBadge | null;
  pullRequests: ReadonlyArray<PullRequestFact>;
  number?: number | undefined;
  url?: string | undefined;
  status: PrStatusIndicator | null;
  onOpenList: () => void;
  onOpenPullRequest: (event: MouseEvent<HTMLElement>, url?: string) => void;
}) {
  const presentation = resolveThreadPullRequestBadgePresentation({ badge, number, url, status });
  if (presentation === null) return null;
  return (
    <PullRequestBadge
      presentation={presentation}
      opensList={badge !== null && (badge.kind === "stack" || badge.others > 0)}
      url={url}
      number={number}
      status={status}
      pullRequests={pullRequests}
      onOpenList={onOpenList}
      onOpenPullRequest={onOpenPullRequest}
    />
  );
}

/** The quiet inline control a row's pull request badge is: its number in its state's colour. */
const pullRequestBadgeClassName =
  "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm text-xs font-normal tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";

function PullRequestBadge({
  presentation,
  opensList,
  url,
  number,
  status,
  pullRequests,
  onOpenList,
  onOpenPullRequest,
}: {
  presentation: NonNullable<ReturnType<typeof resolveThreadPullRequestBadgePresentation>>;
  opensList: boolean;
  url: string | undefined;
  number: number | undefined;
  status: PrStatusIndicator | null;
  pullRequests: ReadonlyArray<PullRequestFact>;
  onOpenList: () => void;
  onOpenPullRequest: (event: MouseEvent<HTMLElement>, url?: string) => void;
}) {
  const content = (
    <>
      <presentation.Icon aria-hidden className="size-3 shrink-0" />
      <span>{presentation.text}</span>
    </>
  );
  const control = opensList ? (
    <button
      type="button"
      aria-label={presentation.label}
      className={cn(pullRequestBadgeClassName, presentation.toneClassName)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpenList();
      }}
    >
      {content}
    </button>
  ) : (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={presentation.label}
      className={cn(pullRequestBadgeClassName, presentation.toneClassName)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onOpenPullRequest}
    >
      {content}
    </a>
  );
  return (
    <HoverCard
      key={opensList ? "list" : "link"}
      placement="above"
      className="w-80 max-w-[calc(100vw-2rem)]"
      content={
        <div className="max-h-80 overflow-y-auto overscroll-contain">
          {pullRequests.length > 0 ? (
            <ThreadPullRequestsMiniList
              pullRequests={pullRequests}
              onOpenPullRequest={onOpenPullRequest}
            />
          ) : number !== undefined && url !== undefined ? (
            <ul className="flex flex-col gap-1">
              <ThreadPullRequestMiniListItem
                number={number}
                url={url}
                title={status?.tooltipTitle ?? presentation.label}
                presentation={presentation}
                onOpenPullRequest={onOpenPullRequest}
              />
            </ul>
          ) : null}
        </div>
      }
    >
      {control}
    </HoverCard>
  );
}

export function ThreadPullRequestsMiniList({
  pullRequests,
  onOpenPullRequest,
}: {
  pullRequests: ReadonlyArray<PullRequestFact>;
  onOpenPullRequest?: (event: MouseEvent<HTMLAnchorElement>, url: string) => void;
}) {
  const lines = pullRequestListLines(pullRequestChains(pullRequests));
  if (lines.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1">
      {lines.map((line) => {
        const read = pullRequestRead(line.pr);
        const presentation =
          read === null
            ? null
            : resolvePullRequestState({ state: read.state, isDraft: read.isDraft });
        return (
          <ThreadPullRequestMiniListItem
            key={`${pullRequestHost(line.pr)}/${pullRequestRepository(line.pr)}#${line.pr.number}`}
            number={line.pr.number}
            url={line.pr.url}
            title={read?.title ?? pullRequestRepository(line.pr)}
            presentation={presentation}
            depth={line.depth}
            onOpenPullRequest={onOpenPullRequest}
          >
            {line.chain ? (
              <span className="ml-auto shrink-0 pl-1 text-3xs">
                {"chain"} · {line.chain.size}
              </span>
            ) : null}
          </ThreadPullRequestMiniListItem>
        );
      })}
    </ul>
  );
}

function ThreadPullRequestMiniListItem({
  number,
  url,
  title,
  presentation,
  depth = 0,
  onOpenPullRequest,
  children,
}: {
  number: number;
  url: string;
  title: string;
  presentation: Pick<ThreadPullRequestBadgePresentation, "Icon" | "toneClassName"> | null;
  depth?: number;
  onOpenPullRequest?: ((event: MouseEvent<HTMLAnchorElement>, url: string) => void) | undefined;
  children?: ReactNode;
}) {
  const Icon = presentation?.Icon ?? PullRequestGlyph.pullRequest;
  const content = (
    <>
      <Icon
        aria-hidden
        className={cn("size-3 shrink-0", presentation?.toneClassName ?? "stroke-muted-foreground")}
      />
      <span className="shrink-0 font-mono tabular-nums">#{number}</span>
      <span className="min-w-0 truncate text-foreground/75">{title}</span>
      {children}
    </>
  );
  return (
    <li style={{ paddingLeft: `${Math.min(depth, 3) * 0.75}rem` }}>
      {onOpenPullRequest ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-w-0 items-center gap-2 rounded-sm px-1 py-1 hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => onOpenPullRequest(event, url)}
        >
          {content}
        </a>
      ) : (
        <div className="flex min-w-0 items-center gap-2">{content}</div>
      )}
    </li>
  );
}

export function prStatusIndicator(
  pr: ShownPullRequest | null,
  hostKind: ChangeRequestHostKind | null | undefined,
): PrStatusIndicator | null {
  if (!pr) return null;
  const { shortLabel } = sourceControlClients.get(hostKind ?? undefined).changeRequest;
  const state = resolvePullRequestState({ state: pr.state, isDraft: pr.isDraft === true });

  const tooltipLead = `${shortLabel} #${pr.number} - ${state.label}`;
  return {
    label: `${shortLabel} ${state.label.toLowerCase()}`,
    colorClass: state.toneClassName,
    Icon: state.Icon,
    tooltip: `${tooltipLead}: ${pr.title}`,
    tooltipLead,
    tooltipTitle: pr.title,
    url: pr.url,
  };
}

export function ChangeRequestStatusIcon({
  state,
  isDraft = false,
  className,
}: Pick<ShownPullRequest, "state"> & {
  readonly isDraft?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const presentation = resolvePullRequestState({ state, isDraft });
  return <presentation.Icon className={className} />;
}

export function PrStatusTooltipContent({ status }: { status: PrStatusIndicator }) {
  return (
    <span className="flex max-w-[min(34rem,calc(100vw-2rem))] items-stretch overflow-hidden whitespace-nowrap">
      <span className="shrink-0 pr-2 font-medium">{status.tooltipLead}</span>
      <span className="min-h-4 shrink-0 border-border/70 border-l" aria-hidden="true" />
      <span className="min-w-0 truncate pl-2">{status.tooltipTitle}</span>
    </span>
  );
}

export function terminalStatusFromRunningIds(
  runningTerminalIds: ReadonlyArray<string>,
): TerminalStatusIndicator | null {
  if (runningTerminalIds.length === 0) {
    return null;
  }
  return {
    label: "Terminal process running",
    colorClass: "text-teal-600 dark:text-teal-300/90",
    pulse: true,
  };
}

export function synchronizeTerminalPulse(event: AnimationEvent<SVGSVGElement>) {
  if (event.animationName !== "status-pulse") return;

  for (const animation of event.currentTarget.getAnimations()) {
    if ("animationName" in animation && animation.animationName === "status-pulse") {
      animation.startTime = 0;
    }
  }
}

export function ThreadTerminalStatusButton({
  threadRef,
  terminalIds,
  onThreadActivate,
}: {
  threadRef: ScopedThreadRef;
  terminalIds: readonly string[];
  onThreadActivate: (threadRef: ScopedThreadRef) => void;
}) {
  const terminalId = terminalIds[0];
  if (terminalId === undefined) return null;
  const status = terminalStatusFromRunningIds(terminalIds);
  const label =
    terminalIds.length === 1
      ? "1 terminal process running. Open terminal"
      : `${terminalIds.length} terminal processes running. Open terminal`;
  return (
    <Tooltip content={label} placement="above">
      <button
        type="button"
        aria-label={label}
        data-testid={`sidebar-terminal-status-${threadRef.threadId}`}
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          status?.colorClass,
        )}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          revealThreadTerminal(threadRef, terminalId);
          onThreadActivate(threadRef);
        }}
      >
        <TerminalIcon
          className="size-3.5 motion-safe:animate-status-pulse"
          onAnimationStart={synchronizeTerminalPulse}
        />
      </button>
    </Tooltip>
  );
}

export function ThreadStatusLabel({
  status,
  compact = false,
}: {
  status: ThreadStatusPill;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <Tooltip content={status.label} placement="above">
        <span
          role="img"
          aria-label={status.label}
          className={`inline-flex size-3.5 shrink-0 items-center justify-center ${status.colorClass}`}
        >
          <span
            className={`size-[9px] rounded-full ${status.dotClass} ${
              status.pulse ? "motion-safe:animate-status-pulse" : ""
            }`}
          />
        </span>
      </Tooltip>
    );
  }

  return (
    <Tooltip content={status.label} placement="above">
      <span
        role="img"
        aria-label={status.label}
        className={`inline-flex items-center gap-1 text-3xs ${status.colorClass}`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${status.dotClass} ${
            status.pulse ? "motion-safe:animate-status-pulse" : ""
          }`}
        />
        <span className="hidden md:inline">{status.label}</span>
      </span>
    </Tooltip>
  );
}

export function ThreadRowLeadingStatus({ thread }: { thread: SidebarThreadSummary }) {
  const threadRef = scopeThreadRef(thread.id);
  const localLastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  const threadStatus = resolveThreadStatusPill({
    thread: {
      ...thread,
      lastVisitedAt,
    },
  });

  // do-code: the palette's row marks the pull request it shows by the glyph alone, read or not
  // (a repository's state says no pull request, so none was ever said read here).
  const pendingLink = currentPullRequest(thread.pullRequests);

  return (
    <span className={threadStatus ? "inline-flex shrink-0 items-center gap-1.5" : "contents"}>
      {pendingLink ? (
        <PullRequestGlyph.pullRequest
          className="size-3 text-muted-foreground"
          aria-label={`PR #${pendingLink.number}, status pending`}
        />
      ) : null}
      {threadStatus ? <ThreadStatusLabel status={threadStatus} /> : null}
    </span>
  );
}

export function ThreadRowTrailingStatus({ thread }: { thread: SidebarThreadSummary }) {
  const runningTerminalIds = useThreadRunningTerminalIds({
    threadId: thread.id,
  });
  const environment = useEnvironment();
  // Until the server is known, the row cannot say the thread is on it.
  const isRemoteThread = !useServerKnown();
  const remoteEnvLabel = environment?.label ?? null;
  const threadEnvironmentLabel = isRemoteThread ? (remoteEnvLabel ?? "Remote") : null;
  const remoteMachine = DO_CODE_MACHINE;
  const terminalStatus = terminalStatusFromRunningIds(runningTerminalIds);

  if (!terminalStatus && !isRemoteThread) {
    return null;
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {terminalStatus ? (
        <Tooltip content={terminalStatus.label} placement="above">
          <span
            role="img"
            aria-label={terminalStatus.label}
            className={`inline-flex items-center justify-center ${terminalStatus.colorClass}`}
          >
            <TerminalIcon
              className={`size-3 ${terminalStatus.pulse ? "motion-safe:animate-status-pulse" : ""}`}
              onAnimationStart={synchronizeTerminalPulse}
            />
          </span>
        </Tooltip>
      ) : null}
      {isRemoteThread ? (
        <Tooltip content={threadEnvironmentLabel} placement="above">
          <span
            aria-label={threadEnvironmentLabel ?? "Remote"}
            className="inline-flex items-center justify-center"
          >
            <EnvironmentMachineIcon kind={remoteMachine} className="size-3 text-muted-foreground" />
          </span>
        </Tooltip>
      ) : null}
    </span>
  );
}

function ThreadPullRequestNumber({
  number,
  className,
  ...props
}: ComponentProps<"span"> & { number: number }) {
  return (
    <span {...props} className={cn("shrink-0 text-xs tabular-nums", className)}>
      #{number}
    </span>
  );
}

function settledPrHoverColorClass(state: ShownPullRequest["state"], isDraft = false): string {
  switch (state) {
    case "open":
      if (isDraft) {
        return "group-hover/sidebar-row:text-zinc-500 dark:group-hover/sidebar-row:text-zinc-400/80";
      }
      return "group-hover/sidebar-row:text-emerald-600 dark:group-hover/sidebar-row:text-emerald-300/90";
    case "merged":
      return "group-hover/sidebar-row:text-violet-600 dark:group-hover/sidebar-row:text-violet-300/90";
    case "closed":
      return "group-hover/sidebar-row:text-red-600 dark:group-hover/sidebar-row:text-red-300/90";
  }
}

export function ThreadSearchPullRequestNumber({
  thread,
  query,
  settled = false,
}: {
  thread: SidebarThreadSummary;
  query: string;
  settled?: boolean;
}) {
  const reference = thread.pullRequests.find((pr) =>
    pullRequestMatchesSearchQuery({ pullRequests: [pr] }, query),
  );
  const linked = reference ? pullRequestStatusOf(reference) : null;
  const status = prStatusIndicator(linked?.pr ?? null, linked?.hostKind);
  return reference ? (
    <ThreadPullRequestNumber
      number={reference.number}
      className={
        settled
          ? cn(
              "text-secondary-label transition-colors",
              linked?.pr && settledPrHoverColorClass(linked.pr.state, linked.pr.isDraft),
            )
          : (status?.colorClass ?? "text-secondary-label")
      }
      aria-label={status?.tooltip ?? `Pull request #${reference.number}`}
    />
  ) : null;
}
