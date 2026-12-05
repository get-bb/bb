// The runs of a chat: a person's message that starts work begins one, and what follows it
// belongs to it until the next; a message that steered a run at work is part of that run; a
// reply nobody wrote a message for (a schedule, a sub-thread's word, a plugin's report that gave
// the agent a turn) begins a run of its own, opened by the rows that woke it. This is how a
// thread's view groups its timeline into turns (DESIGN.md, "Translating a thread").
import type {
  ChatMessage,
  ChatState,
  QueuedInput,
} from "@bb-box/agents-protocol";

export type ChatRun = {
  /** `run:<id of the message that began it>`. */
  id: string;
  /** The id of the message that began it (its sender's own id where it gave one). */
  userMessageId: string;
  requestedAt: number;
  startedAt?: number;
  /** The indexes of its messages in the chat, in order. */
  members: number[];
};

export type ChatRuns = {
  runs: ChatRun[];
  /** The run of each message, by its index. */
  runOf: (ChatRun | undefined)[];
  /** How each person's message joined: began a run, waited in the queue first, or steered one. */
  intents: ("turn_start" | "queued_turn" | "steer")[];
  /** Each message's time: its own, else the one before it's, else `createdAt`. */
  times: number[];
};

export const runIdOf = (messageId: string): string => `run:${messageId}`;
/** The id a person's message is known by: the one its sender gave, where it gave one. */
export const userMessageIdOf = (
  message: Pick<ChatMessage, "id" | "clientId">,
): string => message.clientId ?? message.id;

export function runsOf(
  state: Pick<ChatState, "messages" | "busy">,
  options: {
    /** The thread's own time: what a message with no time before it takes. */
    createdAt: number;
    /** The id a reply's run is named by (a live reply keeps the id it was first seen under). */
    idOf?: (messageId: string) => string;
  },
): ChatRuns {
  const messages = state.messages;
  const idOf = options.idOf ?? ((id: string) => id);
  const times: number[] = [];
  messages.forEach((message, index) => {
    times.push(message.createdAt ?? times[index - 1] ?? options.createdAt);
  });
  const runs: ChatRun[] = [];
  const runOf: (ChatRun | undefined)[] = [];
  const intents: ChatRuns["intents"] = [];
  let current: ChatRun | undefined;
  const isOpen = (run: ChatRun): boolean => {
    const last = run.members
      .map((index) => messages[index]!)
      .findLast((message) => message.role === "assistant");
    if (last === undefined) return state.busy;
    if (last.status === "streaming") return true;
    // An answer that ends on a tool call is a run in the middle of its tool round.
    return (
      last.status === "done" &&
      last.parts[last.parts.length - 1]?.type === "tool"
    );
  };
  messages.forEach((message, index) => {
    if (message.role === "user") {
      const intent =
        message.intent ??
        (current !== undefined && isOpen(current) ? "steer" : "start");
      const begins = intent !== "steer" || current === undefined;
      if (begins) {
        const id = userMessageIdOf(message);
        // A message that waited in the queue was asked for when it was put there.
        current = {
          id: runIdOf(id),
          userMessageId: id,
          requestedAt: Math.min(
            message.queuedAt ?? times[index]!,
            times[index]!,
          ),
          startedAt: times[index]!,
          members: [],
        };
        runs.push(current);
      }
      intents[index] = !begins
        ? "steer"
        : intent === "queued"
          ? "queued_turn"
          : "turn_start";
    } else if (
      message.role === "assistant" &&
      (current === undefined || message.wake === true)
    ) {
      // Work nobody wrote a message for: still a run, so that the thread can read as working.
      // `userMessageId` then names a message that does not exist. A wake is that too, on a
      // thread that has runs: left in the run before it, its reply would be that run's last,
      // and the answer to what was asked would be folded away behind it.
      const id = idOf(message.id);
      // The rows written just before it are what woke it, so they open its run.
      let from = index;
      while (
        current !== undefined &&
        from > 0 &&
        messages[from - 1]!.role === "notice" &&
        messages[from - 1]!.parts.some((part) => part.type === "row")
      )
        from--;
      const before = current;
      current = {
        id: runIdOf(id),
        userMessageId: id,
        requestedAt: times[from]!,
        members: [],
      };
      runs.push(current);
      for (let row = from; row < index; row++) {
        before?.members.splice(before.members.indexOf(row), 1);
        current.members.push(row);
        runOf[row] = current;
      }
    }
    current?.members.push(index);
    runOf[index] = current;
  });
  return { runs, runOf, intents, times };
}

/** How a run stands: Agents' runs are tried once, so these are all the states one has. */
export type ThreadRunStatus =
  | "queued"
  | "cancelled"
  | "running"
  | "failed"
  | "interrupted"
  | "completed";

export type ThreadRun = ChatRun & {
  status: ThreadRunStatus;
  /** A run that has not begun: the message waiting in the queue it stands for. */
  queued?: QueuedInput;
  /** A queued run's place in the queue, from one. */
  position?: number;
  /** When it ended: the latest of its reply's end and its messages' times. Undefined while at work or queued. */
  endedAt?: number;
};

export type ThreadRuns = Omit<ChatRuns, "runs" | "runOf"> & {
  /** The chat's runs, then the queued ones, then the ones taken out of the queue undelivered. */
  runs: ThreadRun[];
  /** The run of each message, by its index, saying how it stands. */
  runOf: (ThreadRun | undefined)[];
  /** How many of `runs` are the chat's own (`runsOf`). */
  transcriptRuns: number;
  /**
   * Steers the run at work has not taken in yet: said as messages of that run, not as runs of
   * their own (the person sent them into it).
   */
  pendingSteers: QueuedInput[];
  /** The ids of the person's messages the timeline says: the chat's, and those steers. */
  said: Set<string>;
};

/** Queued messages the page saw, and which of them it showed as waiting (the page's memory). */
export type SeenQueue = {
  queued: Iterable<QueuedInput>;
  shown: ReadonlySet<string>;
};

/**
 * A thread's runs as its views draw them: the chat's (`runsOf`), each with how it stands, then a
 * run for each message waiting in the queue, then one for each the page showed waiting that left
 * the queue without being delivered (it reads as cancelled, so nothing drawn is ever taken away).
 */
export function threadRunsOf(
  state: Pick<ChatState, "messages" | "busy" | "queued">,
  options: {
    createdAt: number;
    idOf?: (messageId: string) => string;
    seen?: SeenQueue;
  },
): ThreadRuns {
  const chatRuns = runsOf(state, options);
  const messages = state.messages;
  const { times } = chatRuns;
  const transcriptRuns = chatRuns.runs.length;
  const lastTime = times[times.length - 1] ?? options.createdAt;
  const runs: ThreadRun[] = chatRuns.runs.map((run, index) => {
    const members = run.members.map((member) => messages[member]!);
    const lastAssistant = members.findLast(
      (message) => message.role === "assistant",
    );
    const failedNotice = members.some(
      (message) =>
        message.role === "notice" &&
        message.parts.some(
          (part) => part.type === "notice" && part.kind === "error",
        ),
    );
    const active = index === transcriptRuns - 1 && state.busy;
    const status: ThreadRunStatus = active
      ? "running"
      : lastAssistant?.status === "error" ||
          (failedNotice && lastAssistant?.status !== "aborted")
        ? "failed"
        : lastAssistant?.status === "aborted" ||
            lastAssistant?.status === "streaming"
          ? "interrupted"
          : "completed";
    const lastMember = run.members[run.members.length - 1];
    const endedAt = active
      ? undefined
      : Math.max(
          lastAssistant?.endedAt ?? 0,
          lastMember === undefined ? 0 : times[lastMember]!,
          run.requestedAt,
        );
    // The same object `runOf` holds, so that a message's run says how it stands.
    return Object.assign(run, {
      status,
      ...(endedAt === undefined ? {} : { endedAt }),
    });
  });
  // Queued inputs are runs too. One that is already in the chat has been delivered and is not
  // queued twice; one that left the queue without being delivered is kept as cancelled.
  const known = new Set(runs.map((run) => run.id));
  // A steer waits in the backend's queue until the run at work reaches its next step. To the
  // views it is said already: a message of that run, not a queued run. It is left out of
  // `known`, so a queued run the page showed before it was made a steer reads as cancelled.
  const steered =
    state.busy && transcriptRuns > 0 ? runs[transcriptRuns - 1] : undefined;
  const inTranscript = new Set(
    messages.filter((message) => message.role === "user").map(userMessageIdOf),
  );
  const seen = [...(options.seen?.queued ?? [])];
  // One that has left the queue and is not in the chat yet is on its way there: it stays said,
  // so that nothing is taken away between the two events.
  const leaving = seen.filter(
    (queued) => !state.queued.some((other) => other.id === queued.id),
  );
  const pendingSteers =
    steered === undefined
      ? []
      : [...state.queued, ...leaving].filter(
          (queued) =>
            queued.mode === "steer" &&
            !known.has(runIdOf(queued.id)) &&
            !inTranscript.has(queued.id),
        );
  const said = new Set([
    ...pendingSteers.map((queued) => queued.id),
    ...inTranscript,
  ]);
  state.queued.forEach((queued, index) => {
    if (known.has(runIdOf(queued.id)) || pendingSteers.includes(queued)) return;
    known.add(runIdOf(queued.id));
    runs.push({
      id: runIdOf(queued.id),
      userMessageId: queued.id,
      requestedAt: queued.createdAt || lastTime,
      members: [],
      status: "queued",
      queued,
      position: (queued.position ?? index) + 1,
    });
  });
  for (const queued of seen) {
    // A steer sent straight to the run at work was never a queued run, so it leaves none behind.
    if (known.has(runIdOf(queued.id)) || !options.seen!.shown.has(queued.id))
      continue;
    const requestedAt = queued.createdAt || lastTime;
    runs.push({
      id: runIdOf(queued.id),
      userMessageId: queued.id,
      requestedAt,
      members: [],
      status: "cancelled",
      queued,
      endedAt: requestedAt,
    });
  }
  // `runOf` holds the chat's runs, each given its status above.
  return {
    ...chatRuns,
    runOf: chatRuns.runOf as (ThreadRun | undefined)[],
    runs,
    transcriptRuns,
    pendingSteers,
    said,
  };
}
