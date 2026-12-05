import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { HoverCard } from "@astryxdesign/core/HoverCard";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  CollapsibleSectionHeader,
  SectionHeaderStatus,
} from "~/components/common/CollapsibleSectionHeader";
import { SubagentTooltipContent } from "./SubagentTooltipContent";
import { scopedThreadKey, scopeThreadRef } from "~/model/environment";
import type { RuntimeSubagentStatus } from "~/model/state/subagentRuntime";
import { formatSubagentDisplayTitle } from "~/model/state/subagentDisplay";
import type { EnvironmentThreadShell } from "~/model/state/shell";
import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
  isParentThreadRelationship,
  threadRelationshipRowStatus,
  orderWebThreadLineageRows,
  threadActivityStatusOf,
  type ThreadRelationshipEdge,
  type ThreadRelationshipWalkRow,
} from "~/model/state/threadRelationships";
import {
  isOrchestrationV2WorkActive,
  type ThreadId,
} from "@bb-box/agents-shared/types";
import { deriveSubagentElapsedMs } from "@bb-box/agents-shared/orchestrationTiming";
import { groupBy } from "effect/Array";
import * as DateTime from "effect/DateTime";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowRightIcon,
  BotIcon,
  CornerLeftUpIcon,
  GitForkIcon,
  LoaderCircleIcon,
  PlusIcon,
  SquareIcon,
} from "~/lib/icons";
import { useAtomValue } from "@effect/atom-react";
import { useState, type ReactNode } from "react";

import { useArchivedThreads } from "../../lib/archivedThreadsState";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useProject, useThreadRelationshipShells } from "../../state/entities";
import { threadWorkOfChat } from "../../threadStatus";
import { modelCatalogAtom } from "../../state/appSettings";
import {
  stopThreadCommand,
  useThreadChat,
  useThreadSubthreads,
} from "../../state/threadViews";
import type { Subthread } from "../../threadSubthreads";
import { useAtomCommand } from "../../state/use-atom-command";
import { AgentElapsed } from "./AgentElapsed";
import {
  ThreadRelationshipIcon,
  threadRelationshipStatusLabel,
} from "./ThreadRelationshipIcon";

import { toastManager } from "~/toasts";
import { THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS } from "./threadDetailsPanelStyles";

const THREAD_LINEAGE_INITIAL_COUNT = 6;
const THREAD_LINEAGE_PAGE_COUNT = 12;

export function resolveThreadLineageWindow<Row>(
  rows: ReadonlyArray<Row>,
  visibleCount: number,
): { readonly visibleRows: ReadonlyArray<Row>; readonly hiddenCount: number } {
  const visibleRows = rows.slice(0, visibleCount);
  return { visibleRows, hiddenCount: rows.length - visibleRows.length };
}

function ThreadLineageRowList(props: {
  readonly hiddenCount: number;
  readonly onShowMore: () => void;
  readonly children: ReactNode;
}) {
  return (
    <>
      {/*
        Plain overflow, not a ScrollArea
        component: this sits inside an already scrolling panel, where a
        max-height-only virtual viewport measures badly.
      */}
      <ul
        aria-label="Related threads"
        className="m-0 max-h-[13.5rem] list-none overflow-y-auto overscroll-contain p-0 has-data-workflow-expanded:max-h-[min(28rem,55dvh)]"
      >
        {props.children}
      </ul>
      {props.hiddenCount > 0 ? (
        <button
          type="button"
          onClick={props.onShowMore}
          className={`flex h-8 w-full cursor-pointer items-center rounded-lg ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS} text-sm font-medium text-muted-foreground hover:bg-[var(--color-overlay-hover)] hover:text-foreground`}
        >
          <PlusIcon aria-hidden className="size-4 shrink-0" />
          Show {Math.min(props.hiddenCount, THREAD_LINEAGE_PAGE_COUNT)} more
        </button>
      ) : null}
    </>
  );
}

function ThreadLineageGroup(props: {
  readonly label: string | null;
  readonly rows: ReadonlyArray<ThreadRelationshipWalkRow>;
  readonly expanded: boolean;
  readonly children: (
    rows: ReadonlyArray<ThreadRelationshipWalkRow>,
  ) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(props.expanded);
  const [visibleCount, setVisibleCount] = useState(
    THREAD_LINEAGE_INITIAL_COUNT,
  );
  const { visibleRows, hiddenCount } = resolveThreadLineageWindow(
    props.rows,
    visibleCount,
  );
  const failedCount = props.rows.filter(
    ({ edge }) => edge.status === "failed" || edge.status === "error",
  ).length;
  if (props.rows.length === 0) return null;
  return (
    <div>
      {props.label ? (
        <CollapsibleSectionHeader
          variant="panel"
          expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          accessory={
            failedCount > 0 ? (
              <SectionHeaderStatus>{failedCount} failed</SectionHeaderStatus>
            ) : null
          }
        >
          {props.label}
          {!expanded && ` (${props.rows.length})`}
        </CollapsibleSectionHeader>
      ) : null}
      {expanded ? (
        <ThreadLineageRowList
          hiddenCount={hiddenCount}
          onShowMore={() =>
            setVisibleCount((count) => count + THREAD_LINEAGE_PAGE_COUNT)
          }
        >
          {props.children(visibleRows)}
        </ThreadLineageRowList>
      ) : null}
    </div>
  );
}

function relationshipLabel(
  edge: ThreadRelationshipEdge,
  currentThreadId: ThreadId,
) {
  if (edge.kind === "transfer") return "Context transfer";
  if (edge.kind === "subagent") {
    return edge.sourceThreadId === currentThreadId
      ? "Subagent"
      : "Parent agent";
  }
  return edge.sourceThreadId === currentThreadId ? "Fork" : "Parent thread";
}

function relationshipThreadTitle(input: {
  readonly title: string;
  readonly isSubagent: boolean;
}): string {
  if (!input.isSubagent) return input.title;
  return formatSubagentDisplayTitle(input.title);
}

/** What the panel's row and its card say of a sub-thread the thread started. */
interface PanelAgent {
  readonly title: string;
  readonly model: string | null;
  readonly status: RuntimeSubagentStatus;
  readonly result: string | null;
  readonly progress: string | null;
  readonly error: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

const subthreadAgent = (subthread: Subthread): PanelAgent => ({
  title: subthread.title,
  model: subthread.model,
  status: subthread.status,
  result: subthread.result,
  progress: null,
  error: subthread.status === "failed" ? subthread.result : null,
  startedAt: DateTime.formatIso(subthread.startedAt),
  completedAt:
    subthread.completedAt === null
      ? null
      : DateTime.formatIso(subthread.completedAt),
  updatedAt: DateTime.formatIso(subthread.updatedAt),
});

function currentSubagent(
  agent: PanelAgent | undefined,
  childThread: EnvironmentThreadShell | null | undefined,
): PanelAgent | undefined {
  if (!agent || !childThread || isOrchestrationV2WorkActive(agent.status))
    return agent;
  const liveStatus = threadActivityStatusOf(childThread);
  const latestRun = childThread.latestRun;
  const newerRun =
    latestRun?.requestedAt &&
    Date.parse(latestRun.requestedAt) >
      Date.parse(agent.completedAt ?? agent.startedAt ?? agent.updatedAt);
  if (!liveStatus && !newerRun) return agent;
  const status = liveStatus ?? latestRun?.status ?? "idle";
  const startedAt = liveStatus
    ? childThread.runtime?.activityStartedAt
    : latestRun?.startedAt;
  const completedAt = liveStatus ? null : latestRun?.completedAt;
  return {
    ...agent,
    status:
      status === "preparing" || status === "starting" || status === "queued"
        ? "pending"
        : status === "rolled_back"
          ? "interrupted"
          : status,
    startedAt: startedAt || null,
    completedAt: completedAt || null,
    progress: null,
    result: null,
    error: null,
  };
}

export function ThreadRelationshipsPanel(props: {
  readonly threadId: ThreadId;
}) {
  const ref = scopeThreadRef(props.threadId);
  // The thread's own summary, once its state is held (the same moment as its timeline).
  const chat = useThreadChat(props.threadId);
  const own = chat.state === undefined ? undefined : chat.summary;
  const catalog = useAtomValue(modelCatalogAtom);
  const relationshipShells = useThreadRelationshipShells(ref);
  const project = useProject();
  const archivedShells = useArchivedThreads().threads;
  const currentShell =
    own === undefined
      ? (relationshipShells.find((thread) => thread.id === props.threadId) ??
        archivedShells.find((thread) => thread.id === props.threadId))
      : undefined;
  const currentThreadKnown = own !== undefined || currentShell !== undefined;
  const parentThreadId =
    own !== undefined
      ? (own.parentId as ThreadId | null)
      : currentShell?.lineage.parentThreadId;
  const parentShell = parentThreadId
    ? (relationshipShells.find((thread) => thread.id === parentThreadId) ??
      archivedShells.find((thread) => thread.id === parentThreadId))
    : undefined;
  const parentRef =
    parentShell?.lineage.relationshipToParent === "subagent"
      ? scopeThreadRef(parentShell.id)
      : null;
  const parentChat = useThreadChat(parentRef?.threadId ?? null);
  const navigate = useNavigate();
  const stopThread = useAtomCommand(stopThreadCommand);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  // These lookups and the graph walk every subagent and thread, so they sit below
  // the panel's hooks where the compiler can cache them.
  const parentNativeStatus = threadWorkOfChat(parentChat).subthread?.status;
  const subthreads = useThreadSubthreads(props.threadId);
  const subagentsByThreadId = new Map(
    subthreads.map((subthread) => [
      subthread.childThreadId,
      subthreadAgent(subthread),
    ]),
  );
  const shells: ReadonlyArray<EnvironmentThreadShell> = [
    ...relationshipShells,
    ...archivedShells,
  ];
  const graph = deriveThreadRelationshipGraph({
    threads: shells,
    owner:
      own === undefined
        ? null
        : { threadId: props.threadId, subagents: subthreads },
  });
  const currentProject = currentThreadKnown ? project : undefined;
  const relationshipRows = orderWebThreadLineageRows({
    graph,
    rows: immediateThreadRelationships(graph, props.threadId),
    currentThreadId: props.threadId,
    mergeTargetThreadId: null,
  });

  const {
    related = [],
    active = [],
    previous = [],
  } = groupBy(relationshipRows, ({ edge }) => {
    if (
      edge.kind !== "subagent" ||
      isParentThreadRelationship(edge, props.threadId)
    )
      return "related";
    return [
      "completed",
      "failed",
      "error",
      "cancelled",
      "interrupted",
      "idle",
    ].includes(edge.status ?? "")
      ? "previous"
      : "active";
  });
  const groups = [
    { id: "related", label: null, rows: related, expanded: true },
    { id: "active", label: null, rows: active, expanded: true },
    {
      id: "previous",
      label: "Previous agents",
      rows: previous,
      expanded: false,
    },
  ];
  const runningCount = active.filter(
    ({ edge }) => edge.status === "running",
  ).length;

  if (relationshipRows.length === 0 && runningCount === 0) {
    return null;
  }

  const openThread = (threadId: ThreadId) => {
    void navigate({
      to: "/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(threadId)),
    });
  };

  const stopSubagent = async (childThreadId: ThreadId) => {
    if (stoppingId !== null) return;
    setStoppingId(childThreadId);
    // A sub-agent is a thread of its own (`app_owned`): stopping it stops that thread.
    const result = await stopThread({ threadId: childThreadId });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: "Could not stop subagent" });
    }
  };

  return (
    <ThreadDetailsSection
      headingId="thread-details-lineage-heading"
      title={runningCount > 0 ? `Lineage (${runningCount} running)` : "Lineage"}
      data-thread-relationships-panel
      actions={null}
    >
      {groups.map((group) => (
        <ThreadLineageGroup
          key={`${scopedThreadKey(ref)}:${group.id}`}
          {...group}
        >
          {(visibleRows) =>
            visibleRows.map(({ threadId, edge }) => {
              const node = graph.nodes.get(threadId);
              const isSubagent = edge.kind === "subagent";
              const isParent = isParentThreadRelationship(edge, props.threadId);
              const rowStatus =
                (isParent && threadId === parentRef?.threadId
                  ? ((node?.thread
                      ? threadActivityStatusOf(node.thread)
                      : null) ?? parentNativeStatus)
                  : undefined) ??
                threadRelationshipRowStatus(graph, { threadId, edge });
              const RelationshipIcon = isParent
                ? CornerLeftUpIcon
                : isSubagent
                  ? BotIcon
                  : GitForkIcon;
              const relationship = relationshipLabel(edge, props.threadId);
              const agent = currentSubagent(
                isSubagent && !isParent
                  ? subagentsByThreadId.get(threadId)
                  : undefined,
                node?.thread,
              );
              const failed = rowStatus === "failed" || rowStatus === "error";
              const canStop =
                agent &&
                agent.startedAt &&
                ["pending", "running", "waiting"].includes(agent.status);
              const threadTitle = relationshipThreadTitle({
                title: node?.thread?.title ?? agent?.title ?? threadId,
                isSubagent,
              });
              // A sub-agent's row, or a related thread's once the models are known, shows the
              // maker of its model.
              const showsModel =
                agent !== undefined ||
                (catalog !== null && node?.thread != null);
              const trailingVisibilityClass = canStop
                ? "group-hover:opacity-0 group-focus-within:opacity-0 pointer-coarse:opacity-0 [@media(hover:none)]:opacity-0"
                : "";
              const nodeProject = node?.thread ? project : undefined;
              const relationshipHint = node?.missing
                ? "This related thread is unavailable"
                : `Open ${relationship.toLowerCase()} in this chat`;
              // A subagent's row shows its details card; any other row says where it goes.
              const withRelationshipHint = (children: ReactNode) =>
                agent ? (
                  <HoverCard
                    placement="start"
                    delay={200}
                    className="max-w-80"
                    content={relationshipTooltip}
                  >
                    {children}
                  </HoverCard>
                ) : (
                  <Tooltip placement="start" content={relationshipTooltip}>
                    {children}
                  </Tooltip>
                );
              const relationshipTooltip = agent ? (
                <SubagentTooltipContent
                  title={threadTitle}
                  model={agent.model}
                  origin="app_owned"
                  catalog={catalog}
                  elapsed={<AgentElapsed agent={agent} />}
                  status={agent.status}
                  result={agent.result}
                  progress={agent.progress}
                  childThread={node?.thread ?? undefined}
                  parentProject={currentProject ?? undefined}
                  childProject={nodeProject ?? undefined}
                />
              ) : (
                relationshipHint
              );
              const relationshipContent = (
                <>
                  <ThreadRelationshipIcon
                    showModel={isSubagent && !isParent && showsModel}
                    // agents: the maker of the sub-thread's model, not "AG" for every one.
                    modelSlug={node?.thread?.model.model}
                    fallbackIcon={RelationshipIcon}
                    status={rowStatus}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-left text-sm font-medium leading-4 text-foreground">
                      {threadTitle}
                    </span>
                  </span>
                  {agent ? null : (
                    <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                  )}
                  {agent &&
                  !failed &&
                  deriveSubagentElapsedMs(agent, 0) !== null ? (
                    <span
                      className={`shrink-0 text-2xs font-normal tabular-nums text-muted-foreground ${trailingVisibilityClass}`}
                    >
                      <AgentElapsed agent={agent} compact />
                    </span>
                  ) : (
                    <span
                      className={`shrink-0 text-2xs ${failed ? "text-destructive" : "text-muted-foreground"} ${trailingVisibilityClass}`}
                    >
                      {threadRelationshipStatusLabel(rowStatus)}
                    </span>
                  )}
                </>
              );
              const relationshipLink = withRelationshipHint(
                <ThreadDetailsControl
                  part="row"
                  disabled={node?.missing === true}
                  onClick={() => openThread(threadId)}
                >
                  {relationshipContent}
                </ThreadDetailsControl>,
              );
              return (
                <li
                  key={threadId}
                  className="group relative flex h-8 items-center rounded-lg"
                >
                  {relationshipLink}
                  {canStop && agent ? (
                    <div className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                      <Tooltip placement="start" content="Stop subagent">
                        <ThreadDetailsControl
                          part="icon"
                          tone="destructive"
                          aria-label={`Stop subagent ${threadTitle}`}
                          disabled={stoppingId !== null}
                          onClick={() => void stopSubagent(threadId)}
                        >
                          {stoppingId === threadId ? (
                            <LoaderCircleIcon
                              aria-hidden
                              className="size-3 animate-spin"
                            />
                          ) : (
                            <SquareIcon
                              aria-hidden
                              className="size-3 fill-current"
                            />
                          )}
                        </ThreadDetailsControl>
                      </Tooltip>
                    </div>
                  ) : null}
                </li>
              );
            })
          }
        </ThreadLineageGroup>
      ))}
    </ThreadDetailsSection>
  );
}
