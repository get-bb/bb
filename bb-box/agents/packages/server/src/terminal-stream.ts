import type { Caller } from "@bb-box/agents-plugin";
import { eventStream } from "./thread/stream.ts";

/** Where a terminal's output is followed, as a stream of events. */
const TERMINAL_STREAM_PATH =
  /^\/api\/v1\/threads\/([^/]+)\/terminals\/([^/]+)\/stream$/;

/** How long one look at a terminal waits for it to print before looking again. */
const TERMINAL_WAIT_MS = 20_000;

type TerminalRead = {
  offset: number;
  data: string;
  next: number;
  exit: { code: number | null; signal: string | null } | null;
  cols: number;
  rows: number;
};

export type TerminalStreamDeps = {
  /** Who is asking, if they may read the thread; else what to answer them. */
  reader(request: Request, threadId: string): Promise<Caller | Response>;
  /** Call an operation by name. Rejects when the deployment has no such operation. */
  call(
    caller: Caller,
    op: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<unknown>;
  /**
   * Resolves once the person may no longer read the thread, and never after `signal` aborts. A
   * terminal's stream then says `{ type: "closed", reason: "access" }` and ends.
   */
  accessEnded?(
    caller: Caller,
    threadId: string,
    signal: AbortSignal,
  ): Promise<void>;
};

/**
 * The door onto a machine that is not an operation's answer: a terminal's output as it is
 * printed. Undefined when the request is not for it.
 *
 * A terminal's stream is `text/event-stream`, each event one JSON object: first
 * `{ type: "attached", offset, cols, rows }`, where `offset` is past `after` when the
 * scroll-back no longer reaches that far; then `{ type: "output", offset, next, data }` with
 * `data` the bytes from `offset` in base64; and last `{ type: "exit", offset, code, signal }`.
 * Asking again with `after=<next>` carries on where a stream left off.
 */
export async function serveTerminalStream(
  request: Request,
  url: URL,
  deps: TerminalStreamDeps,
): Promise<Response | undefined> {
  const stream = TERMINAL_STREAM_PATH.exec(url.pathname);
  if (stream !== null && request.method === "GET") {
    const threadId = decodeURIComponent(stream[1]!);
    const terminalId = decodeURIComponent(stream[2]!);
    const caller = await deps.reader(request, threadId);
    if (caller instanceof Response) return caller;
    const asked = Number(
      url.searchParams.get("after") ??
        request.headers.get("last-event-id") ??
        0,
    );
    // Ends a look that is waiting, when the stream ends first.
    const over = new AbortController();
    const read = (after: number, waitMs: number) =>
      deps.call(
        caller,
        "machines.terminalRead",
        { threadId, terminalId, after, waitMs },
        over.signal,
      ) as Promise<TerminalRead>;
    // The first look does not wait, so that no such terminal is an answer and not a stream.
    const first = await read(
      Number.isFinite(asked) && asked > 0 ? asked : 0,
      0,
    );
    return eventStream(async (emit, close) => {
      let stopped = false;
      // Losing the thread ends the stream at once, with a last frame that says why.
      void deps.accessEnded?.(caller, threadId, over.signal).then(
        () => {
          if (stopped) return;
          stopped = true;
          void emit({ type: "closed", reason: "access" });
          close();
          over.abort();
        },
        () => undefined,
      );
      void (async () => {
        await emit({
          type: "attached",
          offset: first.offset,
          cols: first.cols,
          rows: first.rows,
        });
        let piece = first;
        for (;;) {
          if (piece.data !== "") {
            await emit({
              type: "output",
              offset: piece.offset,
              next: piece.next,
              data: piece.data,
            });
          }
          if (piece.exit !== null) {
            await emit({ type: "exit", offset: piece.next, ...piece.exit });
            break;
          }
          if (stopped) return;
          piece = await read(piece.next, TERMINAL_WAIT_MS);
          if (stopped) return;
        }
        over.abort();
        close();
      })().catch(async (error) => {
        if (stopped) return;
        over.abort();
        await emit({
          type: "error",
          message: error instanceof Error ? error.message : String(error),
        });
        close();
      });
      return () => {
        stopped = true;
        over.abort();
      };
    });
  }

  return undefined;
}
