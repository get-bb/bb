import { contract, event, op, Type } from "@bb-box/agents-plugin";

/**
 * How a sub-thread is getting on, as the thread that started it knows it. `working` and
 * `waiting` (on a person, for an approval) are live; the rest are how it came to rest.
 */
export type SubThreadStatus =
  | "working"
  | "waiting"
  | "done"
  | "failed"
  | "stopped";

/** How a sub-thread's word reached its parent. */
export type SubThreadOutcome = "reported" | "failed" | "stopped";

/** A sub-thread, as the thread that started it lists it. */
export type SubThread = {
  /** The sub-thread's own thread id. */
  id: string;
  title: string;
  /** What it was last asked to do. */
  task: string;
  status: SubThreadStatus;
  startedAt: number;
  /** When it last came to rest. */
  endedAt: number | null;
  /** How many times it has reported back. */
  reports: number;
  /** Its entry on the parent's list of resources. */
  resourceId: string | null;
};

/** What a `subthreads.reported` row holds. */
export type SubThreadReport = {
  childId: string;
  title: string;
  outcome: SubThreadOutcome;
  /** The report, or why there is none. */
  text: string;
  /**
   * When it came to rest. A row has no time of its own in the transcript (it reads as old as
   * the message before it), and this is what says how long the sub-thread worked. Rows written
   * before this was kept have none.
   */
  at?: number;
};

const SubThreadShape = Type.Unsafe<SubThread>(Type.Any());

export const subthreads = contract("subthreads", {
  list: op({
    scope: "thread",
    thread: "read",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ subthreads: Type.Array(SubThreadShape) }),
    description:
      "The sub-threads a thread has started, oldest first, and how each is getting on",
    doors: { http: { method: "GET", path: "/subthreads/:threadId" } },
  }),
  stop: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    input: Type.Object({ threadId: Type.String(), childId: Type.String() }),
    output: SubThreadShape,
    description:
      "Stop a sub-thread's work. The thread itself is kept, with what it did.",
    doors: {
      http: { method: "POST", path: "/subthreads/:threadId/:childId/stop" },
    },
  }),
  /**
   * Told to the parent when a sub-thread of its began a run or came to rest. The parent looks at
   * the sub-thread itself, so calling this for nothing does no harm.
   */
  settled: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({ threadId: Type.String(), childId: Type.String() }),
    output: Type.Object({ ok: Type.Literal(true) }),
  }),
  /** A thread's sub-threads changed: one was started, or one's status moved. */
  changed: event(Type.Object({ threadId: Type.String() })),
  /**
   * A thread has more for a sub-thread to do. Only the host writes in a sub-thread, so the
   * message is carried by the workspace's copy of the plugin, which hears this and takes the
   * text with `take`. The event names the message only: events reach every open tab.
   */
  outbound: event(
    Type.Object({
      threadId: Type.String(),
      childId: Type.String(),
      messageId: Type.String(),
    }),
  ),
  /** Take a message that is waiting to be carried to a sub-thread. It is given out once. */
  take: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({ threadId: Type.String(), messageId: Type.String() }),
    output: Type.Object({ text: Type.Union([Type.String(), Type.Null()]) }),
  }),
});
