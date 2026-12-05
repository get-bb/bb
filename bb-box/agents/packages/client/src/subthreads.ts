// The sub-threads a thread started (the `subthreads` plugin starts a child thread from a call of
// the `subthread` tool), read from the thread's own transcript; and how a sub-thread itself is
// getting on, read from its own state. See DESIGN.md, "Translating a thread".
import type { ThreadState } from "@bb-box/agents-protocol";

/** The tool that starts one (`plugins/subthreads`), and the row its word comes back as. */
export const SUBTHREAD_TOOL = "subthread";
const REPORTED = "subthreads.reported";

type Status = "running" | "waiting" | "completed" | "failed" | "cancelled";
/** How a sub-thread's word reached its parent (the row's `outcome`), as a status. */
const OUTCOME: Record<string, Status> = {
  reported: "completed",
  failed: "failed",
  stopped: "cancelled",
};

export type SubagentFacts = {
  childId: string;
  title: string;
  /** What it was asked to do. */
  prompt: string;
  /** The `provider/model` it runs on, as the call that started it said; null where it did not. */
  model: string | null;
  status: Status;
  /** Its last word to the parent, once it has come to rest: its report, or why there is none. */
  result: string | null;
  completedAt: number | null;
  /**
   * When the transcript last said something of it. The client drops an update that is older
   * than what it holds, and a row's time can be before the call's own (a row without a time
   * takes the message's before it), so this only ever moves forward.
   */
  at: number;
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const str = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/**
 * The sub-threads a thread started, by the tool call that started each. How one is getting on
 * is read from the transcript, which is the same live, after a reload and in every window: it
 * works from the call that started it or last gave it more to do, until the row its word
 * became, which says how it came to rest and is its result. While it works, a request of its
 * own that is listed on this thread means it waits on a person. A call that started nothing
 * (it was refused) is not here, and stays a tool row.
 */
export function subagentsOf(state: ThreadState): Map<string, SubagentFacts> {
  const found = new Map<string, SubagentFacts>();
  const byChild = new Map<string, SubagentFacts>();
  // The starts first: a sub-thread that is quick has reported before the call that started it
  // has returned, and its row can then stand before the call in what a live thread holds.
  for (const message of state.messages) {
    for (const part of message.parts) {
      if (
        part.type !== "tool" ||
        part.name !== SUBTHREAD_TOOL ||
        part.status !== "done"
      )
        continue;
      const args = record(part.args);
      if (args.action !== "start") continue;
      const details = record(part.details);
      const childId =
        str(details.childId) ??
        /^Started sub-thread (\S+),/.exec(part.output ?? "")?.[1];
      if (childId === undefined) continue;
      const facts: SubagentFacts = {
        childId,
        title: str(details.title) ?? str(args.title) ?? "Sub-thread",
        prompt: str(args.task) ?? "",
        model: str(details.model) ?? null,
        status: "running",
        result: null,
        completedAt: null,
        at: whenOf(part, message),
      };
      found.set(part.toolCallId, facts);
      byChild.set(childId, facts);
    }
  }
  for (const message of state.messages) {
    for (const part of message.parts) {
      if (part.type === "row" && part.kind === REPORTED) {
        const data = record(part.data);
        const facts = byChild.get(str(data.childId) ?? "");
        if (facts === undefined) continue;
        const text = str(data.text) ?? "";
        facts.status = OUTCOME[str(data.outcome) ?? ""] ?? "completed";
        facts.result = text === "" ? null : text;
        // The row says when; one written before it did reads as old as the message before it.
        facts.at = Math.max(
          facts.at,
          typeof data.at === "number" ? data.at : (message.createdAt ?? 0),
        );
        facts.completedAt = facts.at;
        continue;
      }
      if (
        part.type !== "tool" ||
        part.name !== SUBTHREAD_TOOL ||
        part.status !== "done"
      )
        continue;
      const args = record(part.args);
      if (args.action === "message") {
        // More to do: it is at work again, and its last word is no longer its result.
        const facts = byChild.get(str(args.id) ?? "");
        if (facts !== undefined)
          Object.assign(facts, {
            status: "running",
            result: null,
            completedAt: null,
            at: Math.max(facts.at, whenOf(part, message)),
          });
      }
    }
  }
  for (const request of state.requests) {
    const facts = byChild.get(request.threadId ?? "");
    if (facts !== undefined && facts.status === "running")
      facts.status = "waiting";
  }
  return found;
}

const whenOf = (
  part: { startedAt?: number; endedAt?: number },
  message: { createdAt?: number },
): number => part.endedAt ?? part.startedAt ?? message.createdAt ?? 0;

/** How a sub-thread's own work stands: what a parent's card and the child's bar say of it. */
export type SubthreadWork = {
  status:
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "interrupted"
    | "failed";
  /** When it was first asked to work: its first message, else when it was made. */
  startedAt: number;
  /** When it came to rest; undefined while it works. */
  endedAt?: number;
};

/**
 * How a sub-thread is getting on, from its own state: at work while it is busy or writing,
 * waiting while it waits on a person, else as its last reply ended. Nothing for a thread that is
 * nobody's child.
 */
export function subthreadWorkOf(
  state: Pick<ThreadState, "messages" | "busy" | "status">,
  thread: { parentId: string | null; createdAt: number; updatedAt: number },
): SubthreadWork | undefined {
  if (thread.parentId === null) return undefined;
  const last = state.messages.findLast(
    (message) => message.role === "assistant",
  );
  const status: SubthreadWork["status"] =
    state.busy || state.status === "working" || last?.status === "streaming"
      ? "running"
      : state.status === "waiting"
        ? "waiting"
        : last === undefined
          ? "pending"
          : last.status === "aborted"
            ? "interrupted"
            : last.status === "error"
              ? "failed"
              : "completed";
  const live =
    status === "running" || status === "waiting" || status === "pending";
  return {
    status,
    startedAt: state.messages[0]?.createdAt ?? thread.createdAt,
    ...(live
      ? {}
      : { endedAt: last?.endedAt ?? last?.createdAt ?? thread.updatedAt }),
  };
}
