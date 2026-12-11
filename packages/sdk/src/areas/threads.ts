import type { OperationResponse } from "@bb/server-contract";
import {
  type PromptInput,
  type PendingInteraction,
  type PendingInteractionResolution,
  type JsonValue,
  type JsonObject,
  type ResolvedThreadExecutionOptions,
  type ThreadEventRow,
  type ThreadEventType,
  type QueuedMessageWaitHolder,
  type ThreadQueuedMessage,
  type ThreadStatus,
  validatePluginMetadata,
} from "@bb/domain";
import {
  DEFAULT_TURN_RETRY_REASON,
  IDEMPOTENCY_KEY_HEADER,
  threadImportResponseSchema,
  threadTabsResponseSchema,
} from "@bb/server-contract";
import type {
  CreateQueuedMessageRequest,
  CreateThreadRequest,
  QueuedMessageListQuery,
  EditMessageRequest,
  EditMessageResponse,
  ForkThreadRequest,
  DeleteThreadRequest,
  PromptHistoryResponse,
  QueuedMessageEditHoldResponse,
  SendQueuedMessageResponse,
  ThreadArchiveAllResponse,
  ThreadBackgroundTasksResponse,
  ThreadChildSummaryResponse,
  ThreadEnvironmentLinksResponse,
  ThreadImportResponse,
  ThreadConversationOutlineResponse,
  ThreadCountGroupBy,
  ThreadCountQuery,
  ThreadCountResponse,
  ThreadListResponse,
  SidebarThreadPageResponse,
  ThreadMessageResponse,
  ThreadRunningResponse,
  ThreadMcpSignInCompleteResponse,
  ThreadMcpSignInStartResponse,
  ThreadOpenResponse,
  ThreadPaneAction,
  ThreadPaneActionResponse,
  ThreadPendingInteractionsResponse,
  ThreadQueuedMessageListResponse,
  ThreadResponse,
  PluginThreadMetadataListResponse,
  ThreadAncestorsListResponse,
  ThreadDescendantsListResponse,
  ThreadCascadeAction,
  ThreadCascadeListResponse,
  ThreadPluginMetadataResponse,
  ThreadSearchResponse,
  ThreadStorageFileListResponse,
  ThreadStorageLocationResponse,
  ThreadStoragePathListResponse,
  ThreadTabsResponse,
  ThreadTimelineReadResponse,
  ThreadTimelineResponse,
  ThreadContextResponse,
  ThreadHeadStateResponse,
  ThreadWithIncludesResponse,
  TimelineTurnSummaryDetailsResponse,
  ThreadOpenFile,
  ThreadOpenSplit,
  PromptHistoryQuery,
  ReorderPinnedThreadRequest,
  ReorderQueuedMessageRequest,
  ResolveThreadMentionsRequest,
  ResolveThreadMentionsResponse,
  RetryTurnRequest,
  RetryTurnResponse,
  SendMessageRequest,
  SendMessageResponse,
  SendQueuedMessageRequest,
  SetQueuedMessageGroupBoundaryRequest,
  ThreadEventsQuery,
  ThreadEventWaitQuery,
  ThreadGetQuery,
  ThreadListQuery,
  ThreadSearchQuery,
  ThreadStorageFilesQuery,
  ThreadStoragePathsQuery,
  ThreadTimelineQuery,
  ThreadConversationOutlineQuery,
  TimelineTurnSummaryDetailsQuery,
  UpdateThreadTabsRequest,
  UpdateThreadRequest,
  UpdateQueuedMessageRequest,
} from "@bb/server-contract";
import {
  booleanQueryValue,
  decimalQueryValue,
  signalRequestArgs,
  type CreateSdkAreaArgs,
} from "./common.js";

function createIdempotencyKey(): string {
  // getRandomValues, not randomUUID: the app is also served over plain HTTP
  // on LAN addresses, where randomUUID does not exist.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export const DEFAULT_THREAD_WAIT_TIMEOUT_MS = 20 * 60 * 1000;
const THREAD_WAIT_REQUEST_MS = 30_000;

export interface SidebarThreadPageArgs {
  cursor?: string;
  limit?: number;
  sectionId?: string;
  unsectioned?: boolean;
  signal?: AbortSignal;
}

export interface ThreadListArgs {
  archived?: boolean;
  environmentId?: string;
  hostId?: string;
  sectionId?: string;
  hasParent?: boolean;
  includeHidden?: boolean;
  /**
   * Page size. A caller that needs every row pages with `offset` until a
   * page comes back shorter than its `limit`.
   */
  limit: number;
  /** Rows to skip, in the list's own order; defaults to 0. */
  offset?: number;
  originKind?: ThreadListQuery["originKind"];
  originPluginId?: string;
  parentThreadId?: string;
  projectId?: string;
  signal?: AbortSignal;
  sourceThreadId?: string;
  /**
   * Only threads with these IDs, at most 200 per call. The other filters still
   * apply, unknown and deleted IDs are left out, and an empty list matches no
   * threads.
   */
  threadIds?: readonly string[];
  unsectioned?: boolean;
}

export interface ThreadSearchArgs extends Omit<
  ThreadSearchQuery,
  "limitPerGroup"
> {
  limitPerGroup?: number | string;
  signal?: AbortSignal;
}

/**
 * Counting is a server-side `SELECT count(*)`: a caller that only needs "how
 * many threads are running on this host" must never page rows through
 * `threads.list`, which would both cost memory and miscount past its limit.
 *
 * Every filter is genuinely absent by default. `parentThreadId` is
 * three-valued: omitted does not filter on parentage at all, the
 * `THREAD_COUNT_ROOT_PARENT` sentinel (`"none"`) counts root threads only, and
 * any other value counts that parent's children. Archived threads are counted
 * only with `includeArchived` and hidden threads only with `includeHidden`,
 * each a boolean or the string `"true"` / `"false"`; deleted threads never
 * are.
 */
export interface ThreadCountArgs {
  groupBy?: ThreadCountGroupBy;
  hostId?: string;
  includeArchived?: boolean | "true" | "false";
  includeHidden?: boolean | "true" | "false";
  parentThreadId?: string;
  projectId?: string;
  providerId?: string;
  signal?: AbortSignal;
  status?: ThreadStatus;
}

export interface ThreadResolveMentionsArgs extends ResolveThreadMentionsRequest {
  signal?: AbortSignal;
}

export interface ThreadGetArgs {
  include?: ThreadGetQuery["include"];
  signal?: AbortSignal;
  threadId: string;
}

export type ThreadGetResult = ThreadResponse | ThreadWithIncludesResponse;
export type ThreadCountResult = ThreadCountResponse;
/**
 * The threads occupying capacity right now — canonical status `starting` or
 * `active`, archived and deleted excluded, hidden included (a hidden thread
 * burns a real slot). Each row is just `id` and `hostId` — the machine whose
 * pool the thread occupies, from its environment or, before one is attached,
 * from the start intent it was admitted with; null only when neither names
 * one. Anything else a policy needs it fetches by id.
 *
 * **Exact inside the `message.dispatch` hook, a snapshot everywhere else.**
 * Hook passes are serialized under one server-wide lock and a cleared first
 * attempt commits its `pending -> starting` flip before that lock releases, so
 * a handler reading this sees every admission granted ahead of it in the same
 * burst — which is what makes "five quick creates against a limit of two" hold
 * three of them instead of admitting all five. Read from a background service,
 * a timer or a `turn.failed` listener it is an ordinary query racing with every
 * concurrent dispatch, exactly like {@link ThreadsArea.count}.
 *
 * One boundary: a warm follow-up admitted on an already-live `idle` thread
 * flips `idle -> active` inside the send transaction, just AFTER the lock
 * releases. First-dispatch admissions are exact; a burst of follow-ups to
 * distinct idle threads can momentarily under-report.
 */
export type ThreadRunningResult = ThreadRunningResponse;
export type ThreadListResult = ThreadListResponse;
export type ThreadSearchResult = ThreadSearchResponse;
export type ThreadMessageResult = ThreadMessageResponse;
export type ThreadResolveMentionsResult = ResolveThreadMentionsResponse;
export interface ThreadOutputResponse {
  output: string | null;
}
export type ThreadMutationResult = ThreadResponse;
export type ThreadPluginMetadataResult = ThreadPluginMetadataResponse;
export type PluginThreadMetadataListResult = PluginThreadMetadataListResponse;
export type ThreadAncestorsListResult = ThreadAncestorsListResponse;
export type ThreadDescendantsListResult = ThreadDescendantsListResponse;
export type ThreadCascadeListResult = ThreadCascadeListResponse;
export type ThreadSpawnResult = ThreadResponse;
export type ThreadForkResult = ThreadResponse;
export type ThreadInteractionGetResult = PendingInteraction;
export type ThreadInteractionListResult = ThreadPendingInteractionsResponse;
export type ThreadInteractionResolveResult = PendingInteraction;
export type ThreadInteractionRespondResult = PendingInteraction;
export type ThreadInteractionCancelResult = PendingInteraction;
export type ThreadEventsListResult = ThreadEventRow[];
export type ThreadEventWaitResult = ThreadEventRow | null;
export type ThreadContextResult = ThreadContextResponse;
export type ThreadHeadStateResult = ThreadHeadStateResponse;
export type ThreadTimelineResult = ThreadTimelineResponse;
export type ThreadTimelineReadResult = ThreadTimelineReadResponse;
export type ThreadArchiveResult = ThreadArchiveAllResponse;
export type ThreadOpenResult = ThreadOpenResponse;
export type ThreadPaneActionResult = ThreadPaneActionResponse;
export type ThreadDeleteResult = OperationResponse;
export type ThreadSendResult = SendMessageResponse;
export type ThreadRetryResult = RetryTurnResponse;
export type ThreadEditMessageResult = EditMessageResponse;
export type ThreadStopResult = OperationResponse & { status: ThreadStatus };
export type ThreadCompactResult = OperationResponse;
export type ThreadBannerActionResult = OperationResponse;
export type ThreadUnarchiveResult = OperationResponse;
export type ThreadArchiveAllResult = ThreadArchiveAllResponse;
export type ThreadImportResult = ThreadImportResponse;
export type ThreadReadStateResult = ThreadResponse;
export type ThreadRestoreEnvironmentResult = ThreadResponse;
export type ThreadPinOrderResult = ThreadListResponse;
export type ThreadPromptHistoryResult = PromptHistoryResponse;
export type ThreadQueuedMessagesResult = ThreadQueuedMessageListResponse;
export type ThreadMcpSignInStartResult = ThreadMcpSignInStartResponse;
export type ThreadMcpSignInCompleteResult = ThreadMcpSignInCompleteResponse;

export interface ThreadMcpSignInStartArgs {
  threadId: string;
  server: string;
  /** The provider's registration scope from the notice; omit for the default registration. */
  scope?: string | null;
}

export interface ThreadMcpSignInCompleteArgs {
  threadId: string;
  server: string;
  /** The provider's registration scope from the notice; omit for the default registration. */
  scope?: string | null;
  callbackUrl?: string;
}
export type ThreadQueuedMessageCreateResult = ThreadQueuedMessage;
export type ThreadQueuedMessageUpdateResult = ThreadQueuedMessage;
export type ThreadQueuedMessageDeleteResult = OperationResponse;
export type ThreadQueuedMessageEditHoldResult = QueuedMessageEditHoldResponse;
export type ThreadQueuedMessageEditHoldReleaseResult = OperationResponse;
export type ThreadQueuedMessageReorderResult = ThreadQueuedMessageListResponse;
export type ThreadQueuedMessageSendResult = SendQueuedMessageResponse;
export type ThreadQueuedMessageGroupBoundaryResult =
  ThreadQueuedMessageListResponse;
export type ThreadQueueListResult = ThreadQueuedMessageListResponse;
export type ThreadTabsResult = ThreadTabsResponse;
export type ThreadBackgroundTaskListResult = ThreadBackgroundTasksResponse;
export type ThreadBackgroundTaskStopResult = OperationResponse;
export type ThreadEnvironmentLinksResult = ThreadEnvironmentLinksResponse;
export type ThreadTabsUpdateResult = ThreadTabsResponse;
export type ThreadStorageFilesResult = ThreadStorageFileListResponse;
export type ThreadStorageLocationResult = ThreadStorageLocationResponse;
export type ThreadStoragePathsResult = ThreadStoragePathListResponse;
export type ThreadChildSummaryResult = ThreadChildSummaryResponse;
export type ThreadDefaultExecutionOptionsResult =
  ResolvedThreadExecutionOptions | null;
export type ThreadConversationOutlineResult = ThreadConversationOutlineResponse;
export type ThreadTimelineTurnSummaryDetailsResult =
  TimelineTurnSummaryDetailsResponse;

export interface ThreadSpawnBaseArgs extends Omit<
  CreateThreadRequest,
  "input" | "origin" | "originKind" | "startedOnBehalfOf"
> {
  origin?: CreateThreadRequest["origin"];
  originKind?: CreateThreadRequest["originKind"];
  startedOnBehalfOf?: CreateThreadRequest["startedOnBehalfOf"];
}

export type ThreadSpawnArgs = ThreadSpawnBaseArgs &
  (
    | {
        input: CreateThreadRequest["input"];
        prompt?: never;
      }
    | {
        input?: never;
        prompt: string;
      }
  );

export interface ThreadForkArgs extends Omit<
  ForkThreadRequest,
  "origin" | "visibility"
> {
  origin?: ForkThreadRequest["origin"];
  visibility?: ForkThreadRequest["visibility"];
}

export interface ThreadUpdateArgs extends UpdateThreadRequest {
  threadId: string;
}

export interface ThreadPluginMetadataArgs {
  pluginId: string;
  signal?: AbortSignal;
  threadId: string;
}
export interface PluginThreadMetadataListArgs {
  pluginId: string;
  threadIds: readonly string[];
  signal?: AbortSignal;
}
export interface ThreadAncestorsListArgs {
  threadIds: readonly string[];
  signal?: AbortSignal;
}
export interface ThreadCascadeListArgs {
  threadIds: readonly string[];
  action: ThreadCascadeAction;
  signal?: AbortSignal;
}
export interface ThreadDescendantsListArgs {
  threadIds: readonly string[];
  includeArchived?: boolean;
  includeHidden?: boolean;
  signal?: AbortSignal;
}
export interface ThreadPluginMetadataUpdateArgs {
  threadId: string;
  pluginId: string;
  set?: JsonObject;
  remove?: string[];
  signal?: AbortSignal;
}

export interface ThreadDeleteArgs extends DeleteThreadRequest {
  threadId: string;
}

export interface ThreadSendArgs extends SendMessageRequest {
  threadId: string;
}

export interface ThreadEditMessageArgs extends EditMessageRequest {
  threadId: string;
}

export interface ThreadRetryArgs {
  threadId: string;
  /**
   * The failed turn to re-submit. Omitted means the thread's most recent turn,
   * which is the one whose failure put it in `error`; naming one asserts which
   * failure you decided on and fails if the thread has moved on since.
   */
  turnRequestId?: string;
  /**
   * Epoch ms to retry at. Omitted attempts the retry now — it may still queue
   * behind a busy thread or a plugin wait, like any other dispatch.
   */
  sendAt?: number;
  /** Why the turn is being retried, shown verbatim on the queued row. */
  reason?: string;
}

export interface ThreadActionArgs {
  signal?: AbortSignal;
  threadId: string;
}

export interface ThreadImportArgs {
  file: ArrayBuffer | Blob | Uint8Array;
  signal?: AbortSignal;
}

export interface ThreadStatusArgs extends ThreadActionArgs {
  signal?: AbortSignal;
}

export interface ThreadPromptHistoryArgs extends Omit<
  PromptHistoryQuery,
  "limit"
> {
  limit?: number | string;
  signal?: AbortSignal;
  threadId: string;
}

export interface ThreadPinOrderArgs extends ReorderPinnedThreadRequest {
  threadId: string;
}

export interface ThreadQueuedMessageArgs {
  signal?: AbortSignal;
  threadId: string;
}

export interface ThreadQueuedMessageCreateArgs extends CreateQueuedMessageRequest {
  threadId: string;
}

export interface ThreadQueuedMessageUpdateArgs
  extends ThreadQueuedMessageTargetArgs, UpdateQueuedMessageRequest {}

export interface ThreadQueuedMessageTargetArgs {
  queuedMessageId: string;
  threadId: string;
}

export interface ThreadQueuedMessageSendArgs
  extends ThreadQueuedMessageTargetArgs, SendQueuedMessageRequest {}

export interface ThreadQueuedMessageReorderArgs
  extends ThreadQueuedMessageTargetArgs, ReorderQueuedMessageRequest {}

export interface ThreadQueuedMessageGroupBoundaryArgs extends SetQueuedMessageGroupBoundaryRequest {
  threadId: string;
}

/**
 * Both filters are genuinely absent by default: no filter lists every live
 * queued row in the workspace, which is what `bb thread queue list` with no
 * thread and a limiter plugin's own bookkeeping ask for.
 */
export interface ThreadQueueListArgs {
  /** `plugin:<id>` — every row that plugin is holding the wait on. */
  waitHolder?: QueuedMessageWaitHolder;
  signal?: AbortSignal;
  threadId?: string;
}

export interface ThreadStorageFilesArgs extends Omit<
  ThreadStorageFilesQuery,
  "limit"
> {
  limit?: number | string;
  signal?: AbortSignal;
  threadId: string;
}

export interface ThreadStoragePathsArgs extends Omit<
  ThreadStoragePathsQuery,
  "includeDirectories" | "includeFiles" | "limit"
> {
  includeDirectories: boolean | "true" | "false";
  includeFiles: boolean | "true" | "false";
  limit?: number | string;
  signal?: AbortSignal;
  threadId: string;
}

export interface ThreadConversationOutlineArgs extends ThreadConversationOutlineQuery {
  signal?: AbortSignal;
  threadId: string;
}

export interface ThreadTimelineTurnSummaryDetailsArgs extends Omit<
  TimelineTurnSummaryDetailsQuery,
  "deferContent" | "sourceSeqStart" | "sourceSeqEnd"
> {
  deferContent?: boolean | "true" | "false";
  sourceSeqStart: number | string;
  sourceSeqEnd: number | string;
  signal?: AbortSignal;
  threadId: string;
}

export interface ThreadTabsUpdateArgs extends UpdateThreadTabsRequest {
  threadId: string;
}

export interface ThreadOpenArgs {
  threadId: string;
  split?: ThreadOpenSplit;
  file: ThreadOpenFile | null;
}

export interface ThreadPaneActionArgs {
  action: ThreadPaneAction;
  threadId: string;
}

export interface ThreadEventsListArgs {
  /**
   * Only events after this `seq`: the number an event carries, or the same
   * as a decimal string.
   */
  afterSeq?: number | string;
  /** Only events before this `seq`, as a number or a decimal string. */
  beforeSeq?: number | string;
  /**
   * Page size, 1 to 100, as a number or a decimal string (`50` or `"50"`);
   * 100 when left out. A larger value is refused, not cut down: read further
   * pages with `afterSeq` or `beforeSeq`.
   */
  limit?: number | string;
  order?: "asc" | "desc";
  signal?: AbortSignal;
  threadId: string;
  types?: readonly [ThreadEventType, ...ThreadEventType[]];
}

export interface ThreadEventWaitArgs {
  afterSeq?: number | string;
  signal?: AbortSignal;
  threadId: string;
  type: string;
  waitMs: number | string;
}

export interface ThreadTimelineArgs extends Omit<
  ThreadTimelineQuery,
  "beforeAnchorSeq" | "deferContent" | "includeNestedRows" | "segmentLimit"
> {
  deferContent?: boolean | "true" | "false";
  includeNestedRows?: boolean | "true" | "false";
  /**
   * With `beforeAnchorId`, the cursor of the page to read: the `anchorSeq`
   * of the `timelinePage.olderCursor` a page read before returned, as the
   * number it is or as a decimal string. The two are given together or not at
   * all, and neither is an event sequence to choose.
   */
  beforeAnchorSeq?: number | string;
  segmentLimit?: number | string;
  /** The `anchorId` of that same `timelinePage.olderCursor`, unchanged. */
  beforeAnchorId?: ThreadTimelineQuery["beforeAnchorId"];
  signal?: AbortSignal;
  threadId: string;
}

export interface ThreadOutputArgs {
  signal?: AbortSignal;
  threadId: string;
}

export interface ThreadMessageArgs {
  signal?: AbortSignal;
  threadId: string;
  seq: number;
  before?: number;
  after?: number;
}

export interface ThreadInteractionListArgs {
  signal?: AbortSignal;
  threadId: string;
}

export interface ThreadBackgroundTaskTargetArgs {
  itemId: string;
  threadId: string;
}

export interface ThreadEnvironmentTargetArgs {
  environmentId: string;
  threadId: string;
}

export interface ThreadInteractionTargetArgs {
  interactionId: string;
  threadId: string;
}

export interface ThreadInteractionGetArgs extends ThreadInteractionTargetArgs {
  signal?: AbortSignal;
}

export interface ThreadInteractionResolveArgs extends ThreadInteractionTargetArgs {
  resolution: PendingInteractionResolution;
}

export interface ThreadInteractionRespondArgs extends ThreadInteractionTargetArgs {
  value: JsonValue;
}

export type ThreadWaitTarget =
  | { kind: "status"; status: ThreadStatus }
  | { kind: "event"; eventType: string };

export interface ThreadWaitArgs {
  event?: string;
  signal?: AbortSignal;
  status?: ThreadStatus;
  threadId: string;
  timeoutMs?: number;
}

export type ThreadWaitResult =
  | {
      event: NonNullable<ThreadEventWaitResult>;
      matched: true;
      target: Extract<ThreadWaitTarget, { kind: "event" }>;
      threadId: string;
    }
  | {
      matched: true;
      target: Extract<ThreadWaitTarget, { kind: "status" }>;
      thread: ThreadGetResult;
      threadId: string;
    };

export class ThreadWaitTimeoutError extends Error {
  readonly target: ThreadWaitTarget;
  readonly threadId: string;

  constructor(args: {
    pendingRetry: ThreadQueuedMessage | null;
    target: ThreadWaitTarget;
    threadId: string;
  }) {
    super(formatThreadWaitTimeoutMessage(args));
    this.name = "ThreadWaitTimeoutError";
    this.target = args.target;
    this.threadId = args.threadId;
  }
}

export class ThreadWaitUnreachableError extends Error {
  readonly currentStatus: ThreadStatus;
  readonly target: Extract<ThreadWaitTarget, { kind: "status" }>;
  readonly threadId: string;

  constructor(args: {
    currentStatus: ThreadStatus;
    target: Extract<ThreadWaitTarget, { kind: "status" }>;
    threadId: string;
  }) {
    super(
      `Thread ${args.threadId} is in status ${args.currentStatus} and will not reach idle by waiting alone. ` +
        `Inspect it with 'bb thread show ${args.threadId}' and recover by sending a follow-up.`,
    );
    this.name = "ThreadWaitUnreachableError";
    this.currentStatus = args.currentStatus;
    this.target = args.target;
    this.threadId = args.threadId;
  }
}

export interface ThreadInteractionsArea {
  cancel(
    args: ThreadInteractionTargetArgs,
  ): Promise<ThreadInteractionCancelResult>;
  get(args: ThreadInteractionGetArgs): Promise<ThreadInteractionGetResult>;
  list(args: ThreadInteractionListArgs): Promise<ThreadInteractionListResult>;
  resolve(
    args: ThreadInteractionResolveArgs,
  ): Promise<ThreadInteractionResolveResult>;
  respond(
    args: ThreadInteractionRespondArgs,
  ): Promise<ThreadInteractionRespondResult>;
}

export interface ThreadEventsArea {
  /**
   * A page of the thread's stored events, oldest first unless `order` is
   * `"desc"`. A page holds at most 100 events: `limit` is a number or a
   * decimal string from 1 to 100 (the default), and a larger value is refused.
   * For more, call again with `afterSeq` set to the `seq` of the last event
   * read, or `beforeSeq` when reading `"desc"`. `types` keeps only those event
   * types.
   */
  list(args: ThreadEventsListArgs): Promise<ThreadEventsListResult>;
  wait(args: ThreadEventWaitArgs): Promise<ThreadEventWaitResult>;
}

export interface ThreadQueuedMessagesArea {
  create(
    args: ThreadQueuedMessageCreateArgs,
  ): Promise<ThreadQueuedMessageCreateResult>;
  delete(
    args: ThreadQueuedMessageTargetArgs,
  ): Promise<ThreadQueuedMessageDeleteResult>;
  experimental_holdForEdit(
    args: ThreadQueuedMessageTargetArgs,
  ): Promise<ThreadQueuedMessageEditHoldResult>;
  experimental_releaseEditHold(
    args: ThreadQueuedMessageTargetArgs,
  ): Promise<ThreadQueuedMessageEditHoldReleaseResult>;
  list(args: ThreadQueuedMessageArgs): Promise<ThreadQueuedMessagesResult>;
  reorder(
    args: ThreadQueuedMessageReorderArgs,
  ): Promise<ThreadQueuedMessageReorderResult>;
  send(
    args: ThreadQueuedMessageSendArgs,
  ): Promise<ThreadQueuedMessageSendResult>;
  setGroupBoundary(
    args: ThreadQueuedMessageGroupBoundaryArgs,
  ): Promise<ThreadQueuedMessageGroupBoundaryResult>;
  update(
    args: ThreadQueuedMessageUpdateArgs,
  ): Promise<ThreadQueuedMessageUpdateResult>;
}

/**
 * The thread's running background tasks: the commands and agents its provider
 * started in the background, which can outlive the turn that started them.
 */
export interface ThreadBackgroundTasksArea {
  /** Running background tasks, with the timeline item id of each. */
  list(args: ThreadStatusArgs): Promise<ThreadBackgroundTaskListResult>;
  /**
   * Stop one running background task without stopping the thread or its
   * other tasks. Only tasks listed with `stoppable: true` can be stopped; the
   * task settles as stopped once the provider reports it, which may follow
   * an `in-progress` result.
   */
  stop(
    args: ThreadBackgroundTaskTargetArgs,
  ): Promise<ThreadBackgroundTaskStopResult>;
}

/**
 * The environments a thread works in besides the one it runs in: the ones it
 * made and the ones attached to it. Many threads can link one environment. A
 * linked environment is listed in the thread's `workEnvironmentIds`, and
 * automatic cleanup leaves it alone while any thread that links it is neither
 * archived nor deleted.
 */
export interface ThreadEnvironmentsArea {
  /**
   * The thread's links, ready environments first and the newest first within
   * each, with `origin` `"made"` or `"attached"`. Destroyed environments and
   * the environment the thread runs in are left out.
   */
  list(args: ThreadStatusArgs): Promise<ThreadEnvironmentLinksResult>;
  /**
   * Link an environment the thread did not make, such as a worktree another
   * thread runs in. Refused for a destroyed environment, one being removed
   * or still being prepared, one a plugin holds, the one the thread runs in,
   * and for an archived thread. Attaching twice changes nothing. Resolves to
   * the thread's links.
   */
  attach(
    args: ThreadEnvironmentTargetArgs,
  ): Promise<ThreadEnvironmentLinksResult>;
  /**
   * Remove the thread's link and nothing else: the environment stays, and is
   * cleaned up by the usual rules once nothing keeps it. Detaching an
   * environment the thread does not link changes nothing. Resolves to the
   * thread's links.
   */
  detach(
    args: ThreadEnvironmentTargetArgs,
  ): Promise<ThreadEnvironmentLinksResult>;
}

/**
 * OAuth sign-in for an MCP server that the thread's provider reports as
 * needing it, run by the provider on the machine where the thread runs.
 */
export interface ThreadMcpSignInArea {
  /**
   * Start the provider's sign-in. Returns the page to open in a browser, or
   * `authorizationUrl: null` when the server is already signed in.
   */
  start(args: ThreadMcpSignInStartArgs): Promise<ThreadMcpSignInStartResult>;
  /**
   * With `callbackUrl` (the address the browser ended on after approving),
   * finish the sign-in. Without it, report whether a sign-in finished on its
   * own, as when the browser runs on the thread's machine.
   */
  complete(
    args: ThreadMcpSignInCompleteArgs,
  ): Promise<ThreadMcpSignInCompleteResult>;
}

export interface ThreadTabsArea {
  get(args: ThreadStatusArgs): Promise<ThreadTabsResult>;
  update(args: ThreadTabsUpdateArgs): Promise<ThreadTabsUpdateResult>;
}

/**
 * Queued rows across every thread.
 *
 * The per-thread list, send-now, edit, reorder and delete all live on
 * `queuedMessages`, which is where a row's own operations belong. This area
 * exists for the one question a thread-scoped list cannot answer: "what is
 * queued right now, anywhere" — a workspace-wide pending view, or a plugin
 * recovering the rows it is holding after a restart.
 */
export interface ThreadQueueArea {
  list(args?: ThreadQueueListArgs): Promise<ThreadQueueListResult>;
}

export interface ThreadsArea {
  sidebarPage(args?: SidebarThreadPageArgs): Promise<SidebarThreadPageResponse>;
  archive(args: ThreadActionArgs): Promise<ThreadArchiveResult>;
  archiveAll(args: ThreadActionArgs): Promise<ThreadArchiveAllResult>;
  /** Experimental: see docs/api_to_audit.md. */
  experimental_backgroundTasks: ThreadBackgroundTasksArea;
  experimental_mcpSignIn: ThreadMcpSignInArea;
  /** Experimental: see docs/api_to_audit.md. */
  experimental_environments: ThreadEnvironmentsArea;
  childSummary(args: ThreadStatusArgs): Promise<ThreadChildSummaryResult>;
  compact(args: ThreadActionArgs): Promise<ThreadCompactResult>;
  cancelPlan(args: ThreadActionArgs): Promise<ThreadBannerActionResult>;
  clearContext(args: ThreadActionArgs): Promise<ThreadBannerActionResult>;
  clearGoal(args: ThreadActionArgs): Promise<ThreadBannerActionResult>;
  conversationOutline(
    args: ThreadConversationOutlineArgs,
  ): Promise<ThreadConversationOutlineResult>;
  /**
   * How many threads match every filter given, counted in the database
   * without listing them; `groupBy` adds a count per host, provider or
   * project. Archived threads are counted only with `includeArchived: true`
   * and hidden threads only with `includeHidden: true`; deleted threads never
   * are. `parentThreadId: "none"` counts threads with no parent.
   */
  count(args?: ThreadCountArgs): Promise<ThreadCountResult>;
  defaultExecutionOptions(
    args: ThreadStatusArgs,
  ): Promise<ThreadDefaultExecutionOptionsResult>;
  delete(args: ThreadDeleteArgs): Promise<ThreadDeleteResult>;
  editMessage(args: ThreadEditMessageArgs): Promise<ThreadEditMessageResult>;
  events: ThreadEventsArea;
  fork(args: ThreadForkArgs): Promise<ThreadForkResult>;
  get(args: ThreadGetArgs): Promise<ThreadGetResult>;
  getPluginMetadata(
    args: ThreadPluginMetadataArgs,
  ): Promise<ThreadPluginMetadataResult>;
  /**
   * `pluginId`'s metadata for each of `threadIds` (1–200 per request) that
   * has any, as `{ threadId, metadata }` rows; archived and deleted threads
   * included.
   * Experimental: see docs/api_to_audit.md.
   */
  experimental_listPluginMetadata(
    args: PluginThreadMetadataListArgs,
  ): Promise<PluginThreadMetadataListResult>;
  /**
   * Each of `threadIds` (1–200 per request) that exists, with `ancestorIds`
   * from its parent up to the root (empty for a root thread); archived and
   * deleted threads included, unknown ids omitted.
   * Experimental: see docs/api_to_audit.md.
   */
  experimental_listAncestors(
    args: ThreadAncestorsListArgs,
  ): Promise<ThreadAncestorsListResult>;
  /**
   * Each of `threadIds` (1–200 per request) that exists and is not deleted,
   * with `descendantIds` for every thread below it, children first (empty
   * for a leaf). Archived and hidden descendants are omitted unless
   * `includeArchived` / `includeHidden` is true; threads below them are still
   * returned. Deleted threads and unknown ids are always omitted.
   * Experimental: see docs/api_to_audit.md.
   */
  experimental_listDescendants(
    args: ThreadDescendantsListArgs,
  ): Promise<ThreadDescendantsListResult>;
  /**
   * Each of `threadIds` (1–200 per request) that exists and is not deleted,
   * with `cascadeThreadIds`: the visible threads that archiving
   * (`action: "archive"`) or deleting (`action: "delete"`) it would also
   * affect, matching the cascade `archiveAll` and `delete` apply. Archive
   * omits threads already archived; delete includes them. Hidden threads,
   * deleted threads and unknown ids are omitted.
   * Experimental: see docs/api_to_audit.md.
   */
  experimental_listCascade(
    args: ThreadCascadeListArgs,
  ): Promise<ThreadCascadeListResult>;
  /**
   * Generate a new title from the thread's first task message, its latest user
   * messages, and the agent's latest replies, in the task's language. The
   * current title is kept when it still fits, when no title service is
   * available, or when generation fails, and the call rejects with the reason
   * on failure. Experimental: see docs/api_to_audit.md.
   */
  experimental_regenerateTitle(
    args: ThreadActionArgs,
  ): Promise<ThreadMutationResult>;
  /**
   * Download the thread as a thread file: zstd-compressed JSONL with a header
   * line, then the thread's rows, every event in sequence order and its
   * attachments. A deleted thread can still be exported until its purge
   * starts. Experimental: see docs/api_to_audit.md.
   */
  experimental_export(args: ThreadActionArgs): Promise<Uint8Array>;
  /**
   * Import a thread file: recreates a deleted thread in its project. A
   * recreated archived thread counts as archived now. Rejects a thread that
   * still exists or is still being deleted, and a file whose project is not on
   * this server.
   * Experimental: see docs/api_to_audit.md.
   */
  experimental_import(args: ThreadImportArgs): Promise<ThreadImportResult>;
  updatePluginMetadata(
    args: ThreadPluginMetadataUpdateArgs,
  ): Promise<ThreadPluginMetadataResult>;
  queue: ThreadQueueArea;
  interactions: ThreadInteractionsArea;
  /**
   * A page of the threads that match every filter given; `limit`, the page
   * size, is required. `threadIds` reads up to 200 threads by ID in one call,
   * which is how to read the status of many threads at once.
   */
  list(args: ThreadListArgs): Promise<ThreadListResult>;
  listRunning(args?: { signal?: AbortSignal }): Promise<ThreadRunningResult>;
  markRead(args: ThreadActionArgs): Promise<ThreadReadStateResult>;
  markUnread(args: ThreadActionArgs): Promise<ThreadReadStateResult>;
  open(args: ThreadOpenArgs): Promise<ThreadOpenResult>;
  paneAction(args: ThreadPaneActionArgs): Promise<ThreadPaneActionResult>;
  message(args: ThreadMessageArgs): Promise<ThreadMessageResult>;
  output(args: ThreadOutputArgs): Promise<ThreadOutputResponse>;
  pin(args: ThreadActionArgs): Promise<ThreadMutationResult>;
  promptHistory(
    args: ThreadPromptHistoryArgs,
  ): Promise<ThreadPromptHistoryResult>;
  queuedMessages: ThreadQueuedMessagesArea;
  reorderPinned(args: ThreadPinOrderArgs): Promise<ThreadPinOrderResult>;
  resolveMentions(
    args: ThreadResolveMentionsArgs,
  ): Promise<ThreadResolveMentionsResult>;
  /**
   * Ask the environment provider to restore the destroyed environment of a
   * thread and attach it; the provider decides what restoring means, such as
   * checking the recorded branch out again. Sends fail until this runs. Starts
   * no turn: the thread settles back to `idle` once the environment is ready.
   * Refused unless the thread's `canRestoreEnvironment` is true.
   */
  restoreEnvironment(
    args: ThreadActionArgs,
  ): Promise<ThreadRestoreEnvironmentResult>;
  /**
   * Re-submit a failed turn. The retry is an ordinary dispatch attempt, so a
   * `sendAt` in the future queues it on the clock and a `message.dispatch` hook
   * can still hold it; the response says which of the two happened. Refused
   * unless the thread's `failedTurn` is set and its `retryQueued` is false.
   */
  retry(args: ThreadRetryArgs): Promise<ThreadRetryResult>;
  search(args: ThreadSearchArgs): Promise<ThreadSearchResult>;
  send(args: ThreadSendArgs): Promise<ThreadSendResult>;
  /**
   * Start a thread with its first message. `environment` says where it
   * works. A provider that runs in the bb server (`placement: "server"`, such
   * as bb harness) has no environment, so for it `environment` is not made or
   * reused: anything but `project-default` is a hint the agent is told once,
   * with the first message, and `project-default` leaves the agent to decide.
   */
  spawn(args: ThreadSpawnArgs): Promise<ThreadSpawnResult>;
  /**
   * Stop the thread's work and release its loaded runtime. An explicit stop
   * wins over running work: a turn the machine still runs while the thread
   * looks idle or failed, or a turn that starts while the stop is delivered,
   * is interrupted. The call waits for the interrupt attempt; if the machine
   * cannot confirm it, the thread remains stopping. Inspect its status before
   * treating the stop as confirmed.
   */
  stop(args: ThreadActionArgs): Promise<ThreadStopResult>;
  tabs: ThreadTabsArea;
  context(args: ThreadStatusArgs): Promise<ThreadContextResult>;
  /**
   * The thread's head state: to-dos, provider slash commands, session options,
   * extension states, plan prompt mode, model fallback, and context usage, as
   * of its latest event. Read from the latest stored state events without
   * building a timeline window; the latest timeline page embeds the same
   * values. `pendingTodos` and `activePromptMode` are null unless the thread
   * is active. Experimental: see docs/api_to_audit.md.
   */
  experimental_headState(
    args: ThreadStatusArgs,
  ): Promise<ThreadHeadStateResult>;
  /**
   * A page of the thread's timeline, the rows the app shows: the latest page
   * unless a cursor is given. `beforeAnchorSeq` and `beforeAnchorId` are that
   * cursor and go together: both come from `timelinePage.olderCursor` of the
   * page read before, unchanged (`anchorSeq` may also be a decimal string),
   * and there is no older page once `olderCursor` is null. They are not an
   * event sequence to choose: for the messages around one sequence use
   * `threads.message`, and for stored events `threads.events.list`. With
   * `afterTag`, the `tag` of an earlier read, the result can be the `delta`
   * since that read instead of a page.
   */
  timeline(
    args: ThreadTimelineArgs & { afterTag?: undefined },
  ): Promise<ThreadTimelineResult>;
  timeline(args: ThreadTimelineArgs): Promise<ThreadTimelineReadResult>;
  timelineTurnSummaryDetails(
    args: ThreadTimelineTurnSummaryDetailsArgs,
  ): Promise<ThreadTimelineTurnSummaryDetailsResult>;
  storageFiles(args: ThreadStorageFilesArgs): Promise<ThreadStorageFilesResult>;
  storageLocation(args: ThreadStatusArgs): Promise<ThreadStorageLocationResult>;
  storagePaths(args: ThreadStoragePathsArgs): Promise<ThreadStoragePathsResult>;
  unarchive(args: ThreadActionArgs): Promise<ThreadUnarchiveResult>;
  unpin(args: ThreadActionArgs): Promise<ThreadMutationResult>;
  update(args: ThreadUpdateArgs): Promise<ThreadMutationResult>;
  wait(args: ThreadWaitArgs): Promise<ThreadWaitResult>;
}

function listQuery(args: ThreadListArgs | undefined): ThreadListQuery {
  return {
    ...(args?.projectId ? { projectId: args.projectId } : {}),
    ...(args?.environmentId ? { environmentId: args.environmentId } : {}),
    ...(args?.hostId ? { hostId: args.hostId } : {}),
    ...(args?.parentThreadId ? { parentThreadId: args.parentThreadId } : {}),
    ...(args?.sourceThreadId ? { sourceThreadId: args.sourceThreadId } : {}),
    ...(args?.sectionId ? { sectionId: args.sectionId } : {}),
    ...(args?.originKind ? { originKind: args.originKind } : {}),
    ...(args?.originPluginId ? { originPluginId: args.originPluginId } : {}),
    ...(args?.threadIds === undefined
      ? {}
      : { threadIds: args.threadIds.join(",") }),
    ...(args?.archived === undefined
      ? {}
      : { archived: args.archived ? "true" : "false" }),
    ...(args?.unsectioned === undefined
      ? {}
      : { unsectioned: args.unsectioned ? "true" : "false" }),
    ...(args?.includeHidden === undefined
      ? {}
      : { includeHidden: args.includeHidden ? "true" : "false" }),
    ...(args?.limit === undefined ? {} : { limit: String(args.limit) }),
    ...(args?.offset === undefined ? {} : { offset: String(args.offset) }),
    ...(args?.hasParent === undefined
      ? {}
      : { hasParent: args.hasParent ? "true" : "false" }),
  };
}

function countQuery(args: ThreadCountArgs | undefined): ThreadCountQuery {
  return {
    ...(args?.status === undefined ? {} : { status: args.status }),
    ...(args?.hostId === undefined ? {} : { hostId: args.hostId }),
    ...(args?.providerId === undefined ? {} : { providerId: args.providerId }),
    ...(args?.projectId === undefined ? {} : { projectId: args.projectId }),
    ...(args?.parentThreadId === undefined
      ? {}
      : { parentThreadId: args.parentThreadId }),
    ...(args?.groupBy === undefined ? {} : { groupBy: args.groupBy }),
    ...(args?.includeArchived === undefined
      ? {}
      : { includeArchived: booleanQueryValue(args.includeArchived) }),
    ...(args?.includeHidden === undefined
      ? {}
      : { includeHidden: booleanQueryValue(args.includeHidden) }),
  };
}

function updateJson(args: ThreadUpdateArgs): UpdateThreadRequest {
  return {
    title: args.title,
    sectionId: args.sectionId,
    parentThreadId: args.parentThreadId,
    model: args.model,
    reasoningLevel: args.reasoningLevel,
    sessionOptions: args.sessionOptions,
    visibility: args.visibility,
    parentNotifications: args.parentNotifications,
  };
}

function sendJson(args: ThreadSendArgs): SendMessageRequest {
  return {
    input: args.input,
    mode: args.mode,
    model: args.model,
    permissionMode: args.permissionMode,
    reasoningLevel: args.reasoningLevel,
    senderThreadId: args.senderThreadId,
    originPluginId: args.originPluginId,
    serviceTier: args.serviceTier,
    pluginSubmission: args.pluginSubmission,
    executionInputSources: args.executionInputSources,
    // Present ⇒ the message joins the queue waiting for the clock instead
    // of attempting now; the response reports `delivery: "queued"`.
    sendAt: args.sendAt,
    compactFirst: args.compactFirst,
  };
}

function retryJson(args: ThreadRetryArgs): RetryTurnRequest {
  return {
    turnRequestId: args.turnRequestId ?? null,
    sendAt: args.sendAt ?? null,
    reason: args.reason ?? DEFAULT_TURN_RETRY_REASON,
  };
}

function queueListQuery(
  args: ThreadQueueListArgs | undefined,
): QueuedMessageListQuery {
  return {
    ...(args?.threadId === undefined ? {} : { threadId: args.threadId }),
    ...(args?.waitHolder === undefined ? {} : { waitHolder: args.waitHolder }),
  };
}

function spawnInput(input: ThreadSpawnArgs): PromptInput[] {
  if (input.input !== undefined && input.prompt !== undefined) {
    throw new Error("Provide only one of input or prompt.");
  }
  if (input.input !== undefined) {
    return input.input;
  }
  return [{ type: "text", text: input.prompt, mentions: [] }];
}

function spawnJson(args: ThreadSpawnArgs): CreateThreadRequest {
  const {
    input: _input,
    origin,
    originKind,
    prompt: _prompt,
    startedOnBehalfOf,
    ...request
  } = args;
  return {
    ...request,
    ...(args.pluginMetadata === undefined
      ? {}
      : { pluginMetadata: validatePluginMetadata(args.pluginMetadata) }),
    input: spawnInput(args),
    origin: origin ?? "sdk",
    startedOnBehalfOf: startedOnBehalfOf ?? null,
    originKind: originKind ?? null,
  };
}

function forkJson(args: ThreadForkArgs): ForkThreadRequest {
  return {
    ...args,
    ...(args.pluginMetadata === undefined
      ? {}
      : { pluginMetadata: validatePluginMetadata(args.pluginMetadata) }),
    origin: args.origin ?? "sdk",
    visibility: args.visibility ?? "visible",
  };
}

function requireThreadIds(
  method: string,
  args: { threadIds: readonly string[] },
): string[] {
  const given: unknown = args.threadIds;
  if (!Array.isArray(given)) {
    const mistaken =
      given === undefined && "threadId" in args ? ", not threadId" : "";
    throw new TypeError(
      `threads.${method} takes threadIds${mistaken}: an array of 1 to 200 thread IDs, [id] for one thread.`,
    );
  }
  return [...args.threadIds];
}

function eventsListQuery(args: ThreadEventsListArgs): ThreadEventsQuery {
  return {
    ...(args.afterSeq !== undefined
      ? { afterSeq: decimalQueryValue(args.afterSeq) }
      : {}),
    ...(args.beforeSeq !== undefined
      ? { beforeSeq: decimalQueryValue(args.beforeSeq) }
      : {}),
    ...(args.limit !== undefined
      ? { limit: decimalQueryValue(args.limit) }
      : {}),
    ...(args.order !== undefined ? { order: args.order } : {}),
    ...(args.types !== undefined ? { types: args.types.join(",") } : {}),
  };
}

function eventWaitQuery(args: ThreadEventWaitArgs): ThreadEventWaitQuery {
  return {
    ...(args.afterSeq !== undefined
      ? { afterSeq: decimalQueryValue(args.afterSeq) }
      : {}),
    type: args.type,
    waitMs: decimalQueryValue(args.waitMs),
  };
}

function searchQuery(args: ThreadSearchArgs): ThreadSearchQuery {
  return {
    limitPerGroup: decimalQueryValue(args.limitPerGroup),
    query: args.query,
  };
}

function timelineQuery(args: ThreadTimelineArgs): ThreadTimelineQuery {
  return {
    ...(args.deferContent !== undefined
      ? { deferContent: booleanQueryValue(args.deferContent) }
      : {}),
    ...(args.includeNestedRows !== undefined
      ? { includeNestedRows: booleanQueryValue(args.includeNestedRows) }
      : {}),
    ...(args.segmentLimit !== undefined
      ? { segmentLimit: decimalQueryValue(args.segmentLimit) }
      : {}),
    ...(args.beforeAnchorSeq !== undefined
      ? { beforeAnchorSeq: decimalQueryValue(args.beforeAnchorSeq) }
      : {}),
    ...(args.beforeAnchorId !== undefined
      ? { beforeAnchorId: args.beforeAnchorId }
      : {}),
    ...(args.afterTag !== undefined ? { afterTag: args.afterTag } : {}),
  };
}

function resolveThreadWaitTarget(args: ThreadWaitArgs): ThreadWaitTarget {
  const hasStatus = args.status !== undefined;
  const hasEvent = args.event !== undefined;
  if (hasStatus && hasEvent) {
    throw new Error("Provide only one of status or event.");
  }
  if (hasEvent) {
    return { kind: "event", eventType: args.event ?? "" };
  }
  return { kind: "status", status: args.status ?? "idle" };
}

function validateThreadWaitArgs(args: ThreadWaitArgs): {
  target: ThreadWaitTarget;
  timeoutMs: number;
} {
  const timeoutMs = args.timeoutMs ?? DEFAULT_THREAD_WAIT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new RangeError(
      "Timeout must be a non-negative number of milliseconds.",
    );
  }
  return {
    target: resolveThreadWaitTarget(args),
    timeoutMs,
  };
}

function formatThreadWaitTimeoutMessage(args: {
  pendingRetry: ThreadQueuedMessage | null;
  target: ThreadWaitTarget;
  threadId: string;
}): string {
  if (args.target.kind !== "status") {
    return `Timed out waiting for thread ${args.threadId} event ${args.target.eventType}.`;
  }
  const timedOut = `Timed out waiting for thread ${args.threadId} to reach status ${args.target.status}.`;
  if (args.pendingRetry === null) return timedOut;
  const retryAt =
    args.pendingRetry.sendAt === null
      ? "a retry is waiting to send"
      : `a retry is scheduled for ${new Date(args.pendingRetry.sendAt).toISOString()}`;
  return `${timedOut} It failed and ${retryAt}; wait again to follow it.`;
}

function findPendingRetry(
  queuedMessages: readonly ThreadQueuedMessage[],
): ThreadQueuedMessage | null {
  return (
    queuedMessages.find(
      (row) =>
        row.payload.kind === "retry" &&
        row.state !== "failed_exhausted" &&
        row.waitingOn?.kind !== "superseded",
    ) ?? null
  );
}

function isThreadWaitTargetUnreachable(
  currentStatus: ThreadStatus,
  target: ThreadWaitTarget,
): target is Extract<ThreadWaitTarget, { kind: "status" }> {
  return (
    target.kind === "status" &&
    target.status === "idle" &&
    currentStatus === "error"
  );
}

export function createThreadsArea(args: CreateSdkAreaArgs): ThreadsArea {
  const { transport } = args;
  const getThread = (input: ThreadGetArgs) =>
    transport.readJson(
      transport.api.v1.threads[":id"].$get(
        {
          param: { id: input.threadId },
          ...(input.include === undefined
            ? {}
            : { query: { include: input.include } }),
        },
        ...signalRequestArgs(input.signal),
      ),
    );
  const waitForStatusChange = async (input: {
    signal: AbortSignal | undefined;
    thread: ThreadGetResult;
    waitMs: number;
  }): Promise<ThreadGetResult> => {
    const response = await transport.resolve(
      transport.api.v1.threads[":id"].status.wait.$get(
        {
          param: { id: input.thread.id },
          query: {
            notStatus: input.thread.status,
            waitMs: String(input.waitMs),
          },
        },
        ...signalRequestArgs(input.signal),
      ),
    );
    const statusCode: number = response.status;
    if (statusCode === 204) return input.thread;
    return (await response.json()) ?? input.thread;
  };
  function timeline(
    input: ThreadTimelineArgs & { afterTag?: undefined },
  ): Promise<ThreadTimelineResult>;
  function timeline(
    input: ThreadTimelineArgs,
  ): Promise<ThreadTimelineReadResult>;
  function timeline(
    input: ThreadTimelineArgs,
  ): Promise<ThreadTimelineReadResult> {
    return transport.readJson(
      transport.api.v1.threads[":id"].timeline.$get(
        {
          param: { id: input.threadId },
          query: timelineQuery(input),
        },
        ...signalRequestArgs(input.signal),
      ),
    );
  }
  const archiveAll = async (
    input: ThreadActionArgs,
  ): Promise<ThreadArchiveAllResult> =>
    transport.readJson(
      transport.api.v1.threads[":id"]["archive-all"].$post({
        param: { id: input.threadId },
      }),
    );
  const events: ThreadEventsArea = {
    async list(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].events.$get(
          {
            param: { id: input.threadId },
            query: eventsListQuery(input),
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async wait(input) {
      const response = await transport.resolve(
        transport.api.v1.threads[":id"].events.wait.$get(
          {
            param: { id: input.threadId },
            query: eventWaitQuery(input),
          },
          ...signalRequestArgs(input.signal),
        ),
      );
      const statusCode: number = response.status;
      if (statusCode === 204) {
        return null;
      }
      const { parseThreadEventRow } = await import("./thread-event-parser.js");
      return parseThreadEventRow(await response.json());
    },
  };
  const interactions: ThreadInteractionsArea = {
    async cancel(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].interactions[
          ":interactionId"
        ].cancel.$post({
          param: { id: input.threadId, interactionId: input.interactionId },
        }),
      );
    },
    async get(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].interactions[":interactionId"].$get(
          {
            param: {
              id: input.threadId,
              interactionId: input.interactionId,
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async list(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].interactions.$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async resolve(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].interactions[
          ":interactionId"
        ].resolve.$post({
          param: {
            id: input.threadId,
            interactionId: input.interactionId,
          },
          json: input.resolution,
        }),
      );
    },
    async respond(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].interactions[
          ":interactionId"
        ].respond.$post({
          param: { id: input.threadId, interactionId: input.interactionId },
          json: { value: input.value },
        }),
      );
    },
  };
  const queuedMessages: ThreadQueuedMessagesArea = {
    async create(input) {
      const { threadId, ...json } = input;
      return transport.readJson(
        transport.api.v1.threads[":id"]["queued-messages"].$post({
          param: { id: threadId },
          json,
        }),
      );
    },
    async delete(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["queued-messages"][
          ":queuedMessageId"
        ].$delete({
          param: {
            id: input.threadId,
            queuedMessageId: input.queuedMessageId,
          },
        }),
      );
    },
    async experimental_holdForEdit(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["queued-messages"][":queuedMessageId"][
          "edit-hold"
        ].$post({
          param: {
            id: input.threadId,
            queuedMessageId: input.queuedMessageId,
          },
        }),
      );
    },
    async experimental_releaseEditHold(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["queued-messages"][":queuedMessageId"][
          "edit-hold"
        ].$delete({
          param: {
            id: input.threadId,
            queuedMessageId: input.queuedMessageId,
          },
        }),
      );
    },
    async list(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["queued-messages"].$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async reorder(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["queued-messages"][
          ":queuedMessageId"
        ].order.$patch({
          param: {
            id: input.threadId,
            queuedMessageId: input.queuedMessageId,
          },
          json: {
            previousQueuedMessageId: input.previousQueuedMessageId,
            nextQueuedMessageId: input.nextQueuedMessageId,
            groupBoundaryQueuedMessageId: input.groupBoundaryQueuedMessageId,
          },
        }),
      );
    },
    async send(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["queued-messages"][
          ":queuedMessageId"
        ].send.$post({
          param: {
            id: input.threadId,
            queuedMessageId: input.queuedMessageId,
          },
          json: { mode: input.mode },
        }),
      );
    },
    async setGroupBoundary(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["queued-messages"][
          "group-boundary"
        ].$patch({
          param: { id: input.threadId },
          json: {
            expectedGroupedPrefixQueuedMessageIds:
              input.expectedGroupedPrefixQueuedMessageIds,
            groupBoundaryQueuedMessageId: input.groupBoundaryQueuedMessageId,
          },
        }),
      );
    },
    async update(input) {
      const { queuedMessageId, threadId, ...json } = input;
      return transport.readJson(
        transport.api.v1.threads[":id"]["queued-messages"][
          ":queuedMessageId"
        ].$patch({
          param: { id: threadId, queuedMessageId },
          json,
        }),
      );
    },
  };
  const queue: ThreadQueueArea = {
    async list(input) {
      return transport.readJson(
        transport.api.v1["queued-messages"].$get(
          { query: queueListQuery(input) },
          ...signalRequestArgs(input?.signal),
        ),
      );
    },
  };
  const backgroundTasks: ThreadBackgroundTasksArea = {
    async list(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["background-tasks"].$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async stop(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["background-tasks"][
          ":itemId"
        ].stop.$post({
          param: { id: input.threadId, itemId: input.itemId },
        }),
      );
    },
  };
  const environments: ThreadEnvironmentsArea = {
    async list(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].environments.$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async attach(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].environments.$post({
          param: { id: input.threadId },
          json: { environmentId: input.environmentId },
        }),
      );
    },
    async detach(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].environments[":environmentId"].$delete({
          param: { id: input.threadId, environmentId: input.environmentId },
        }),
      );
    },
  };
  const mcpSignIn: ThreadMcpSignInArea = {
    async start(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["mcp-sign-in"].start.$post({
          param: { id: input.threadId },
          json: { server: input.server, scope: input.scope ?? null },
        }),
      );
    },
    async complete(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["mcp-sign-in"].complete.$post({
          param: { id: input.threadId },
          json: {
            server: input.server,
            scope: input.scope ?? null,
            ...(input.callbackUrl === undefined
              ? {}
              : { callbackUrl: input.callbackUrl }),
          },
        }),
      );
    },
  };
  const tabs: ThreadTabsArea = {
    async get(input) {
      const body = await transport.readJson(
        transport.api.v1.threads[":id"].tabs.$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
      return threadTabsResponseSchema.parse(body);
    },
    async update(input) {
      const body = await transport.readJson(
        transport.api.v1.threads[":id"].tabs.$put({
          param: { id: input.threadId },
          json: {
            expectedRevision: input.expectedRevision,
            tabs: input.tabs,
          },
        }),
      );
      return threadTabsResponseSchema.parse(body);
    },
  };
  return {
    archive: archiveAll,
    archiveAll,
    async childSummary(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["child-summary"].$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async conversationOutline(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["conversation-outline"].$get(
          {
            param: { id: input.threadId },
            query: input.role === undefined ? {} : { role: input.role },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async count(input) {
      return transport.readJson(
        transport.api.v1.threads.count.$get(
          { query: countQuery(input) },
          ...signalRequestArgs(input?.signal),
        ),
      );
    },
    async listRunning(input) {
      return transport.readJson(
        transport.api.v1.threads.running.$get(
          {},
          ...signalRequestArgs(input?.signal),
        ),
      );
    },
    async defaultExecutionOptions(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["default-execution-options"].$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async delete(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].$delete({
          param: { id: input.threadId },
          json: {
            childThreadsConfirmed: input.childThreadsConfirmed,
          },
        }),
      );
    },
    async editMessage(input) {
      const { threadId, ...json } = input;
      return transport.readJson(
        transport.api.v1.threads[":id"]["edit-message"].$post({
          param: { id: threadId },
          json,
        }),
      );
    },
    events,
    async fork(input) {
      return transport.readJson(
        transport.api.v1.threads.fork.$post({
          json: forkJson(input),
        }),
      );
    },
    get: getThread,
    async experimental_listAncestors(input) {
      return transport.readJson(
        transport.api.v1.threads.ancestors.$post(
          {
            json: {
              threadIds: requireThreadIds("experimental_listAncestors", input),
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async experimental_listDescendants(input) {
      return transport.readJson(
        transport.api.v1.threads.descendants.$post(
          {
            json: {
              threadIds: requireThreadIds(
                "experimental_listDescendants",
                input,
              ),
              ...(input.includeArchived === undefined
                ? {}
                : { includeArchived: input.includeArchived }),
              ...(input.includeHidden === undefined
                ? {}
                : { includeHidden: input.includeHidden }),
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async experimental_listCascade(input) {
      return transport.readJson(
        transport.api.v1.threads.cascade.$post(
          {
            json: {
              threadIds: requireThreadIds("experimental_listCascade", input),
              action: input.action,
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async experimental_regenerateTitle(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].title.regenerate.$post({
          param: { id: input.threadId },
        }),
      );
    },
    async experimental_export(input) {
      const response = await transport.resolve(
        transport.api.v1.threads[":id"].export.$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
      return new Uint8Array(await response.arrayBuffer());
    },
    async experimental_import(input) {
      const form = new FormData();
      form.set(
        "file",
        input.file instanceof Blob
          ? input.file
          : new Blob([
              Uint8Array.from(
                input.file instanceof Uint8Array
                  ? input.file
                  : new Uint8Array(input.file),
              ),
            ]),
        "thread.jsonl.zst",
      );
      const baseUrl = transport.baseUrl.replace(/\/$/u, "");
      const response = await transport.resolve(
        transport.fetch(`${baseUrl}/api/v1/threads/import`, {
          body: form,
          method: "POST",
          signal: input.signal,
        }),
      );
      return threadImportResponseSchema.parse(await response.json());
    },
    async experimental_listPluginMetadata(input) {
      return transport.readJson(
        transport.api.v1.threads["plugin-metadata"].$post(
          {
            json: {
              pluginId: input.pluginId,
              threadIds: requireThreadIds(
                "experimental_listPluginMetadata",
                input,
              ),
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async getPluginMetadata(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["plugin-metadata"].$get(
          {
            param: { id: input.threadId },
            query: { pluginId: input.pluginId },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async updatePluginMetadata(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["plugin-metadata"].$patch(
          {
            param: { id: input.threadId },
            json: {
              pluginId: input.pluginId,
              ...(input.set === undefined
                ? {}
                : { set: validatePluginMetadata(input.set) }),
              ...(input.remove === undefined ? {} : { remove: input.remove }),
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    queue,
    interactions,
    async sidebarPage(input = {}) {
      return transport.readJson(
        transport.api.v1.threads["sidebar-page"].$get(
          {
            query: {
              ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
              ...(input.sectionId === undefined
                ? {}
                : { sectionId: input.sectionId }),
              ...(input.unsectioned ? { unsectioned: "true" as const } : {}),
              ...(input.limit === undefined
                ? {}
                : { limit: String(input.limit) }),
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async list(input) {
      return transport.readJson(
        transport.api.v1.threads.$get(
          { query: listQuery(input) },
          ...signalRequestArgs(input?.signal),
        ),
      );
    },
    async markRead(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].read.$post(
          {
            param: { id: input.threadId },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async markUnread(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].unread.$post(
          {
            param: { id: input.threadId },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async message(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].messages[":seq"].$get(
          {
            param: { id: input.threadId, seq: String(input.seq) },
            query: {
              ...(input.before === undefined
                ? {}
                : { before: String(input.before) }),
              ...(input.after === undefined
                ? {}
                : { after: String(input.after) }),
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async output(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].output.$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async open(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].open.$post({
          param: { id: input.threadId },
          json: {
            ...(input.split === undefined ? {} : { split: input.split }),
            file: input.file,
          },
        }),
      );
    },
    async paneAction(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["pane-action"].$post({
          param: { id: input.threadId },
          json: { action: input.action },
        }),
      );
    },
    async pin(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].pin.$post({
          param: { id: input.threadId },
        }),
      );
    },
    async promptHistory(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["prompt-history"].$get(
          {
            param: { id: input.threadId },
            query: { limit: decimalQueryValue(input.limit) },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    queuedMessages,
    async reorderPinned(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["pin-order"].$patch({
          param: { id: input.threadId },
          json: {
            previousThreadId: input.previousThreadId,
            nextThreadId: input.nextThreadId,
          },
        }),
      );
    },
    async resolveMentions(input) {
      return transport.readJson(
        transport.api.v1.threads["resolve-mentions"].$post(
          { json: { threadIds: input.threadIds } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async search(input) {
      return transport.readJson(
        transport.api.v1.threads.search.$get(
          { query: searchQuery(input) },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async send(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].send.$post(
          { param: { id: input.threadId }, json: sendJson(input) },
          { headers: { [IDEMPOTENCY_KEY_HEADER]: createIdempotencyKey() } },
        ),
      );
    },
    async restoreEnvironment(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["restore-environment"].$post({
          param: { id: input.threadId },
        }),
      );
    },
    async retry(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].retry.$post({
          param: { id: input.threadId },
          json: retryJson(input),
        }),
      );
    },
    async spawn(input) {
      return transport.readJson(
        transport.api.v1.threads.$post({
          json: spawnJson(input),
        }),
      );
    },
    async stop(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].stop.$post({
          param: { id: input.threadId },
        }),
      );
    },
    async compact(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].compact.$post({
          param: { id: input.threadId },
        }),
      );
    },
    async clearContext(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].context.clear.$post({
          param: { id: input.threadId },
        }),
      );
    },
    async cancelPlan(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].plan.cancel.$post({
          param: { id: input.threadId },
        }),
      );
    },
    async clearGoal(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].goal.clear.$post({
          param: { id: input.threadId },
        }),
      );
    },
    tabs,
    experimental_backgroundTasks: backgroundTasks,
    experimental_mcpSignIn: mcpSignIn,
    experimental_environments: environments,
    async context(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].context.$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async experimental_headState(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["head-state"].$get(
          { param: { id: input.threadId } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    timeline,
    async timelineTurnSummaryDetails(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].timeline["turn-summary-details"].$get(
          {
            param: { id: input.threadId },
            query: {
              turnId: input.turnId,
              sourceSeqStart: decimalQueryValue(input.sourceSeqStart),
              sourceSeqEnd: decimalQueryValue(input.sourceSeqEnd),
              ...(input.beforeCursor === undefined
                ? {}
                : { beforeCursor: input.beforeCursor }),
              ...(input.deferContent === undefined
                ? {}
                : { deferContent: booleanQueryValue(input.deferContent) }),
              ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async storageFiles(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["thread-storage"].files.$get(
          {
            param: { id: input.threadId },
            query: {
              query: input.query,
              limit: decimalQueryValue(input.limit),
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async storageLocation(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["thread-storage"].location.$get(
          {
            param: { id: input.threadId },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async storagePaths(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"]["thread-storage"].paths.$get(
          {
            param: { id: input.threadId },
            query: {
              query: input.query,
              limit: decimalQueryValue(input.limit),
              includeFiles: booleanQueryValue(input.includeFiles),
              includeDirectories: booleanQueryValue(input.includeDirectories),
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async unarchive(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].unarchive.$post({
          param: { id: input.threadId },
        }),
      );
    },
    async unpin(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].unpin.$post({
          param: { id: input.threadId },
        }),
      );
    },
    async update(input) {
      return transport.readJson(
        transport.api.v1.threads[":id"].$patch({
          param: { id: input.threadId },
          json: updateJson(input),
        }),
      );
    },
    async wait(input) {
      const { target, timeoutMs } = validateThreadWaitArgs(input);
      const deadline = Date.now() + timeoutMs;
      if (target.kind === "status") {
        let thread = await getThread({
          signal: input.signal,
          threadId: input.threadId,
        });
        while (thread.status !== target.status) {
          const unreachable = isThreadWaitTargetUnreachable(
            thread.status,
            target,
          );
          const pendingRetry = unreachable
            ? findPendingRetry(
                await queuedMessages.list({
                  signal: input.signal,
                  threadId: input.threadId,
                }),
              )
            : null;
          if (unreachable && pendingRetry === null) {
            throw new ThreadWaitUnreachableError({
              currentStatus: thread.status,
              target,
              threadId: input.threadId,
            });
          }
          const remainingMs = deadline - Date.now();
          if (remainingMs <= 0) {
            throw new ThreadWaitTimeoutError({
              pendingRetry,
              target,
              threadId: input.threadId,
            });
          }
          thread = await waitForStatusChange({
            signal: input.signal,
            thread,
            waitMs: Math.ceil(Math.min(remainingMs, THREAD_WAIT_REQUEST_MS)),
          });
        }
        return {
          matched: true,
          target,
          thread,
          threadId: input.threadId,
        };
      }
      while (true) {
        const remainingMs = Math.max(0, deadline - Date.now());
        const waitMs = Math.floor(
          Math.min(remainingMs, THREAD_WAIT_REQUEST_MS),
        );
        const event = await events.wait({
          signal: input.signal,
          threadId: input.threadId,
          type: target.eventType,
          waitMs: String(waitMs),
        });
        if (event !== null) {
          return {
            event,
            matched: true,
            target,
            threadId: input.threadId,
          };
        }
        if (Date.now() >= deadline) {
          throw new ThreadWaitTimeoutError({
            pendingRetry: null,
            target,
            threadId: input.threadId,
          });
        }
      }
    },
  };
}
