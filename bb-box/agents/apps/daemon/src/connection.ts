/**
 * The daemon's one connection to its server, kept open for as long as the daemon runs: dialled
 * again whenever it ends, however it ends.
 *
 * It ends when the server closes it (a restart closes every socket, and the daemon is back a
 * second later), when the network says so, and when the daemon finds out for itself that it is
 * of no use any more (`liveness.ts`): the server stopped answering, or the address now leads to
 * a server that does not have it. Without the last two a daemon sits on a socket that looks
 * open, and the computer cannot be reached until someone restarts it by hand.
 */
import {
  askHeld,
  LIVENESS,
  type LivenessTimings,
  watchLiveness,
} from "@bb-box/agents-computers/liveness";
import {
  CONNECT_PATH,
  REVOKED_CLOSE_CODE,
  SUPERSEDED_CLOSE_CODE,
} from "@bb-box/agents-protocol";
import WebSocket from "ws";
import { afterTry, believed, noRefusals } from "./refused.ts";

export const MAX_BACKOFF_MS = 30_000;

export type ConnectionOptions = {
  readonly server: string;
  readonly token: string;
  /** What the agent calls this computer, for the log. */
  readonly name: string;
  /** What the daemon says of itself, first thing on every connection. */
  readonly hello: () => Record<string, unknown>;
  /** Each socket as it is dialled: the one to send on from then. */
  readonly onSocket: (socket: WebSocket) => void;
  readonly onOpen: () => void;
  readonly onFrame: (frame: string) => void;
  readonly log: (line: string) => void;
  readonly timings?: Partial<LivenessTimings>;
  /** The first wait before dialling again; it doubles, up to `MAX_BACKOFF_MS`. */
  readonly backoffMs?: number;
  /** Ends the loop: the daemon itself never does. */
  readonly signal?: AbortSignal;
};

/**
 * Stay connected. Resolves only when there is nothing to dial again for: the computer was
 * `revoked`, another daemon `superseded` this one as the same computer, or it was `stopped`.
 */
export async function keepConnected(
  options: ConnectionOptions,
): Promise<"revoked" | "superseded" | "stopped"> {
  const { server, token, log, signal } = options;
  const timings = { ...LIVENESS, ...options.timings };
  const url = `${server.replace(/^http/, "ws")}${CONNECT_PATH}`;
  let attempt = 0;
  /** How often in a row, and since when, the server has refused this computer's token. */
  let refusals = noRefusals();
  const stopped = () => signal?.aborted === true;
  while (!stopped()) {
    const closed = await new Promise<number>((resolve) => {
      const current = new WebSocket(url, {
        headers: { authorization: `Bearer ${token}` },
        // A server that takes the connection and never answers the upgrade is not waited for.
        handshakeTimeout: timings.openWithinMs,
      });
      options.onSocket(current);
      const liveness = watchLiveness(current, {
        timings,
        held: () => askHeld(server, token, timings.askWithinMs),
        onLost: (why) =>
          log(
            why === "silent"
              ? `${server} stopped answering. Ending this connection to dial again.`
              : `${server} does not have this connection. Ending it to dial again.`,
          ),
      });
      const stop = () => current.terminate();
      signal?.addEventListener("abort", stop, { once: true });
      const done = (code: number) => {
        liveness.stop();
        signal?.removeEventListener("abort", stop);
        resolve(code);
      };
      current.on("open", () => {
        attempt = 0;
        refusals = noRefusals();
        log(`Connected to ${server} as "${options.name}".`);
        current.send(JSON.stringify(options.hello()));
        options.onOpen();
      });
      current.on("message", (data, isBinary) => {
        if (isBinary) return;
        const text = data.toString();
        if (!liveness.heard(text)) options.onFrame(text);
      });
      current.on("close", (code) => done(code));
      current.on("unexpected-response", (_request, response) => {
        // The server answered the upgrade with an HTTP error. 401 says the token is no good,
        // which is believed only once it is all the server has said for a while (`refused.ts`):
        // a server that is being moved says it too, for a moment.
        refusals = afterTry(refusals, response.statusCode === 401, Date.now());
        done(believed(refusals, Date.now()) ? REVOKED_CLOSE_CODE : 1006);
        current.terminate();
      });
      current.on("error", () => {
        // A close event follows, or already resolved this attempt.
      });
    });
    if (stopped()) break;
    if (closed === REVOKED_CLOSE_CODE) return "revoked";
    if (closed === SUPERSEDED_CLOSE_CODE) return "superseded";
    const delay = Math.min(
      (options.backoffMs ?? 1_000) * 2 ** attempt++,
      MAX_BACKOFF_MS,
    );
    const inSeconds = Math.round(delay / 100) / 10;
    log(
      refusals.count > 0
        ? `The server refused this computer's token (${refusals.count} in a row). Trying again in ${inSeconds}s.`
        : `Disconnected. Reconnecting in ${inSeconds}s.`,
    );
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, delay);
      signal?.addEventListener(
        "abort",
        () => (clearTimeout(timer), resolve()),
        { once: true },
      );
    });
  }
  return "stopped";
}
