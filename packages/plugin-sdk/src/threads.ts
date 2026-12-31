import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { Plain } from "./internal/preview-names.js";

type Api = PluginBbSdk["threads"];
type Input<F> = F extends (arg: infer A) => unknown ? NonNullable<A> : never;
type Options<K extends keyof Api> = Omit<Input<Api[K]>, "threadId">;
type Action<K extends keyof Api> = Api[K] extends (...args: never[]) => infer R
  ? (threadId: string, options?: Options<K>) => R
  : never;
type Messages = Api["queuedMessages"];
type V1Timeline = Awaited<ReturnType<Api["timeline"]>>;
type V1Preview = {
  experimental_fullOutputAvailability: string;
  totalChars: number;
};
type RowField<T> = [NonNullable<T>] extends [V1Preview]
  ? Plain<Pick<NonNullable<T>, keyof V1Preview>> | Extract<T, undefined>
  : NonNullable<T> extends readonly { kind: string }[]
    ? TimelineRow<NonNullable<T>[number]>[] | Extract<T, null | undefined>
    : T;
/** A row of the timeline, also inside another row. */
export type TimelineRow<Row = V1Rows[number]> = Row extends unknown
  ? { [K in keyof Row]: RowField<Row[K]> }
  : never;
type V1Rows = Extract<V1Timeline, { rows: unknown }>["rows"];
type Rows<T> =
  NonNullable<T> extends V1Rows
    ? TimelineRow[] | Extract<T, null | undefined>
    : T;
type Around = "delta" | "fields" | "timelinePage";
type WithRows<T> = T extends object
  ? { [K in keyof T]: K extends Around ? WithRows<T[K]> : Rows<T[K]> }
  : T;
type Timeline = WithRows<V1Timeline>;
export type RetryOptions = Omit<Parameters<Api["retry"]>[0], "threadId">;
export type QueueRow = Awaited<ReturnType<Api["queue"]["list"]>>[number];
export type QueueTarget = Pick<QueueRow, "threadId" | "id">;
export type QueueSendMode = Parameters<Messages["send"]>[0]["mode"];

export type ThreadQueue = ThreadOperations["queue"] & {
  /** Schedule another dispatch pass when a wait condition changes. Does not await the pass. */
  recheck(): Promise<void>;
  /** Filter by thread or wait holder. Omit filters to list the workspace queue. */
  list: Api["queue"]["list"];
  /** Send a queued row now. The default mode is auto. */
  send(row: QueueTarget, mode?: QueueSendMode): ReturnType<Messages["send"]>;
  /** Remove a pending row without sending it. */
  cancel(row: QueueTarget): ReturnType<Messages["delete"]>;
};

export type ThreadInput = string | Input<Api["send"]>["input"];
export type SendOptions = Omit<
  Options<"send">,
  "input" | "mode" | "originPluginId"
> & {
  mode?: Options<"send">["mode"];
};
type MessageOptions<K extends keyof Messages> = Omit<
  Input<Messages[K]>,
  "threadId" | "queuedMessageId"
>;
type Interaction = Api["interactions"];
type Events = Api["events"];
type EventRow = Awaited<ReturnType<Events["list"]>>[number];
type Read = { signal?: AbortSignal };

export interface ThreadOperations {
  get: Action<"get">;
  update(threadId: string, patch: Options<"update">): ReturnType<Api["update"]>;
  fork(
    threadId: string,
    options?: Omit<Input<Api["fork"]>, "sourceThreadId" | "originPluginId">,
  ): Promise<CreatedThread>;
  delete(
    threadId: string,
    options: Options<"delete">,
  ): ReturnType<Api["delete"]>;
  /** Text becomes a single text part. The default dispatch mode is auto. */
  send(
    threadId: string,
    input: ThreadInput,
    options?: SendOptions,
  ): ReturnType<Api["send"]>;
  stop: Action<"stop">;
  /** Retry the latest failed turn. Pass turnRequestId to guard against a newer turn. */
  retry(threadId: string, options?: RetryOptions): ReturnType<Api["retry"]>;
  /** Wait for idle by default, one status or one event. */
  wait(
    threadId: string,
    options?: Omit<Options<"wait">, "status" | "event"> &
      (
        | { status?: Options<"wait">["status"]; event?: never }
        | { event: string; status?: never }
      ),
  ): ReturnType<Api["wait"]>;
  output(threadId: string, options?: Read): Promise<string | null>;
  archive: Action<"archive">;
  unarchive: Action<"unarchive">;
  pin: Action<"pin">;
  unpin: Action<"unpin">;
  reorderPinned(
    threadId: string,
    options: Options<"reorderPinned">,
  ): ReturnType<Api["reorderPinned"]>;
  markRead: Action<"markRead">;
  markUnread: Action<"markUnread">;
  compact: Action<"compact">;
  clearContext: Action<"clearContext">;
  clearGoal: Action<"clearGoal">;
  cancelPlan: Action<"cancelPlan">;
  context: Action<"context">;
  headState: Action<"experimental_headState">;
  regenerateTitle: Action<"experimental_regenerateTitle">;
  export: Action<"experimental_export">;
  defaultExecutionOptions: Action<"defaultExecutionOptions">;
  promptHistory: Action<"promptHistory">;
  readonly messages: {
    get(
      threadId: string,
      seq: number,
      options?: Omit<Options<"message">, "seq">,
    ): ReturnType<Api["message"]>;
    edit(
      threadId: string,
      operationId: string,
      input: ThreadInput,
      options?: Omit<Options<"editMessage">, "input" | "operationId">,
    ): ReturnType<Api["editMessage"]>;
  };
  readonly metadata: {
    get: Action<"getPluginMetadata">;
    update(
      threadId: string,
      patch: Options<"updatePluginMetadata">,
    ): ReturnType<Api["updatePluginMetadata"]>;
  };
  readonly queue: {
    list(threadId: string, options?: Read): ReturnType<Messages["list"]>;
    add(
      threadId: string,
      input: ThreadInput,
      options?: Omit<MessageOptions<"create">, "input">,
    ): ReturnType<Messages["create"]>;
    update(
      threadId: string,
      id: string,
      patch: MessageOptions<"update">,
    ): ReturnType<Messages["update"]>;
    send(
      threadId: string,
      id: string,
      mode?: QueueSendMode,
    ): ReturnType<Messages["send"]>;
    cancel(threadId: string, id: string): ReturnType<Messages["delete"]>;
    holdForEdit(
      threadId: string,
      id: string,
    ): ReturnType<Messages["experimental_holdForEdit"]>;
    releaseEditHold(
      threadId: string,
      id: string,
    ): ReturnType<Messages["experimental_releaseEditHold"]>;
    reorder(
      threadId: string,
      id: string,
      options: MessageOptions<"reorder">,
    ): ReturnType<Messages["reorder"]>;
    setGroupBoundary(
      threadId: string,
      options: Omit<Input<Messages["setGroupBoundary"]>, "threadId">,
    ): ReturnType<Messages["setGroupBoundary"]>;
  };
  readonly interactions: {
    list(threadId: string, options?: Read): ReturnType<Interaction["list"]>;
    get(
      threadId: string,
      id: string,
      options?: Read,
    ): ReturnType<Interaction["get"]>;
    respond(
      threadId: string,
      id: string,
      value: Input<Interaction["respond"]>["value"],
    ): ReturnType<Interaction["respond"]>;
    resolve(
      threadId: string,
      id: string,
      resolution: Input<Interaction["resolve"]>["resolution"],
    ): ReturnType<Interaction["resolve"]>;
    cancel(threadId: string, id: string): ReturnType<Interaction["cancel"]>;
  };
  readonly events: {
    list(
      threadId: string,
      options?: Omit<Input<Events["list"]>, "threadId">,
    ): ReturnType<Events["list"]>;
    wait(
      threadId: string,
      type: string,
      options?: Read & { afterSeq?: number; waitMs?: number },
    ): ReturnType<Events["wait"]>;
    /** Replay in sequence order, then follow appends until cancelled. Resume after the last processed seq. */
    follow(
      threadId: string,
      options?: Read & { afterSeq?: number },
    ): AsyncIterable<EventRow>;
  };
  readonly timeline: {
    list: {
      (
        id: string,
        options?: Options<"timeline"> & { afterTag?: undefined },
      ): Promise<Exclude<Timeline, { delta: unknown }>>;
      (id: string, options: Options<"timeline">): Promise<Timeline>;
    };
    outline: Action<"conversationOutline">;
    turnSummary(
      threadId: string,
      options: Options<"timelineTurnSummaryDetails">,
    ): Promise<
      WithRows<Awaited<ReturnType<Api["timelineTurnSummaryDetails"]>>>
    >;
  };
  readonly storage: {
    location: Action<"storageLocation">;
    files: Action<"storageFiles">;
    paths(
      threadId: string,
      options: Options<"storagePaths">,
    ): ReturnType<Api["storagePaths"]>;
  };
  readonly tasks: {
    list(
      threadId: string,
      options?: Read,
    ): ReturnType<Api["experimental_backgroundTasks"]["list"]>;
    stop(
      threadId: string,
      itemId: string,
    ): ReturnType<Api["experimental_backgroundTasks"]["stop"]>;
  };
  readonly environments: {
    list(
      threadId: string,
      options?: Read,
    ): ReturnType<Api["experimental_environments"]["list"]>;
    attach(
      threadId: string,
      environmentId: string,
    ): ReturnType<Api["experimental_environments"]["attach"]>;
    detach(
      threadId: string,
      environmentId: string,
    ): ReturnType<Api["experimental_environments"]["detach"]>;
    restore: Action<"restoreEnvironment">;
  };
  readonly relationships: {
    childSummary: Action<"childSummary">;
    ancestors(
      threadId: string,
      options?: Read,
    ): ReturnType<Api["experimental_listAncestors"]>;
    descendants(
      threadId: string,
      options?: Omit<Options<"experimental_listDescendants">, "threadIds">,
    ): ReturnType<Api["experimental_listDescendants"]>;
  };
}

export interface CreatedThread {
  readonly id: string;
  /** Creation response; never refreshed. Use threads.get(id) for current state. */
  readonly initial: Awaited<ReturnType<Api["spawn"]>>;
}

export interface Threads extends Omit<
  ThreadOperations,
  "metadata" | "queue" | "relationships"
> {
  onChange(
    listener: (
      event: import("./resources.js").ChangeEvent<"thread:changed">,
    ) => void,
    options?: { threadId?: string; signal?: AbortSignal },
  ): () => void;
  spawn(options: Input<Api["spawn"]>): Promise<CreatedThread>;
  list: Api["list"];
  listRunning: Api["listRunning"];
  count: Api["count"];
  search(
    query: string,
    options?: Omit<Options<"search">, "query">,
  ): ReturnType<Api["search"]>;
  resolveMentions: Api["resolveMentions"];
  import: Api["experimental_import"];
  readonly metadata: ThreadOperations["metadata"] & {
    list: Api["experimental_listPluginMetadata"];
  };
  readonly relationships: ThreadOperations["relationships"] & {
    ancestors: Api["experimental_listAncestors"];
    descendants: Api["experimental_listDescendants"];
    cascade: Api["experimental_listCascade"];
  };
  readonly queue: ThreadQueue;
}
