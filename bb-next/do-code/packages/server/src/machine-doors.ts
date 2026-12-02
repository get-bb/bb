import { HOP_BY_HOP_HEADERS } from "@do-code/protocol";
import type { ActorNamespace } from "@do-code/runtime";
import type { Caller } from "@do-code/plugin";
import { eventStream } from "./thread/stream.ts";

/** Where a terminal's output is followed, as a stream of events. */
const TERMINAL_STREAM_PATH = /^\/api\/v1\/threads\/([^/]+)\/terminals\/([^/]+)\/stream$/;
/** A port of the machine a thread is working on, fetched under the thread's own path. */
const PORT_PATH = /^\/api\/v1\/threads\/([^/]+)\/ports\/(\d{1,5})(\/.*)?$/;

/** How long one look at a terminal waits for it to print before looking again. */
const TERMINAL_WAIT_MS = 20_000;

/**
 * What a page served from a machine's port may do in a browser: run its scripts and forms, as
 * a document of no origin. It is never the app: it cannot read the app's storage or cookies,
 * nor ask the app anything as the person looking at it.
 */
const PORT_SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";

/** Headers of the person's request that are the app's business and never the machine's. */
const NEVER_TO_MACHINE =
  /^(cookie|authorization|origin|referer|forwarded|x-forwarded-.*|x-real-ip|x-docode-.*|x-test-.*|cf-.*)$/;
/** Headers of the machine's answer that would act on the app's origin. */
const NEVER_FROM_MACHINE =
  /^(set-cookie|content-security-policy|content-security-policy-report-only|x-frame-options|clear-site-data|service-worker-allowed|strict-transport-security|access-control-.*|x-tunnel)$/;

type TerminalRead = {
  offset: number;
  data: string;
  next: number;
  exit: { code: number | null; signal: string | null } | null;
  cols: number;
  rows: number;
};

export type MachineDoorDeps = {
  /** Who is asking, if they may read the thread; else what to answer them. */
  reader(request: Request, threadId: string): Promise<Caller | Response>;
  /** Call an operation by name. Rejects when the deployment has no such operation. */
  call(caller: Caller, op: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
  /**
   * Resolves once the person may no longer read the thread, and never after `signal` aborts. A
   * terminal's stream then says `{ type: "closed", reason: "access" }` and ends.
   */
  accessEnded?(caller: Caller, threadId: string, signal: AbortSignal): Promise<void>;
  computers: ActorNamespace;
};

const refuse = (status: number, error: string, code: string) =>
  Response.json({ error, code }, { status });

/**
 * The two doors onto a machine that are not an operation's answer: a terminal's output as it
 * is printed, and a port of the machine's as a place to load. Undefined when the request is
 * for neither.
 *
 * A terminal's stream is `text/event-stream`, each event one JSON object: first
 * `{ type: "attached", offset, cols, rows }`, where `offset` is past `after` when the
 * scroll-back no longer reaches that far; then `{ type: "output", offset, next, data }` with
 * `data` the bytes from `offset` in base64; and last `{ type: "exit", offset, code, signal }`.
 * Asking again with `after=<next>` carries on where a stream left off.
 */
export async function serveMachineDoor(
  request: Request,
  url: URL,
  deps: MachineDoorDeps,
): Promise<Response | undefined> {
  const stream = TERMINAL_STREAM_PATH.exec(url.pathname);
  if (stream !== null && request.method === "GET") {
    const threadId = decodeURIComponent(stream[1]!);
    const terminalId = decodeURIComponent(stream[2]!);
    const caller = await deps.reader(request, threadId);
    if (caller instanceof Response) return caller;
    const asked = Number(
      url.searchParams.get("after") ?? request.headers.get("last-event-id") ?? 0,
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
    const first = await read(Number.isFinite(asked) && asked > 0 ? asked : 0, 0);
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
        await emit({ type: "attached", offset: first.offset, cols: first.cols, rows: first.rows });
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

  const port = PORT_PATH.exec(url.pathname);
  if (port !== null) {
    const threadId = decodeURIComponent(port[1]!);
    const number = Number(port[2]);
    if (number < 1 || number > 65535) return refuse(400, "That is not a port", "invalid_input");
    const caller = await deps.reader(request, threadId);
    if (caller instanceof Response) return caller;
    const target = (await deps.call(caller, "machines.portTarget", { threadId })) as {
      machineId: string;
    };
    const headers: [string, string][] = [];
    request.headers.forEach((value, name) => {
      const lower = name.toLowerCase();
      if (!HOP_BY_HOP_HEADERS.has(lower) && !NEVER_TO_MACHINE.test(lower))
        headers.push([name, value]);
    });
    const bodiless = request.method === "GET" || request.method === "HEAD" || request.body === null;
    const answered = await deps.computers.get(target.machineId).fetch(
      new Request("http://computer/http", {
        method: "POST",
        headers: {
          "x-tunnel": encodeURIComponent(
            JSON.stringify({
              port: number,
              method: request.method,
              path: `${port[3] ?? "/"}${url.search}`,
              headers,
            }),
          ),
        },
        ...(bodiless ? {} : { body: request.body, duplex: "half" }),
        signal: request.signal,
      } as RequestInit),
    );
    const said = answered.headers.get("x-tunnel");
    if (!answered.ok || said === null) {
      const failure = (await answered.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
      };
      // Nothing listening is the port's doing; anything else is the way there.
      const status = failure.code === "not_found" ? 502 : answered.status === 503 ? 503 : 502;
      return refuse(
        status,
        failure.error ?? "The machine did not answer",
        failure.code ?? "unavailable",
      );
    }
    const answer = JSON.parse(decodeURIComponent(said)) as {
      status: number;
      headers: [string, string][];
    };
    const prefix = `/api/v1/threads/${encodeURIComponent(threadId)}/ports/${number}`;
    const out = new Headers();
    for (const [name, value] of answer.headers) {
      const lower = name.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || NEVER_FROM_MACHINE.test(lower)) continue;
      // A redirect to a path of the machine's server stays on the machine's server.
      if (lower === "location" && value.startsWith("/") && !value.startsWith("//")) {
        out.append(name, `${prefix}${value}`);
      } else {
        try {
          out.append(name, value);
        } catch {
          // Not a header a response here can carry.
        }
      }
    }
    out.set("content-security-policy", PORT_SANDBOX);
    out.set("x-content-type-options", "nosniff");
    out.set("referrer-policy", "no-referrer");
    const empty = answer.status === 204 || answer.status === 205 || answer.status === 304;
    if (empty || request.method === "HEAD") await answered.body?.cancel().catch(() => {});
    // This door is for a client with the app's session fetching one thing. A page that is to
    // load, with its own requests and its WebSocket, has an origin of its own: `previews.ts`.
    return new Response(empty || request.method === "HEAD" ? null : answered.body, {
      status: answer.status >= 200 && answer.status <= 599 ? answer.status : 502,
      headers: out,
    });
  }
  return undefined;
}
