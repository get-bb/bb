import type { ChatMessage, ChatState } from "./chat.ts";
import { resetAtOf } from "./chat-error.ts";
import type { PendingRequest, Resource } from "./thread.ts";

/** The kind of resource a tracked pull request is. */
export const PULL_REQUEST_KIND = "pull-request";
/** How many pull requests a thread's facts carry at most: the ones tracked last. */
export const FACTS_PULL_REQUESTS = 5;

/** A pull request a thread tracks, as a list shows it. Times are milliseconds since the epoch. */
export type PullRequestFact = {
  url: string;
  host: string;
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  checks?: "passing" | "failing" | "pending" | "none";
  review?: "approved" | "changes_requested" | "review_required" | null;
  updatedAt: number;
  mergedAt?: number | null;
  closedAt?: number | null;
  /** The branch it is from and the one it is to, once it has been read. */
  head?: string;
  base?: string;
  /** When the thread began to track it. */
  trackedAt?: number;
  /** Said only where a person linked it; absent, the agent's tools did. */
  trackedBy?: "user";
};
import { workplaceOf, type Workplace } from "./workplace.ts";

/**
 * What a list shows of a thread without opening it. The thread's actor works it out from the
 * thread as it stands and tells the directory whenever it changes.
 */
export type ThreadFacts = {
  /** The latest run: the id is the id (clientId if it has one, else id) of the user message that began it. */
  latestRun: {
    id: string;
    status: "running" | "completed" | "failed" | "interrupted";
    requestedAt: number;
    startedAt: number | null;
    endedAt: number | null;
  } | null;
  /** What it is waiting on a person for, if anything: the oldest pending request. */
  pending: {
    id: string;
    kind: "approval" | "question" | "secret" | "other";
    createdAt: number;
  } | null;
  /** When a person last wrote in it. */
  lastUserMessageAt: number | null;
  /** The latest thing said, for a preview line. Text cut to 240 characters. */
  latestMessage: {
    id: string;
    role: "user" | "assistant";
    text: string;
    at: number;
  } | null;
  /** How many messages wait in the queue, and whether the queue is held. */
  queued: number;
  queueHeld: boolean;
  /**
   * The last failure, if the latest run failed. `resetAt` is when a usage or rate limit is over
   * (milliseconds since the epoch), where the provider said.
   */
  lastError: { message: string; class?: string; resetAt?: number } | null;
  /**
   * The pull requests the thread tracks, in the order they were tracked, the last few of them.
   * Facts stored before there were any lack it, so what reads stored facts uses `?? []`.
   */
  pullRequests: PullRequestFact[];
  /**
   * Where the thread works, from its resources: see `workplaceOf`. Absent for a thread with no
   * machine, and where the facts were worked out without the resources.
   */
  workplace?: Workplace;
  /** A new title is being written by a model because someone asked for one, since when. */
  retitling?: { startedAt: number };
};

type Dict = Record<string, unknown>;
const dict = (value: unknown): Dict =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Dict)
    : {};
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const time = (value: unknown): number | null | undefined =>
  typeof value === "number" || value === null ? value : undefined;

/**
 * The tracked pull requests of a thread, from its list of resources: what the kind keeps in
 * `data` to find one again, and what it last read of it in `state`.
 */
export function pullRequestFacts(
  resources: readonly Resource[],
): PullRequestFact[] {
  return resources
    .flatMap((resource): PullRequestFact[] => {
      if (resource.kind !== PULL_REQUEST_KIND) return [];
      const data = dict(resource.data);
      const state = dict(resource.state);
      const { url, host, owner, repo } = data;
      if (typeof url !== "string" || typeof host !== "string") return [];
      if (typeof owner !== "string" || typeof repo !== "string") return [];
      if (typeof data.number !== "number") return [];
      const checks = text(
        dict(state.checks).state,
      ) as PullRequestFact["checks"];
      const mergedAt = time(state.mergedAt);
      const closedAt = time(state.closedAt);
      return [
        {
          url,
          host,
          owner,
          repo,
          number: data.number,
          title: text(state.title) ?? resource.title,
          state:
            state.state === "merged" || state.state === "closed"
              ? state.state
              : "open",
          draft: state.draft === true,
          ...(checks === undefined ? {} : { checks }),
          ...(state.review === undefined
            ? {}
            : {
                review: state.review as NonNullable<
                  PullRequestFact["review"]
                > | null,
              }),
          updatedAt:
            typeof state.updatedAt === "number"
              ? state.updatedAt
              : resource.addedAt,
          ...(mergedAt === undefined ? {} : { mergedAt }),
          ...(closedAt === undefined ? {} : { closedAt }),
          ...(text(state.head) === undefined
            ? {}
            : { head: text(state.head)! }),
          ...(text(state.base) === undefined
            ? {}
            : { base: text(state.base)! }),
          trackedAt: resource.addedAt,
          ...(data.linkedBy === "user" ? { trackedBy: "user" as const } : {}),
        },
      ];
    })
    .slice(-FACTS_PULL_REQUESTS);
}

/** The one a list shows: the last tracked that is still open, else the last. */
export const shownPullRequest = (
  all: readonly PullRequestFact[],
): PullRequestFact | null =>
  all.findLast((one) => one.state === "open") ?? all.at(-1) ?? null;

/**
 * When every pull request a thread tracks was merged or closed, if each was after `since` (the
 * last time a person wrote): the moment the last of them was. Null while one is open, when
 * there are none, or when one was over before the person last wrote.
 */
export function pullRequestsOverAt(
  all: readonly PullRequestFact[] | undefined,
  since: number,
): number | null {
  if (all === undefined || all.length === 0) return null;
  let last = 0;
  for (const one of all) {
    if (one.state === "open") return null;
    const at = one.mergedAt ?? one.closedAt ?? null;
    if (at === null || at <= since) return null;
    last = Math.max(last, at);
  }
  return last;
}

export const FACTS_PREVIEW_CHARS = 240;

const said = (message: ChatMessage) =>
  message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();

/** The id a message is known by outside the thread: the one its sender gave it, where it has one. */
export const messageKey = (message: ChatMessage) =>
  message.clientId ?? message.id;

/**
 * The facts of a thread, from what a client would draw of it. Pure, so the same thread gives
 * the same facts wherever they are worked out.
 */
export function threadFacts(
  state: Pick<ChatState, "messages" | "busy" | "queued"> & {
    requests: PendingRequest[];
    resources?: readonly Resource[];
    /**
     * The facts told before, which a chat that begins with a compaction's notice needs: what the
     * compaction summarized is no longer in it, and the run going on, or the last run, may have
     * begun there, as may the last message a person wrote.
     */
    before?: Pick<ThreadFacts, "latestRun" | "lastUserMessageAt">;
  },
): ThreadFacts {
  const { messages } = state;
  const first = messages[0]?.parts[0];
  const compacted = first?.type === "notice" && first.kind === "compaction";
  const before = compacted ? state.before : undefined;
  // A run begins with a message that was not a steer into one already going.
  const beganAt = messages.findLastIndex(
    (message) => message.role === "user" && message.intent !== "steer",
  );
  // Where the message that began it went into a compaction: the run as told before, whose
  // replies are what follows the notice. One that had ended before a compaction at rest is kept
  // as it was; one that was going on, or a thread at work again, is that run still. A thread at
  // work with nothing told before is at work from the notice.
  const carried =
    compacted && beganAt === -1 ? (before?.latestRun ?? null) : null;
  const notice = messages[0];
  const began =
    beganAt !== -1
      ? {
          id: messageKey(messages[beganAt]!),
          startedAt: messages[beganAt]!.createdAt ?? 0,
          requestedAt: messages[beganAt]!.queuedAt,
        }
      : carried !== null && (state.busy || carried.status === "running")
        ? {
            id: carried.id,
            startedAt: carried.startedAt ?? carried.requestedAt,
            requestedAt: carried.requestedAt,
          }
        : compacted && carried === null && state.busy && notice !== undefined
          ? {
              id: messageKey(notice),
              startedAt: notice.createdAt ?? 0,
              requestedAt: undefined,
            }
          : null;
  let latestRun: ThreadFacts["latestRun"] = began === null ? carried : null;
  let lastError: ThreadFacts["lastError"] = null;
  if (began !== null) {
    const reply = messages
      .slice(beganAt + 1)
      .findLast((message) => message.role === "assistant");
    const last = messages.at(-1)!;
    const status = state.busy
      ? "running"
      : reply?.status === "error"
        ? "failed"
        : // Stopped, or cut off before the model said anything.
          reply === undefined || reply.status === "aborted"
          ? "interrupted"
          : "completed";
    const { startedAt } = began;
    latestRun = {
      id: began.id,
      status,
      requestedAt: began.requestedAt ?? startedAt,
      startedAt,
      // The last thing in it, or the end of its reply where that is later: a reply that was
      // stopped ends at the stop, after a row written while it was going.
      endedAt: state.busy
        ? null
        : Math.max(
            last.endedAt ?? last.createdAt ?? startedAt,
            reply?.endedAt ?? 0,
          ),
    };
    if (status === "failed") {
      const resetAt = resetAtOf(
        reply?.error,
        reply?.endedAt ?? reply?.createdAt ?? startedAt,
      );
      lastError = {
        message: reply?.error ?? "",
        ...(reply?.errorClass === undefined ? {} : { class: reply.errorClass }),
        ...(resetAt === undefined ? {} : { resetAt }),
      };
    }
  }
  const request = state.requests.reduce<PendingRequest | undefined>(
    (oldest, one) =>
      oldest === undefined || one.createdAt < oldest.createdAt ? one : oldest,
    undefined,
  );
  const spoken = messages.findLast(
    (message) => message.role !== "notice" && said(message) !== "",
  );
  const ours = state.queued.filter((item) => item.mode === "followUp");
  const workplace =
    state.resources === undefined ? null : workplaceOf(state.resources);
  return {
    latestRun,
    pending:
      request === undefined
        ? null
        : {
            id: request.id,
            kind:
              request.kind === "approval" ||
              request.kind === "question" ||
              request.kind === "secret"
                ? request.kind
                : "other",
            createdAt: request.createdAt,
          },
    lastUserMessageAt:
      messages.findLast(
        (message) => message.role === "user" && message.author !== undefined,
      )?.createdAt ??
      before?.lastUserMessageAt ??
      null,
    latestMessage:
      spoken === undefined
        ? null
        : {
            id: messageKey(spoken),
            role: spoken.role as "user" | "assistant",
            text: said(spoken).slice(0, FACTS_PREVIEW_CHARS),
            at: spoken.endedAt ?? spoken.createdAt ?? 0,
          },
    queued: ours.length,
    queueHeld: ours.some((item) => item.held === true),
    lastError,
    pullRequests: pullRequestFacts(state.resources ?? []),
    ...(workplace === null ? {} : { workplace }),
  };
}
