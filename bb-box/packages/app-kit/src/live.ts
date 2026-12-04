/**
 * One event connection to the platform and the subscriptions it carries (docs/protocol/3-live.md),
 * shared by a frame (frontend.ts, with the frame token) and a backend following topics as itself
 * (backend.ts, with its `BB_APP_TOKEN`). It reconnects, resumes from the last position, reads
 * again on `PositionGone` or a backend's new start (`onGone`), and follows each backend's state.
 */

export class BbError extends Error {
  override readonly name: string;
  readonly status: number;
  readonly from: "platform" | "app";
  constructor(
    name: string,
    message: string,
    status: number,
    from: "platform" | "app",
  ) {
    super(message);
    this.name = name;
    this.status = status;
    this.from = from;
  }
}

/** The `BbError` a refusal from the platform (or an app's declared error) says. */
export const failure = async (response: Response) => {
  const body = (await response.json().catch(() => undefined)) as
    | { error?: { name?: unknown; message?: unknown; from?: unknown } }
    | undefined;
  const error = body?.error ?? {};
  return new BbError(
    String(error.name ?? "Failed"),
    String(error.message ?? "Something went wrong."),
    response.status,
    error.from === "app" ? "app" : "platform",
  );
};

/** Whether the backend that serves an API is running (`Client.onBackend`). */
export type BackendState = "running" | "stopped";

/** The state of the link to the platform (a frame's `onState`). */
export type ConnectionState =
  | "connecting"
  | "live"
  | "reconnecting"
  | "signed-out";

interface Subscription {
  readonly address: string;
  readonly handler: (event: unknown) => void;
  readonly onGone: (() => void) | undefined;
  readonly onRefused: ((error: BbError) => void) | undefined;
  /** The last position seen, to resume from after a reconnect. */
  position: string | undefined;
  /** Once the platform has had it: resumed on every new connection from then on. */
  established: boolean;
  /**
   * Set by `PositionGone`: what happened since the last position is lost, so the frontend must
   * read again. Kept across failed attempts; cleared only once a subscribe has succeeded and
   * `onGone` has been called.
   */
  mustRead: boolean;
  /** Events held back while subscribing again after `PositionGone`, delivered after `onGone`. */
  held: unknown[] | undefined;
  /** Failed attempts to make it again in a row, for its own wait before the next. */
  failures: number;
  /** The next attempt on the same connection, while one is waiting. */
  retry: ReturnType<typeof setTimeout> | undefined;
}

/** What an attempt to subscribe gives when there is nothing more for it to do. */
const done = Symbol("done");

/**
 * The wait before the next attempt to open the event connection, or to make a subscription
 * again: 1 s, then 2 s, then 3 s each time. Short, so that a frame hears again within a few
 * seconds of the platform coming back; and a call that reaches the platform meanwhile cuts the
 * connection's wait short (`heard`).
 */
export const retryMs = (attempt: number) =>
  Math.min(1000 * 2 ** attempt, 3_000);

/** Runs an app's callback; what it throws is logged, and the connection carries on. */
export const run = (callback: () => void) => {
  try {
    callback();
  } catch (error) {
    console.error(error);
  }
};

/**
 * Whether the platform refuses a subscription for good (a missing permission, a topic that is
 * not there), rather than for now (signed out, a lost connection, a backend restarting).
 */
const refusedForGood = (error: unknown): error is BbError =>
  error instanceof BbError &&
  error.status >= 400 &&
  error.status < 500 &&
  ![401, 408, 410, 429].includes(error.status) &&
  error.name !== "UnknownConnection";

/**
 * A frame's (or a backend's) one event connection, opened when a subscription needs it. One loop
 * opens it, and opens it again whenever it ends, waiting longer after each failed attempt, for
 * as long as there is a subscription; it stops when the person is signed out (for a backend:
 * when its `BB_APP_TOKEN` is refused, as its start is over). `authorized` makes a request to the
 * platform with the token, `url` a path from `/api`; `newToken` answers undefined once signed out.
 */
export const events = (
  workspace: string,
  authorized: (url: string, init?: RequestInit) => Promise<Response>,
  newToken: () => Promise<string | undefined>,
  setState: (state: ConnectionState) => void,
) => {
  const subscriptions = new Map<string, Subscription>();
  const base = `/api/w/${encodeURIComponent(workspace)}`;
  let signedOut = false;
  /** The open connection's id, once its `open` event has arrived. */
  let current: string | undefined;
  /** Ends the current attempt, so that the loop opens a new connection. */
  let cut: (() => void) | undefined;
  /** Who waits for the next connection to open. */
  let waiting: Array<{
    resolve: (id: string) => void;
    reject: (error: unknown) => void;
  }> = [];
  let running = false;
  /** Cuts the wait before the next attempt short. */
  let wake: (() => void) | undefined;
  /** With no subscription left and nobody waiting, the connection is ended: nothing needs it. */
  const unneeded = () => {
    if (subscriptions.size === 0 && waiting.length === 0) {
      cut?.();
      wake?.();
    }
  };
  /** What the platform last said of the backend serving each API, and the start it named. */
  const backends = new Map<
    string,
    { state: BackendState; start: string | undefined }
  >();
  const backendListeners = new Map<
    string,
    Set<(state: BackendState) => void>
  >();
  /** The platform's word on one backend: listeners told of a change, readers of a new start. */
  const backendSaid = (
    api: string,
    state: BackendState,
    start: string | undefined,
  ) => {
    const before = backends.get(api);
    backends.set(api, {
      state,
      start: state === "running" ? start : before?.start,
    });
    if (
      state === "running" &&
      before?.start !== undefined &&
      before.start !== start
    ) {
      // A start of its own: what it had not published yet is lost.
      for (const subscription of subscriptions.values()) {
        if (!subscription.address.startsWith(`${api}/`)) continue;
        if (!subscription.established || subscription.mustRead) continue;
        if (subscription.onGone !== undefined) run(subscription.onGone);
      }
    }
    if ((before?.state ?? "running") === state) return;
    for (const listener of backendListeners.get(api) ?? [])
      run(() => listener(state));
  };
  /** An attempt to open the connection failed since the last one opened. */
  let unreached = false;

  const post = (
    action: "subscribe" | "unsubscribe",
    body: Record<string, unknown>,
  ) =>
    authorized(`${base}/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const signedOutError = () =>
    new BbError("Unauthenticated", "You are signed out.", 401, "platform");

  /** Stops a subscription's wait to be tried again, if it is waiting. */
  const stopRetry = (subscription: Subscription) => {
    clearTimeout(subscription.retry);
    subscription.retry = undefined;
  };

  /**
   * Subscribes on connection `id`. On `PositionGone` it subscribes again from now first, and
   * only then calls `onGone`, so that what the frontend reads there misses nothing; events that
   * arrive in between are delivered after `onGone`.
   *
   * An answer that comes once connection `id` is no longer the open one changes nothing: the
   * subscription is the next connection's to make (`open` resumes one the platform has had; a
   * first one is made here, on the next connection).
   */
  const add = async (id: string, subscription: Subscription): Promise<void> => {
    const { address } = subscription;
    /**
     * Whether it is still the frontend's subscription to the address: not ended by the backend,
     * taken back or replaced while the platform was being asked. If not, nothing more of it
     * happens here, and what the platform made after all is taken back.
     */
    const wanted = () => subscriptions.get(address) === subscription;
    /** Events held back by this attempt, while it subscribes again after `PositionGone`. */
    let held: unknown[] | undefined;
    const letGo = () => {
      if (subscription.held === held) subscription.held = undefined;
    };
    const retire = (response: Response | undefined) => {
      letGo();
      if (response?.ok === true && !subscriptions.has(address)) {
        void post("unsubscribe", { connection: id, topic: address }).catch(
          () => undefined,
        );
      }
    };
    /** Connection `id` ended before the answer came. */
    const handOff = async (): Promise<void> => {
      letGo();
      if (subscription.established) return;
      return add(await connection(), subscription);
    };
    /**
     * Asks the platform. When no answer comes at all, it is over here (`done`) if the
     * subscription is no longer wanted or its connection has ended; otherwise the error is thrown.
     */
    const ask = async (
      from: string | undefined,
    ): Promise<Response | typeof done> => {
      try {
        return await post("subscribe", {
          connection: id,
          topic: address,
          ...(from === undefined ? {} : { from }),
        });
      } catch (error) {
        letGo();
        if (!wanted()) return done;
        if (current !== id) {
          await handOff();
          return done;
        }
        throw error;
      }
    };
    // After `PositionGone`, even one whose fresh subscribe then failed, only a fresh one will do.
    let response = subscription.mustRead
      ? undefined
      : await ask(subscription.position);
    if (response === done) return;
    if (!wanted()) return retire(response);
    if (current !== id) return handOff();
    if (response?.status === 410) {
      subscription.mustRead = true;
      subscription.position = undefined;
    }
    if (response === undefined || subscription.mustRead) {
      held = [];
      subscription.held = held;
      response = await ask(undefined);
      if (response === done) return;
    }
    if (!wanted()) return retire(response);
    if (current !== id) return handOff();
    if (!response.ok) {
      letGo();
      throw await failure(response);
    }
    const { position } = (await response.json()) as { position: string };
    if (!wanted()) return retire(response);
    if (current !== id) return handOff();
    subscription.failures = 0;
    subscription.position ??= position;
    subscription.established = true;
    if (subscription.mustRead) {
      const arrived = held ?? [];
      letGo();
      subscription.mustRead = false;
      if (subscription.onGone !== undefined) run(subscription.onGone);
      for (const event of arrived) run(() => subscription.handler(event));
    }
  };

  /** Subscribes again on a new connection, from the last position seen. */
  const resume = async (id: string, subscription: Subscription) => {
    try {
      await add(id, subscription);
    } catch (error) {
      if (subscriptions.get(subscription.address) !== subscription) return;
      if (refusedForGood(error)) {
        subscriptions.delete(subscription.address);
        const onRefused = subscription.onRefused;
        if (onRefused !== undefined) run(() => onRefused(error));
        unneeded();
      } else if (
        error instanceof BbError &&
        (error.name === "UnknownConnection" || error.status === 401)
      ) {
        // The connection itself is gone, or the sign-in is (refused even with a new token): a
        // new connection resumes everything, or finds out the person is signed out.
        if (current === id) cut?.();
      } else if (current === id) {
        // Refused for now (its backend is down, say): this one alone is tried again on the
        // same connection, waiting longer each time; the others carry on as they are.
        stopRetry(subscription);
        subscription.retry = setTimeout(
          () => {
            subscription.retry = undefined;
            if (
              subscriptions.get(subscription.address) === subscription &&
              current === id
            ) {
              void resume(id, subscription);
            }
          },
          retryMs(subscription.failures++),
        );
      }
    }
  };

  /** One connection, from opening to its end. */
  const attempt = async (): Promise<{
    opened: boolean;
    closed: boolean;
    error: unknown;
  }> => {
    let opened = false;
    let closed = false;
    const abort = new AbortController();
    cut = () => abort.abort();
    let reader: ReadableStreamDefaultReader<string> | undefined;
    try {
      const response = await authorized(`${base}/events`, {
        method: "POST",
        signal: abort.signal,
      });
      if (!response.ok || response.body === null) throw await failure(response);
      reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += value;
        let end: number;
        while ((end = buffered.indexOf("\n\n")) >= 0) {
          const frame = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          const data = frame
            .split("\n")
            .filter((line) => line.startsWith("data: "))
            .map((line) => line.slice(6))
            .join("\n");
          if (data === "") continue; // a keep-alive
          const message = JSON.parse(data);
          if (message.type === "open") {
            opened = true;
            setState("live");
            current = String(message.connection);
            if (unreached) {
              // The platform could not be reached since the last connection: it may have
              // started again, and kept nothing of before. Asked from an old position it would
              // refuse it (`PositionGone`, a failed request in the browser's console), so every
              // subscription is made afresh, and read again (`onGone`). The starts its backends
              // are named by are new too: that is not a second reason to read.
              unreached = false;
              for (const known of backends.values()) known.start = undefined;
              for (const subscription of subscriptions.values()) {
                if (!subscription.established) continue;
                subscription.mustRead = true;
                subscription.position = undefined;
              }
            }
            const waiters = waiting;
            waiting = [];
            for (const waiter of waiters) waiter.resolve(current);
            for (const subscription of subscriptions.values()) {
              stopRetry(subscription);
              if (subscription.established) void resume(current, subscription);
            }
          } else if (
            message.type === "backend" &&
            typeof message.api === "string"
          ) {
            backendSaid(
              message.api,
              message.state === "stopped" ? "stopped" : "running",
              typeof message.start === "string" ? message.start : undefined,
            );
          } else if (message.type === "closed") {
            // Access was taken away; the shell is asked once the connection has ended.
            closed = true;
          } else if (
            message.type === "ended" &&
            typeof message.topic === "string"
          ) {
            // The backend ended this one subscription (access to it was taken away): it is
            // over, and the rest carry on.
            const subscription = subscriptions.get(message.topic);
            if (subscription === undefined) continue;
            subscriptions.delete(message.topic);
            stopRetry(subscription);
            const error = new BbError(
              String(message.error?.name ?? "Forbidden"),
              String(
                message.error?.message ?? "Your access to this has ended.",
              ),
              403,
              "platform",
            );
            if (subscription.onRefused !== undefined)
              run(() => subscription.onRefused!(error));
            unneeded();
          } else if (typeof message.topic === "string") {
            const subscription = subscriptions.get(message.topic);
            if (subscription === undefined) continue;
            subscription.position = message.position;
            if (subscription.held !== undefined)
              subscription.held.push(message.event);
            else run(() => subscription.handler(message.event));
          }
        }
      }
      return {
        opened,
        closed,
        error: new BbError(
          "Failed",
          "The event connection closed.",
          0,
          "platform",
        ),
      };
    } catch (error) {
      // Refused even with a new token from the shell: this sign-in is over.
      if (error instanceof BbError && error.status === 401) signedOut = true;
      return { opened, closed, error };
    } finally {
      current = undefined;
      cut = undefined;
      // What waited to be tried again on this connection is the next one's to resume.
      for (const subscription of subscriptions.values())
        stopRetry(subscription);
      abort.abort();
      void reader?.cancel().catch(() => undefined);
    }
  };

  const loop = async () => {
    running = true;
    let failures = 0;
    let first = true;
    while (!signedOut && (subscriptions.size > 0 || waiting.length > 0)) {
      setState(first ? "connecting" : "reconnecting");
      first = false;
      const { opened, closed, error } = await attempt();
      if (closed) {
        // Ask the shell, which shows sign-in if access is gone; if it cannot say, carry on.
        try {
          signedOut = (await newToken()) === undefined;
        } catch {
          // Unavailable: the next attempt finds out.
        }
      }
      if (opened) failures = 0;
      else {
        unreached = true;
        // Whoever waited for this attempt is told; the loop carries on for the others.
        const waiters = waiting;
        waiting = [];
        for (const waiter of waiters) waiter.reject(error);
      }
      if (signedOut || (subscriptions.size === 0 && waiting.length === 0))
        break;
      setState(opened || failures > 0 ? "reconnecting" : "connecting");
      await new Promise<void>((done) => {
        const timer = setTimeout(done, retryMs(failures++));
        wake = () => {
          clearTimeout(timer);
          done();
        };
      });
      wake = undefined;
    }
    running = false;
    // Nothing left to connect for: nothing is pending.
    setState(signedOut ? "signed-out" : "live");
    const waiters = waiting;
    waiting = [];
    for (const waiter of waiters) waiter.reject(signedOutError());
  };

  /** The open connection's id, opening one if there is none. */
  const connection = (): Promise<string> => {
    if (current !== undefined) return Promise.resolve(current);
    if (signedOut) return Promise.reject(signedOutError());
    const opened = new Promise<string>((resolve, reject) =>
      waiting.push({ resolve, reject }),
    );
    if (!running) void loop();
    else wake?.();
    return opened;
  };

  return {
    /** The platform answered a request: a connection waiting to try again tries now. */
    heard: () => wake?.(),
    onBackend: (api: string, listener: (state: BackendState) => void) => {
      let listeners = backendListeners.get(api);
      if (listeners === undefined)
        backendListeners.set(api, (listeners = new Set()));
      const one = (state: BackendState) => listener(state);
      listeners.add(one);
      run(() => listener(backends.get(api)?.state ?? "running"));
      return () => {
        listeners.delete(one);
        if (listeners.size === 0 && backendListeners.get(api) === listeners) {
          backendListeners.delete(api);
        }
      };
    },
    /** The person is signed out: no more attempts. */
    end: () => {
      signedOut = true;
      for (const subscription of subscriptions.values())
        stopRetry(subscription);
      cut?.();
      wake?.();
    },
    subscribe: async (
      address: string,
      handler: (event: unknown) => void,
      options: { onGone?: () => void; onRefused?: (error: BbError) => void },
    ) => {
      const subscription: Subscription = {
        address,
        handler,
        onGone: options.onGone,
        onRefused: options.onRefused,
        position: undefined,
        established: false,
        mustRead: false,
        held: undefined,
        failures: 0,
        retry: undefined,
      };
      subscriptions.set(address, subscription);
      try {
        await add(await connection(), subscription);
      } catch (error) {
        if (subscriptions.get(address) === subscription)
          subscriptions.delete(address);
        unneeded();
        throw error;
      }
      return () => {
        if (subscriptions.get(address) !== subscription) return;
        subscriptions.delete(address);
        stopRetry(subscription);
        // The last one ends the connection, and its subscriptions with it.
        if (subscriptions.size === 0 && waiting.length === 0) return unneeded();
        if (current !== undefined) {
          void post("unsubscribe", {
            connection: current,
            topic: address,
          }).catch(() => undefined);
        }
      };
    },
  };
};
