import { AgentElapsed } from "./AgentElapsed";
import type { ReactNode } from "react";
import { useThreadShell, useProject } from "../../state/entities";
import { SubagentTooltipContent } from "./SubagentTooltipContent";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "~/model/environment";
import { threadSubthreadsFamily } from "../../state/threadViews";
import { modelCatalogAtom } from "../../state/appSettings";
import { AGENTS_PROVIDER_NAME } from "../../models";
import { MiddleTruncate } from "~/components/common/MiddleTruncate";
import * as DateTime from "effect/DateTime";
import { WorkLogRow } from "./WorkLog";
import { formatSubagentDisplayTitle } from "~/model/state/subagentDisplay";
import {
  type OrchestrationV2Notification,
  type OrchestrationV2TurnItem,
  type OrchestrationV2Subagent,
  type ThreadId,
  type NodeId,
  type ScopedThreadRef,
} from "@bb-box/agents-shared/types";
import type { TimestampFormat } from "@bb-box/agents-shared/types/settings";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleSlashIcon,
  CircleIcon,
  GitForkIcon,
  MessageSquareIcon,
  MinusIcon,
  XIcon,
} from "~/lib/icons";

import { HoverCard } from "@astryxdesign/core/HoverCard";
import { formatShortTimestamp } from "../../timestampFormat";
import { ModelIcon } from "./ModelIcon";
import { cn } from "~/lib/utils";
import { TimelineSystemDivider } from "./TimelineSystemDivider";
import { subagentResumedSince } from "./V2LifecycleRow.logic";
import { Button } from "@astryxdesign/core/Button";
import { Link } from "@astryxdesign/core/Link";
import { AgentsMark } from "../AgentsMark";

const LIFECYCLE_TYPES = new Set<OrchestrationV2TurnItem["type"]>([
  "run_interrupt_request",
  "run_interrupt_result",
  "compaction",
  "handoff",
  "fork",
  "subagent",
  "thread_created",
]);

export function isV2LifecycleItem(item: OrchestrationV2TurnItem): boolean {
  return LIFECYCLE_TYPES.has(item.type);
}

export function V2LifecycleRow(props: {
  readonly item: OrchestrationV2TurnItem;
  readonly resourceSummary?: boolean | undefined;
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const { item } = props;
  if (item.type === "run_interrupt_request") {
    return (
      <div className="flex justify-end px-1 py-1" data-v2-item-type={item.type}>
        <div className="flex max-w-[80%] items-center gap-2 text-xs text-destructive">
          <span aria-hidden="true" className="font-mono">
            ■
          </span>
          <span className="font-medium">Interrupt requested</span>
          <span className="font-medium">{item.message}</span>
          <span className="text-3xs text-muted-foreground">
            {formatShortTimestamp(props.createdAt, props.timestampFormat)}
          </span>
        </div>
      </div>
    );
  }
  if (item.type === "run_interrupt_result") {
    return (
      <TimelineSystemDivider
        label="Run interrupted"
        // The default reason says only what the label does.
        detail={
          item.message === "Run interrupted by user" ? null : item.message
        }
        tone="danger"
        icon={XIcon}
      />
    );
  }
  if (item.type === "compaction") {
    const tokenDetail =
      item.beforeTokenCount === undefined && item.afterTokenCount === undefined
        ? null
        : `${item.beforeTokenCount ?? "?"} → ${item.afterTokenCount ?? "?"} tokens`;
    const label =
      item.status === "failed"
        ? "Context compaction failed"
        : item.status === "cancelled" || item.status === "interrupted"
          ? "Context compaction stopped"
          : item.status === "pending" ||
              item.status === "running" ||
              item.status === "waiting"
            ? "Compacting context"
            : "Context compacted";
    return (
      <TimelineSystemDivider
        label={label}
        detail={item.summary ?? tokenDetail}
        icon={MinusIcon}
      />
    );
  }
  if (item.type === "fork") {
    const relatedThreadId =
      item.source.type === "run" ? item.source.threadId : item.targetThreadId;
    return (
      <TimelineSystemDivider
        label={
          item.source.type === "run"
            ? "Forked from conversation"
            : "Conversation fork"
        }
        icon={GitForkIcon}
        actionLabel={
          item.source.type === "run" ? "Open source conversation" : "Open fork"
        }
        onAction={() => props.onOpenThread(relatedThreadId)}
      />
    );
  }
  if (item.type === "thread_created") {
    if (props.resourceSummary) {
      return (
        <div
          data-v2-item-type={item.type}
          className="flex min-w-0 items-center gap-3 rounded-xl border border-border p-3"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
            <MessageSquareIcon
              className="size-4 text-secondary-label"
              aria-hidden
            />
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            {item.title ?? "Created thread"}
          </span>
          <Button
            label={`Open ${item.title ?? "created thread"}`}
            size="sm"
            variant="secondary"
            onClick={() => props.onOpenThread(item.targetThreadId)}
          >
            Open chat
          </Button>
        </div>
      );
    }
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<AgentsMark className="size-4 text-icon-muted" aria-hidden />}
        label={<>Created thread{item.title ? `: ${item.title}` : ""}</>}
        trailing={
          <Link
            label={`Open ${item.title ?? "created thread"}`}
            color="primary"
            onClick={() => props.onOpenThread(item.targetThreadId)}
          >
            Open chat
          </Link>
        }
      />
    );
  }
  if (item.type === "subagent") {
    return (
      <SubagentTimelineLink
        parentRef={scopeThreadRef(item.threadId)}
        subagentId={item.subagentId}
        origin={item.origin}
        status={item.status}
        title={formatSubagentDisplayTitle(item.title ?? "Subagent")}
        result={item.result}
        progress={item.progress}
        startedAt={item.startedAt}
        completedAt={item.completedAt}
        threadId={item.childThreadId}
        onOpenThread={props.onOpenThread}
      />
    );
  }
  return null;
}

const STATUS_VISUALS: Record<
  OrchestrationV2TurnItem["status"],
  { dotClass: string; label: string }
> = {
  pending: { dotClass: "bg-info", label: "Queued" },
  running: { dotClass: "bg-info", label: "Running" },
  waiting: { dotClass: "bg-info", label: "Waiting" },
  idle: { dotClass: "bg-muted-foreground/50", label: "Idle, resumable" },
  completed: { dotClass: "bg-success", label: "Completed" },
  failed: { dotClass: "bg-destructive", label: "Failed" },
  cancelled: { dotClass: "bg-muted-foreground/60", label: "Stopped" },
  interrupted: { dotClass: "bg-muted-foreground/60", label: "Stopped" },
};

function subagentStatusVisual(status: OrchestrationV2TurnItem["status"]) {
  return STATUS_VISUALS[status];
}

function subagentStatusIcon(status: OrchestrationV2TurnItem["status"]) {
  switch (status) {
    case "completed":
      return CircleCheckIcon;
    case "failed":
      return CircleAlertIcon;
    case "cancelled":
    case "interrupted":
      return CircleSlashIcon;
    case "idle":
      return CircleIcon;
    case "pending":
    case "running":
    case "waiting":
      return CircleDashedIcon;
  }
}

const SETTLED_SUBAGENT_STATUSES = new Set<OrchestrationV2TurnItem["status"]>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

const GENERIC_CHILD_END = /^Child task ended with status\b/i;

function plainDetail(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`/g, "")
    .replace(/^[ \t]*[-*][ \t]+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isoOrNull(value: DateTime.Utc | null | undefined): string | null {
  return value ? DateTime.formatIso(value) : null;
}

export function SubagentElapsed({
  agent,
}: {
  agent: Parameters<typeof AgentElapsed>[0]["agent"];
}) {
  return <AgentElapsed agent={agent} />;
}

// agents: exported for SubagentAvatar.test.tsx.
export function SubagentAvatar({
  modelSlug,
  childThreadRef,
  status,
  className,
  glyph = false,
}: {
  /** agents: the subagent's model, whose maker's glyph stands in for Agents' "AG". */
  modelSlug?: string | null | undefined;
  /**
   * agents: the sub-thread it runs as. Agents' subagent entities carry no model, so the
   * child thread's own model is the one drawn when `modelSlug` is absent.
   */
  childThreadRef?: ScopedThreadRef | null | undefined;
  status?: OrchestrationV2TurnItem["status"] | undefined;
  className?: string;
  /** agents: just the provider's mark, with no disc and no status, as bb's nested lines draw it. */
  glyph?: boolean;
}) {
  const childModel = useThreadShell(modelSlug ? null : (childThreadRef ?? null))
    ?.model.model;
  if (glyph) {
    return (
      <span
        aria-hidden
        className={cn("inline-flex size-3.5 shrink-0 items-center", className)}
      >
        <ModelIcon
          fallbackName={AGENTS_PROVIDER_NAME}
          model={modelSlug ?? childModel}
          className="z-auto"
          iconClassName="size-3.5 text-4xs"
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-border/70 bg-muted ring-2 ring-background",
        className,
      )}
    >
      <ModelIcon
        fallbackName={AGENTS_PROVIDER_NAME}
        model={modelSlug ?? childModel}
        className="z-auto"
        // Initials at 4xs: at 3xs a two-letter pair runs under the status dot.
        iconClassName="size-3.5 text-4xs"
      />
      {status ? (
        <span
          className={cn(
            "absolute -right-px -bottom-px size-2 rounded-full ring-2 ring-background",
            subagentStatusVisual(status).dotClass,
          )}
        />
      ) : null}
    </span>
  );
}

const NOTIFICATION_OUTCOME_STATUS: Record<
  OrchestrationV2Notification["outcome"],
  OrchestrationV2TurnItem["status"] | null
> = {
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
  updated: null,
  unknown: null,
};

const NOTIFICATION_OUTCOME_LABEL: Record<
  OrchestrationV2Notification["outcome"],
  string
> = {
  completed: "Finished",
  failed: "Failed",
  cancelled: "Stopped",
  updated: "Updated",
  unknown: "Finished",
};

export function SubagentNotificationLink(props: {
  readonly parentRef: ScopedThreadRef;
  readonly childThreadId: ThreadId;
  readonly outcome: OrchestrationV2Notification["outcome"];
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly fallback: ReactNode;
}) {
  const agent = useAtomValue(
    threadSubthreadsFamily(props.parentRef.threadId),
    (subthreads) =>
      subthreads.find((one) => one.childThreadId === props.childThreadId) ??
      null,
  );
  if (agent === null) return props.fallback;
  // A subagent resumed since this notification shows its live status, not the outcome reported then.
  const resumed =
    NOTIFICATION_OUTCOME_STATUS[props.outcome] !== null &&
    subagentResumedSince(agent, props.createdAt);
  return (
    <SubagentTimelineLink
      parentRef={props.parentRef}
      subagentId={agent.id}
      origin="app_owned"
      status={agent.status}
      title={formatSubagentDisplayTitle(agent.title)}
      result={agent.result}
      progress={undefined}
      startedAt={agent.startedAt}
      completedAt={agent.completedAt}
      threadId={props.childThreadId}
      onOpenThread={props.onOpenThread}
      {...(resumed
        ? {}
        : {
            event: {
              status: NOTIFICATION_OUTCOME_STATUS[props.outcome],
              label: NOTIFICATION_OUTCOME_LABEL[props.outcome],
              timestamp: formatShortTimestamp(
                props.createdAt,
                props.timestampFormat,
              ),
            },
          })}
    />
  );
}

function SubagentTimelineLink(props: {
  readonly parentRef: ScopedThreadRef;
  readonly subagentId: NodeId;
  readonly origin: OrchestrationV2Subagent["origin"];
  readonly title: string;
  readonly result: string | null;
  readonly progress: string | undefined;
  readonly status: OrchestrationV2TurnItem["status"];
  readonly startedAt: DateTime.Utc | null;
  readonly completedAt: DateTime.Utc | null;
  readonly threadId: ThreadId | null;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly event?: {
    readonly status: OrchestrationV2TurnItem["status"] | null;
    readonly label: string;
    readonly timestamp: string;
  };
}) {
  const agent = useAtomValue(
    threadSubthreadsFamily(props.parentRef.threadId),
    (subthreads) =>
      subthreads.find((one) => one.id === props.subagentId) ?? null,
  );
  const threadId = props.threadId;
  const liveStatus = agent?.status ?? props.status;
  const status = props.event ? props.event.status : liveStatus;
  const statusLabel =
    props.event?.label ?? subagentStatusVisual(liveStatus).label;
  const result = (agent?.result ?? props.result)?.trim();
  const progress = props.progress?.trim();
  const settled = SETTLED_SUBAGENT_STATUSES.has(status ?? liveStatus);
  const rawDetail = settled ? result || progress : progress || result;
  const detail =
    rawDetail && !GENERIC_CHILD_END.test(rawDetail)
      ? plainDetail(rawDetail) || null
      : null;
  const failed = status === "failed";
  const timing = {
    status: liveStatus,
    startedAt: isoOrNull(agent?.startedAt ?? props.startedAt),
    completedAt: isoOrNull(agent?.completedAt ?? props.completedAt),
  };
  // agents: bb's sub-thread lines. A quiet header with the sub-thread's state, and under it,
  // nested behind a hairline, what it said, after its provider's mark.
  const StatusIcon = subagentStatusIcon(status ?? liveStatus);
  const content = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <StatusIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0",
            failed ? "text-destructive" : "opacity-80",
          )}
        />
        <span className="min-w-0 truncate">{props.title}</span>
        <span
          className={cn("shrink-0", failed ? "text-destructive" : "opacity-70")}
        >
          {statusLabel.toLowerCase()}
        </span>
        <span className="ms-auto shrink-0 ps-2 text-xs tabular-nums opacity-0 transition-opacity group-hover/subagent:opacity-100 group-focus-visible/subagent:opacity-100">
          {props.event ? (
            props.event.timestamp
          ) : (
            <SubagentElapsed agent={timing} />
          )}
        </span>
      </span>
      {detail !== null ? (
        <span className="ms-[7px] flex min-w-0 items-center gap-1.5 border-s border-seam ps-[13px]">
          <SubagentAvatar
            glyph
            modelSlug={agent?.model}
            childThreadRef={threadId ? scopeThreadRef(threadId) : null}
          />
          {detail.includes("/") && !detail.includes(" ") ? (
            <MiddleTruncate
              value={detail}
              showTitle={false}
              className="flex min-w-0"
            />
          ) : (
            <span className="min-w-0 truncate">{detail}</span>
          )}
        </span>
      ) : null}
    </>
  );
  const className =
    "group/subagent flex w-full min-w-0 flex-col rounded-md px-0.5 py-0.5 text-left text-[13px] leading-5 text-muted-foreground";
  return (
    <HoverCard
      delay={200}
      className="max-w-80"
      content={
        <SubagentTimelineTooltip
          {...props}
          elapsed={
            agent ? (
              <AgentElapsed
                agent={{
                  status: agent.status,
                  startedAt: isoOrNull(agent.startedAt),
                  completedAt: isoOrNull(agent.completedAt),
                }}
              />
            ) : null
          }
          model={agent?.model ?? null}
          status={liveStatus}
          result={agent?.result ?? props.result}
          progress={props.progress}
        />
      }
    >
      {threadId === null ? (
        <div
          data-v2-item-type="subagent"
          aria-description={statusLabel}
          className={className}
        >
          {content}
        </div>
      ) : (
        <button
          type="button"
          data-v2-item-type="subagent"
          aria-label={`Open ${props.title}`}
          aria-description={statusLabel}
          onClick={() => props.onOpenThread(threadId)}
          className={cn(
            className,
            "cursor-pointer transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          )}
        >
          {content}
        </button>
      )}
    </HoverCard>
  );
}

function SubagentTimelineTooltip(
  props: Parameters<typeof SubagentTimelineLink>[0] & {
    model: string | null;
    elapsed: ReactNode;
  },
) {
  // The popup only mounts while open, so the full provider list is read here
  // instead of in every timeline row.
  const catalog = useAtomValue(modelCatalogAtom);
  const parent = useThreadShell(props.parentRef) ?? undefined;
  const child =
    useThreadShell(props.threadId ? scopeThreadRef(props.threadId) : null) ??
    undefined;
  // Every thread is in the server's one workspace.
  const workspaceProject = useProject();
  const parentProject = parent ? workspaceProject : null;
  const childProject = child ? workspaceProject : null;
  return (
    <SubagentTooltipContent
      title={child?.title ?? formatSubagentDisplayTitle(props.title)}
      model={props.model}
      origin={props.origin}
      catalog={catalog}
      elapsed={props.elapsed}
      status={props.status}
      result={props.result}
      progress={props.progress}
      parentThread={parent}
      childThread={child}
      parentProject={parentProject ?? undefined}
      childProject={childProject ?? undefined}
    />
  );
}
