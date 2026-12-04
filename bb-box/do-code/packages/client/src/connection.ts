// The page's connection to Do Code: whether it holds the person's session with the gateway, and
// how it tries again when it does not. "Connecting" asks the gateway who is signed in
// (`/api/v1/session`, answered fresh); "connected" holds what the page follows for the person
// until the gateway is not reached, the browser goes offline, or the page lets go (a page
// hidden a while). The web app draws its "reconnecting", "offline" and "Can't reach the server"
// from this state. See DESIGN.md, "The seam".

export type NetworkStatus = "unknown" | "offline" | "online";

/**
 * `available`: not wanted (the page let go); `offline`: the browser says it is; `connecting`:
 * asking the gateway; `backoff`: waiting to try again; `connected`.
 */
export type ConnectionPhase =
  | "available"
  | "offline"
  | "connecting"
  | "backoff"
  | "connected";

/** Why the last try failed, in words a person may be shown. */
export type ConnectionFailure = {
  reason: "transport" | "timeout";
  message: string;
};

export type ConnectionState = {
  readonly desired: boolean;
  readonly network: NetworkStatus;
  readonly phase: ConnectionPhase;
  /** The try this is, from 1; counts failed tries since the last good connection. */
  readonly attempt: number;
  /** How many connections were made. */
  readonly generation: number;
  /** What the last try that never connected failed with; a connection that dropped says nothing. */
  readonly lastFailure: ConnectionFailure | null;
  /** When the next try is, in a backoff. */
  readonly retryAt: number | null;
};

/** What the connection holds while it is connected: let go by calling it. */
export type ConnectionLease = () => void;

export type ConnectionOptions = {
  /** What the page calls its server in words: "Do Code". */
  label: string;
  /**
   * One try: ask the gateway who is signed in and take hold of what the page follows for them.
   * Undefined (or a rejection): the gateway was not reached, or nobody is signed in.
   */
  open(): Promise<ConnectionLease | undefined>;
  /** What the browser says of its network now. */
  network(): NetworkStatus;
  /** Whether it is wanted from the start (a page hidden a while is not). Default yes. */
  desired?: boolean;
  random?: () => number;
  now?: () => number;
};

export type Connection = {
  state(): ConnectionState;
  subscribe(listener: (state: ConnectionState) => void): () => void;
  /** Want the connection, or let go of it for now. */
  setDesired(desired: boolean): void;
  /** Try again now, from the first wait. */
  retryNow(): void;
  /** The browser's network changed. */
  networkChanged(network: NetworkStatus): void;
  /** The person came back to the page, or the network's path changed: tries at once. */
  wakeup(): void;
  /** The gateway was not reached, the browser went offline or the page is going: the connection is down. */
  lost(): void;
  close(): void;
};

const RETRY_BASE_DELAY_MS = 1_000;
// A hosted service that is there: a page that failed a few tries (a restart after a deploy, a
// network that stuttered) waits fifteen seconds at most.
const RETRY_MAX_DELAY_MS = 15_000;
/** A try that has not answered in this long has failed. */
const SETUP_TIMEOUT_MS = 15_000;
/** A connection that lasted this long starts the next failures' waits from the first. */
const BACKOFF_RESET_AFTER_MS = 30_000;

/**
 * The wait before the next try after `failureCount` failures in a row (0 for the first): a
 * random point in the upper half of a ceiling that doubles from 2 seconds to 15, so pages that
 * lost the same server do not all come back in the same second. `random` is in [0, 1).
 */
export function retryDelayMs(failureCount: number, random: number): number {
  const ceiling = Math.min(
    RETRY_MAX_DELAY_MS,
    RETRY_BASE_DELAY_MS * 2 ** (failureCount + 1),
  );
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

type Signal =
  | { kind: "connect" }
  | { kind: "disconnect" }
  | { kind: "retry" }
  | { kind: "network"; network: NetworkStatus }
  | { kind: "wakeup" }
  | { kind: "close" };

type Outcome =
  | { kind: "interrupted"; established: boolean; stable: boolean }
  | {
      kind: "failure";
      established: boolean;
      stable: boolean;
      error: ConnectionFailure;
    };

export function createConnection(options: ConnectionOptions): Connection {
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  const label = options.label;
  let desired = options.desired ?? true;
  let network = options.network();
  let resetRetry = false;
  let closed = false;
  const listeners = new Set<(state: ConnectionState) => void>();

  const stateOf = (
    phase: ConnectionPhase,
    generation: number,
    attempt: number,
    lastFailure: ConnectionFailure | null,
    retryAt: number | null = null,
  ): ConnectionState => ({
    desired,
    network,
    phase,
    attempt,
    generation,
    lastFailure,
    retryAt,
  });
  let state: ConnectionState = !desired
    ? { ...stateOf("available", 0, 0, null), desired: false }
    : network === "offline"
      ? stateOf("offline", 0, 0, null)
      : stateOf("connecting", 0, 1, null);
  const set = (next: ConnectionState) => {
    state = next;
    for (const listener of [...listeners]) listener(next);
  };

  // Signals, taken one at a time: by whichever wait is in hand, else queued for the next.
  const queue: Signal[] = [];
  let handler: ((next: Signal) => void) | undefined;
  const signal = (next: Signal) =>
    handler === undefined ? void queue.push(next) : handler(next);
  /**
   * Wait until `done` is called: by `onSignal`, given each signal in turn (one it does not end
   * the wait with is taken all the same), or by what `start` sets going, which it stops again.
   */
  const until = <T>(
    onSignal: (next: Signal, done: (value: T) => void) => void,
    start: (done: (value: T) => void) => (() => void) | void = () => {},
  ): Promise<T> =>
    new Promise<T>((resolve) => {
      let finished = false;
      let stop: (() => void) | void;
      const done = (value: T) => {
        if (finished) return;
        finished = true;
        handler = undefined;
        stop?.();
        resolve(value);
      };
      stop = start(done);
      if (finished) stop?.();
      while (!finished && queue.length > 0) onSignal(queue.shift()!, done);
      if (!finished) handler = (next) => onSignal(next, done);
    });
  /** The next signal, or undefined when `ms` passes first. */
  const take = (ms?: number) =>
    until<Signal | undefined>(
      (next, done) => done(next),
      (done) => {
        if (ms === undefined) return;
        const timer = setTimeout(() => done(undefined), ms);
        return () => clearTimeout(timer);
      },
    );

  /** Told when the try or connection in hand is lost; set while there is one. */
  let onLost: (() => void) | undefined;

  /** One try, and the connection it made until it ends. */
  const attemptOnce = async (
    attempt: number,
    generation: number,
    lastFailure: ConnectionFailure | null,
  ): Promise<Outcome> => {
    set(stateOf("connecting", generation, attempt, lastFailure));
    let lease: ConnectionLease | undefined;
    let refusal: string | undefined;
    const opened = await until<
      "open" | "refused" | "lost" | "interrupted" | "timeout"
    >(
      (next, done) => {
        if (
          next.kind === "disconnect" ||
          next.kind === "retry" ||
          next.kind === "close"
        )
          done("interrupted");
        else if (next.kind === "network" && next.network === "offline")
          done("interrupted");
      },
      (done) => {
        let over = false;
        const timer = setTimeout(() => done("timeout"), SETUP_TIMEOUT_MS);
        onLost = () => done("lost");
        options.open().then(
          (held) => {
            // A try given up on lets go of what it took.
            if (over) return void held?.();
            lease = held;
            done(held === undefined ? "refused" : "open");
          },
          (error: unknown) => {
            // A try refused with words of its own (the backend is not there) says them.
            refusal =
              error instanceof Error && error.message !== ""
                ? error.message
                : undefined;
            done("refused");
          },
        );
        return () => {
          over = true;
          clearTimeout(timer);
          onLost = undefined;
        };
      },
    );
    if (opened !== "open" && lease !== undefined) {
      lease();
      lease = undefined;
    }
    if (opened === "interrupted")
      return { kind: "interrupted", established: false, stable: false };
    if (opened === "timeout") {
      return {
        kind: "failure",
        established: false,
        stable: false,
        error: {
          reason: "timeout",
          message: `${label} did not respond during connection setup.`,
        },
      };
    }
    if (lease === undefined) {
      return {
        kind: "failure",
        established: false,
        stable: false,
        error: {
          reason: "transport",
          message: refusal ?? `${label} did not answer.`,
        },
      };
    }
    if (!desired || network === "offline") {
      lease();
      return { kind: "interrupted", established: false, stable: false };
    }
    const connectedAt = now();
    set({ ...stateOf("connected", generation, attempt, null), desired: true });
    const ended = await until<"lost" | "disconnect">(
      (next, done) => {
        if (next.kind === "disconnect" || next.kind === "close")
          done("disconnect");
        // A connection that is up answers a retry: it starts no later failure's waits afresh.
        else if (next.kind === "retry") resetRetry = false;
      },
      (done) => {
        onLost = () => done("lost");
        return () => void (onLost = undefined);
      },
    );
    lease();
    const stable = now() - connectedAt >= BACKOFF_RESET_AFTER_MS;
    if (ended === "disconnect")
      return { kind: "interrupted", established: true, stable };
    return {
      kind: "failure",
      established: true,
      stable,
      error: { reason: "transport", message: `${label} disconnected.` },
    };
  };

  const run = async () => {
    let failureCount = 0;
    let generation = 0;
    let latestFailure: ConnectionFailure | null = null;
    while (!closed) {
      if (resetRetry) {
        resetRetry = false;
        failureCount = 0;
        latestFailure = null;
      }
      if (!desired) {
        failureCount = 0;
        latestFailure = null;
        set({ ...stateOf("available", generation, 0, null), desired: false });
        if ((await take())?.kind === "wakeup") failureCount = 0;
        continue;
      }
      if (network === "offline") {
        set(stateOf("offline", generation, failureCount + 1, latestFailure));
        if ((await take())?.kind === "wakeup") failureCount = 0;
        continue;
      }
      const attempt = failureCount + 1;
      const outcome = await attemptOnce(attempt, generation + 1, latestFailure);
      if (closed) return;
      if (outcome.established) {
        generation += 1;
        // A connection was made, so no earlier failure says how it stands; one that dropped is
        // no failure to connect either, until its replacement fails.
        latestFailure = null;
        if (outcome.stable) failureCount = 0;
      }
      if (outcome.kind === "interrupted") continue;
      if (!outcome.established) latestFailure = outcome.error;
      failureCount += 1;
      const delay = retryDelayMs(failureCount - 1, random());
      set(
        stateOf("backoff", generation, attempt, latestFailure, now() + delay),
      );
      // Any signal ends the wait; coming back to the page or a new network path also starts
      // the waits afresh.
      if ((await take(delay))?.kind === "wakeup") failureCount = 0;
    }
  };

  const connection: Connection = {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setDesired(next) {
      if (desired === next) return;
      desired = next;
      signal({ kind: next ? "connect" : "disconnect" });
    },
    retryNow() {
      resetRetry = true;
      signal({ kind: "retry" });
    },
    networkChanged(next) {
      if (network === next) return;
      network = next;
      signal({ kind: "network", network: next });
    },
    wakeup: () => signal({ kind: "wakeup" }),
    // Told a moment later, as a socket's close was: what the browser said in the same moment
    // (that it went offline) is heard first, by the connection that is still up.
    lost: () => queueMicrotask(() => onLost?.()),
    close() {
      if (closed) return;
      closed = true;
      onLost?.();
      signal({ kind: "close" });
    },
  };
  void run();
  return connection;
}

/** How the connection stands, as the page says it. */
export type ConnectionPresentation = {
  readonly phase:
    | "available"
    | "offline"
    | "connecting"
    | "reconnecting"
    | "connected";
  /** What the last failed try said, while the page is trying again. */
  readonly error: string | null;
};

export function presentConnection(
  state: ConnectionState,
): ConnectionPresentation {
  switch (state.phase) {
    case "available":
    case "offline":
    case "connected":
      return { phase: state.phase, error: null };
    case "connecting":
      return {
        phase:
          state.attempt <= 1 && state.lastFailure === null
            ? "connecting"
            : "reconnecting",
        error: state.lastFailure?.message ?? null,
      };
    case "backoff":
      return {
        phase: "reconnecting",
        error: state.lastFailure?.message ?? null,
      };
  }
}

/** What the threads' views make of it: nothing to read, reading, or read. */
export function connectionReadPhase(
  state: ConnectionState,
): "disconnected" | "synchronizing" | "ready" {
  return state.phase === "connecting"
    ? "synchronizing"
    : state.phase === "connected"
      ? "ready"
      : "disconnected";
}

/** The headline of what failed on the way to the server, or null when nothing did. */
export function connectionHeadline(
  state: ConnectionState,
  label: string,
): string | null {
  if (state.network === "offline" || state.phase === "offline")
    return "This device is offline";
  return state.lastFailure === null ? null : `${label} did not answer`;
}
