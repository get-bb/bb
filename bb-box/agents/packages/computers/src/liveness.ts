/**
 * Whether a daemon's connection is still one its server has.
 *
 * A socket can look open long after it stopped being of use, and a daemon that believes it never
 * dials again: nothing reaches the computer until someone restarts the daemon by hand. Two
 * things are asked, since each misses what the other sees:
 *
 * - **A ping on the socket.** A server that is there answers. No answer in time, and the
 *   connection is dead whatever the socket says: a machine that went away without closing.
 * - **At the front door, whether the server found there has this connection.** An answer on the
 *   socket says only that something is at the other end of it. The day develop.sh moved to
 *   another server, the old deployment kept the daemons' sockets and went on answering their
 *   pings by rote, for as long as nobody restarted them, while the address had long led
 *   somewhere else. What the address leads to now is the only thing that can say so.
 *
 * Either one failing ends the socket here, and the daemon's own loop dials again.
 */
import { CONNECT_PATH, PING_FRAME, PONG_FRAME } from "@bb-box/agents-protocol";

export type LivenessTimings = {
  /** How often the server is pinged. */
  readonly pingEveryMs: number;
  /** How long it has to say anything at all after a ping. */
  readonly answerWithinMs: number;
  /** How often the front door is asked whether the server has this connection. */
  readonly askEveryMs: number;
  /** How long the front door has to answer. A door that does not is no evidence. */
  readonly askWithinMs: number;
  /** How long a connection may take to open. */
  readonly openWithinMs: number;
};

/** A server that goes silent is given up on within 45 s, and dialled again a second later. */
export const LIVENESS: LivenessTimings = {
  pingEveryMs: 30_000,
  answerWithinMs: 15_000,
  askEveryMs: 60_000,
  askWithinMs: 10_000,
  openWithinMs: 20_000,
};

/** What of a socket this needs: `ws`'s is one. */
export type WatchedSocket = {
  readonly readyState: number;
  send(data: string): void;
  /** End it now, without the closing handshake a dead peer would never answer. */
  terminate(): void;
};

const OPEN = 1;

export type Liveness = {
  /** Tell it of every frame that arrives. True when the frame was its own, an answered ping. */
  heard(frame: string): boolean;
  stop(): void;
};

export type LivenessOptions = {
  readonly timings?: Partial<LivenessTimings>;
  /**
   * Whether the server at the address has this computer's connection: false only when it said
   * so. Anything else it said, or nothing, is undefined, and changes nothing.
   */
  readonly held?: () => Promise<boolean | undefined>;
  /** Called once, as the socket is ended: the server went `silent`, or the address leads `elsewhere`. */
  readonly onLost?: (why: "silent" | "elsewhere") => void;
};

/** Watch one socket from now until it is stopped. The caller stops it when the socket closes. */
export function watchLiveness(
  socket: WatchedSocket,
  options: LivenessOptions = {},
): Liveness {
  const timings = { ...LIVENESS, ...options.timings };
  let stopped = false;
  let answerDue: ReturnType<typeof setTimeout> | undefined;
  const lose = (why: "silent" | "elsewhere") => {
    if (stopped) return;
    stop();
    options.onLost?.(why);
    socket.terminate();
  };
  const ping = setInterval(() => {
    if (socket.readyState !== OPEN || answerDue !== undefined) return;
    try {
      socket.send(PING_FRAME);
    } catch {
      // A socket that cannot be written to is found out by the answer that does not come.
    }
    answerDue = setTimeout(() => lose("silent"), timings.answerWithinMs);
  }, timings.pingEveryMs);
  const held = options.held;
  const ask =
    held === undefined
      ? undefined
      : setInterval(() => {
          if (socket.readyState !== OPEN) return;
          held().then(
            (has) => {
              // Asked of a socket that has since closed, the answer is about another one.
              if (has === false && socket.readyState === OPEN)
                lose("elsewhere");
            },
            () => undefined,
          );
        }, timings.askEveryMs);
  const stop = () => {
    stopped = true;
    clearInterval(ping);
    clearInterval(ask);
    clearTimeout(answerDue);
  };
  return {
    heard: (frame) => {
      // Anything the server says shows it is there: an answer queued behind a large frame is
      // not waited for separately.
      clearTimeout(answerDue);
      answerDue = undefined;
      return frame === PONG_FRAME;
    },
    stop,
  };
}

/**
 * Ask the server at `server` whether it has the connection of the computer whose token this
 * is. Undefined unless it answered the question: a server that is restarting, one that is being
 * moved, one too old to know the question, a network that is down.
 */
export async function askHeld(
  server: string,
  token: string,
  withinMs: number = LIVENESS.askWithinMs,
): Promise<boolean | undefined> {
  const waited = new AbortController();
  const timer = setTimeout(() => waited.abort(), withinMs);
  try {
    const answer = await fetch(`${server.replace(/\/+$/, "")}${CONNECT_PATH}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: waited.signal,
    });
    if (answer.status !== 200) return undefined;
    const said = (await answer.json()) as { online?: unknown };
    return typeof said?.online === "boolean" ? said.online : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
