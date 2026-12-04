// Where the page runs: in bb box's frame, reaching Do Code's backend as the signed-in member
// through the platform. Everything the page needs of the backend is one of its operations, by
// name, or one of its two topics: the member's (rows, presence,
// "ask again") and a thread's (what a thread's socket said, after a snapshot). So the host is
// those two doors and who is signed in, and nothing more. A frame's is `frameHost` (frame.ts);
// a test gives its own. The client imports nothing that runs from @do-code/server and no Node
// module (`test/portable.test.ts`).

/** The signed-in person, as the page knows them: the member the platform opened the frame for. */
export type SessionUser = {
  id: string;
  name: string;
  email: string;
  image?: string | null;
};

/** What a subscription is told: an event, events missed (read again), or its end. */
export type TopicHandlers = {
  event(event: unknown): void;
  /** Events were missed (the platform restarted, the frame was away): read the state again. */
  gone(): void;
  /** The subscription ended for good: access was taken away, or the topic is not there. */
  refused(error: Error): void;
};

/** How a call is made. */
export type CallOptions = {
  /**
   * Aborted when what made the call no longer wants its answer (the person left the thread it
   * is about): a call that waits to be sent is then never sent (index.ts, while the backend is
   * away), and rejects.
   */
  signal?: AbortSignal;
  /**
   * Sent so that it still leaves if the page goes now (the browser's `keepalive`): a command the
   * person made, and what the page keeps as it goes. A browser takes about 64 KB of such bodies
   * at once; one over that is sent once more without it (app-kit), which a page that is going
   * may not get out. A call whose connection breaks before its answer may so reach the backend
   * twice: commands made with it land once (calls.ts).
   */
  keepalive?: boolean;
};

export type PageHost = {
  /** Who is signed in: from the platform's `init`, so there is nothing to ask. */
  me: SessionUser;
  /**
   * An operation of Do Code's API, by name, as the member: its answer, a `CallError` with the
   * backend's or the platform's refusal, or an `Unreached` when the backend could not be reached.
   */
  call(op: string, input: unknown, options?: CallOptions): Promise<unknown>;
  /**
   * Whether the backend serves `op` here, as the platform said when the frame loaded. An
   * operation it does not serve is refused without asking (`NotServed`); the web app does not
   * offer what would call one. A host that does not say serves everything.
   */
  serves?(op: string): boolean;
  /**
   * Whether the backend is installed here at all: where it is not, nothing is served, and
   * nothing answers either. A host that does not say has it.
   */
  readonly installed?: boolean;
  /**
   * Subscribe to one of Do Code's topics with its key (`member` and the member's id, `thread`
   * and a thread's id). Resolves once subscribed, so a read made after it misses nothing, with
   * what ends it; rejects as `call` does.
   */
  subscribe(
    topic: "member" | "thread",
    key: string,
    handlers: TopicHandlers,
  ): Promise<() => void>;
  /**
   * Follow the person's computers in Machines (`app.bb.machines`'s `computers` topic, on their
   * own key): `changed` with a computer's id when what a page shows of it changed (its name,
   * who it is shared with, read-only, online), or it was removed or is no longer theirs to see;
   * `gone` when events were missed. Resolves once subscribed, with what ends it. A host that
   * cannot (Machines is not there) has none.
   */
  followComputers?(handlers: {
    changed(machine: string): void;
    gone(): void;
  }): Promise<() => void>;
  /**
   * Whether the platform runs Do Code's backend: `stopped` once it exits, `running` once calls
   * are routed to it again; told at once (`running` until told otherwise) and on each change.
   */
  onBackend?(listener: (state: "running" | "stopped") => void): () => void;
  /** How the frame's link to the platform stands, told at once and on each change. */
  onState?(
    listener: (
      state: "connecting" | "live" | "reconnecting" | "signed-out",
    ) => void,
  ): () => void;
};
