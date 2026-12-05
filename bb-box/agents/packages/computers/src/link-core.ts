import {
  base64ToBytes,
  FILE_CHUNK_BYTES,
  type DaemonErrorCode,
  DEFAULT_EXEC_TIMEOUT_MS,
  type FsFrame,
  type FsResultFrame,
  HOP_BY_HOP_HEADERS,
  type ImageFrame,
  type ImageResultFrame,
  type JobFrame,
  MAX_TERMINAL_WAIT_MS,
  type TermFrame,
  TUNNEL_BODY_CAP,
  TUNNEL_TIMEOUT_MS,
  bytesToBase64,
  MAX_EXEC_TIMEOUT_MS,
  decodeDaemonFrame,
  REMOTE_FILE_CAP,
} from "@bb-box/agents-protocol";

export type RemoteErrorCode =
  | DaemonErrorCode
  | "offline"
  | "timeout"
  | "aborted"
  /** The link dropped while a job was asked about, and did not come back in time. */
  | "disconnected";

/** A failed operation on a paired computer, in words fit to show the agent. */
export class RemoteError extends Error {
  constructor(
    readonly code: RemoteErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type RemoteExecResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

type Waiter = {
  kind:
    | "exec"
    | "read"
    | "image"
    | "write"
    | "fs"
    | "job"
    | "term"
    | "http"
    | "ws";
  resolve(value: unknown): void;
  reject(error: RemoteError): void;
  timer: ReturnType<typeof setTimeout>;
  /** Read assembly: chunks by sequence number, decoded as they arrive. */
  chunks?: Map<number, Uint8Array>;
  /** Read assembly: the bytes received so far, and the most the read may take. */
  received?: number;
  maxBytes?: number;
  /** Every request id that answers this wait: the first, and those it was asked again by. */
  ids: string[];
  /** For a request about a job: what is needed to ask it again over a new connection. */
  job?: JobAsk;
};

/** A request about a job, kept so that it can be asked again (never a start: see `#reask`). */
type JobAsk = {
  request: Omit<JobFrame, "t" | "id">;
  /** When the wait the caller asked for ends. */
  waitUntil: number;
  /** Past this it is failed whatever happens to the connection. */
  hardUntil: number;
  /** The connection it was last asked over. */
  generation: number;
  /** Asked over a connection that has closed, with no new one yet. */
  orphaned: boolean;
  /** An answer that the job is lost, held while another ask of it may say better. */
  held?: unknown;
};

/** How long a file operation may wait for the daemon. */
const FILE_OP_TIMEOUT_MS = 120_000;
/** Extra wait past the daemon's own kill deadline, for a result racing the timeout. */
const EXEC_GRACE_MS = 10_000;

/**
 * How long a request about a job waits for a dropped connection to come back. The daemon keeps
 * jobs, so one that comes back is asked again and the job's real answer is given.
 */
const RECONNECT_MS = 120_000;
/**
 * An answer that a job is lost, from one of two asks of it, waits this long for the other: a
 * daemon from before answered folders were kept removes a job it saw end at once, so the ask
 * that comes second may find nothing where the first one says how it ended.
 */
const LOST_GRACE_MS = 2_000;

/** How long the machine's port has to start answering. */
const TUNNEL_HEAD_TIMEOUT_MS = 60_000;

/** An answer from one of the machine's ports, its body as it arrives. */
export type TunnelAnswer = {
  status: number;
  headers: [string, string][];
  body: ReadableStream<Uint8Array>;
};

/** What happens on a WebSocket through the tunnel: a message, or its end. */
export type TunnelSocketEvent =
  | { data: string; binary: boolean }
  | { close: true; code: number; reason: string };

/** A WebSocket to one of the machine's ports, from the host's side. */
export type TunnelSocketAnswer = {
  /** The subprotocol the server on the port chose, or the empty string. */
  protocol: string;
  /** What the machine's end sends, ending after its close. */
  events: ReadableStream<TunnelSocketEvent>;
  /** A message to the machine's end: text as it is, bytes in base64. */
  send(data: string, binary: boolean): void;
  close(code?: number, reason?: string): void;
};

export type LinkCoreOptions = {
  execGraceMs?: number;
  fileOpTimeoutMs?: number;
  /** How long a request about a job waits for a dropped connection to come back. */
  reconnectMs?: number;
};

/** What a request about a job is failed with when the connection dropped and stayed down. */
export const disconnectedMessage = (reconnectMs: number): string =>
  `The connection to the computer was lost while it was being asked about the command, and it did not come back within ${Math.max(1, Math.round(reconnectMs / 60_000))} minute${Math.round(reconnectMs / 60_000) === 1 ? "" : "s"}. The command may still be running there: look at it once the computer is back, before running it again.`;

/** What a file operation is failed with when the connection drops before it was answered. */
const DROPPED = "The connection to the computer was lost before it answered.";

/**
 * The host side of the daemon protocol, independent of any transport: it owns the requests that
 * are waiting for an answer and assembles file chunks.
 *
 * When the socket drops (`onOffline`), file operations and terminal reads are failed at once:
 * they can be asked again. A request about a job is not: the daemon keeps jobs, so the request
 * waits a bounded time for a connection to come back (`onOnline`) and is then asked again by
 * the job's id over it, which gives the job's real answer whether or not the daemon that comes
 * back is the one that had the first request. Asking again never starts anything: a start is
 * asked again as a follow of the job it started. A command run as one call (a daemon from
 * before jobs) cannot be asked about again, and waits as before for the daemon, which buffers
 * results while offline and flushes them on reconnect. A frame nobody is waiting for is dropped.
 */
export class LinkCore {
  readonly #waiters = new Map<string, Waiter>();
  /** Answers through the tunnel whose bodies are still arriving. */
  readonly #bodies = new Map<
    string,
    {
      controller: ReadableStreamDefaultController<Uint8Array>;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /** WebSockets through the tunnel that are open: where each one's messages go. */
  readonly #sockets = new Map<
    string,
    ReadableStreamDefaultController<TunnelSocketEvent>
  >();
  readonly #send: (frame: string) => boolean;
  readonly #execGraceMs: number;
  readonly #fileOpTimeoutMs: number;
  readonly #reconnectMs: number;
  #counter = 0;
  /** Counts the connections opened, so that a wait knows whether it was asked over this one. */
  #generation = 0;
  /** Execs cancelled before or while they ran, until a request for one could no longer come. */
  readonly #cancelled = new Map<string, number>();

  /** @param send Deliver one frame to the live socket; false means there is none. */
  constructor(send: (frame: string) => boolean, options?: LinkCoreOptions) {
    this.#send = send;
    this.#execGraceMs = options?.execGraceMs ?? EXEC_GRACE_MS;
    this.#fileOpTimeoutMs = options?.fileOpTimeoutMs ?? FILE_OP_TIMEOUT_MS;
    this.#reconnectMs = options?.reconnectMs ?? RECONNECT_MS;
  }

  /** How many waits are open (a wait asked again still counts once). */
  get pendingCount(): number {
    return new Set(this.#waiters.values()).size;
  }

  #nextId(): string {
    return `r${++this.#counter}-${Date.now().toString(36)}`;
  }

  #wait<T>(
    id: string,
    kind: Waiter["kind"],
    timeoutMs: number,
    message: string,
    job?: Omit<JobAsk, "generation" | "orphaned">,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter = {
        kind,
        resolve: resolve as (value: unknown) => void,
        reject: (error) => {
          clearTimeout(waiter.timer);
          reject(error);
        },
        timer: setTimeout(() => {
          this.#drop(waiter);
          // The daemon ends a command at its own deadline, but one it never heard the end of
          // should not run on.
          if (kind === "exec") this.cancel(id);
          reject(new RemoteError("timeout", message));
        }, timeoutMs),
        ids: [id],
        ...(job === undefined
          ? {}
          : { job: { ...job, generation: this.#generation, orphaned: false } }),
      };
      this.#waiters.set(id, waiter);
    });
  }

  /** Forget a wait under every id it was asked by. */
  #drop(waiter: Waiter): void {
    clearTimeout(waiter.timer);
    for (const each of waiter.ids) {
      if (this.#waiters.get(each) === waiter) this.#waiters.delete(each);
    }
  }

  #settle(id: string): Waiter | undefined {
    const waiter = this.#waiters.get(id);
    if (waiter !== undefined) this.#drop(waiter);
    return waiter;
  }

  /** Fail a wait at `at` (no later than its hard end, for a job) unless it is answered first. */
  #failAt(waiter: Waiter, at: number, error: () => RemoteError): void {
    clearTimeout(waiter.timer);
    const until =
      waiter.job === undefined ? at : Math.min(at, waiter.job.hardUntil);
    waiter.timer = setTimeout(
      () => {
        this.#drop(waiter);
        // One ask already said the job is lost: that is an answer, and better than none.
        if (waiter.job?.held !== undefined) waiter.resolve(waiter.job.held);
        else waiter.reject(error());
      },
      Math.max(0, until - Date.now()),
    );
  }

  /** The waits that are open, each once. */
  #open(): Waiter[] {
    return [...new Set(this.#waiters.values())];
  }

  /**
   * The daemon's connection dropped, and no other is open. The WebSockets it carried are over,
   * and so are file operations and terminal reads. Requests about jobs wait for it to come back.
   */
  onOffline(): void {
    for (const id of [...this.#sockets.keys()])
      this.#endSocket(id, 1001, "The computer went offline");
    for (const waiter of this.#open()) {
      if (
        waiter.kind === "read" ||
        waiter.kind === "write" ||
        waiter.kind === "fs" ||
        waiter.kind === "image" ||
        waiter.kind === "term"
      ) {
        this.#drop(waiter);
        waiter.reject(new RemoteError("offline", DROPPED));
      } else if (waiter.job !== undefined && !waiter.job.orphaned) {
        waiter.job.orphaned = true;
        this.#failAt(
          waiter,
          Date.now() + this.#reconnectMs,
          () =>
            new RemoteError(
              "disconnected",
              disconnectedMessage(this.#reconnectMs),
            ),
        );
      }
    }
  }

  /**
   * A connection to the daemon opened. Every request about a job that was asked over an
   * earlier one is asked again over this one, through `send`: the daemon at the other end may
   * be a new one, which never heard the first request, or the first may have been lost on a
   * connection that died without saying so. The same daemon answering both is harmless: the
   * first answer settles the wait, and every request asked again only looks or stops.
   */
  onOnline(send: (frame: string) => boolean = this.#send): void {
    const generation = ++this.#generation;
    for (const waiter of this.#open()) {
      const job = waiter.job;
      if (job === undefined || job.generation >= generation) continue;
      this.#reask(waiter, job, generation, send);
    }
  }

  #reask(
    waiter: Waiter,
    job: JobAsk,
    generation: number,
    send: (frame: string) => boolean,
  ): void {
    const id = this.#nextId();
    const waitMs = Math.max(
      0,
      Math.min(job.waitUntil - Date.now(), MAX_EXEC_TIMEOUT_MS),
    );
    const { request } = job;
    // Never start a command again: a start is asked again as a look at the job it started.
    const again: Omit<JobFrame, "t" | "id"> =
      request.op === "start"
        ? {
            op: "follow",
            scope: request.scope,
            ...(request.job === undefined ? {} : { job: request.job }),
            from: 0,
            ...(request.removeUnder === undefined
              ? {}
              : { removeUnder: request.removeUnder }),
            waitMs,
          }
        : request.op === "follow"
          ? { ...request, waitMs }
          : request;
    job.generation = generation;
    job.orphaned = false;
    waiter.ids.push(id);
    this.#waiters.set(id, waiter);
    let sent = false;
    try {
      sent = send(JSON.stringify({ t: "job", id, ...again }));
    } catch {
      // A transport closing between its state check and the send: as one that is not there.
    }
    if (!sent) {
      // Gone again already: wait for the next connection as for the first.
      job.orphaned = true;
      this.#failAt(
        waiter,
        Date.now() + this.#reconnectMs,
        () =>
          new RemoteError(
            "disconnected",
            disconnectedMessage(this.#reconnectMs),
          ),
      );
      return;
    }
    this.#failAt(
      waiter,
      Date.now() + waitMs + this.#fileOpTimeoutMs,
      () =>
        new RemoteError(
          "timeout",
          "No response from the computer. The connection may have been lost.",
        ),
    );
  }

  /** Cancel an exec, including one whose request has not arrived yet. */
  cancel(id: string): void {
    const now = Date.now();
    for (const [key, until] of this.#cancelled) {
      if (until < now) this.#cancelled.delete(key);
    }
    this.#cancelled.set(id, now + MAX_EXEC_TIMEOUT_MS + this.#execGraceMs);
    const waiter = this.#waiters.get(id);
    if (waiter?.kind === "exec") {
      this.#settle(id);
      waiter.reject(new RemoteError("aborted", "Command aborted."));
    }
    // Best effort while disconnected: the daemon still ends the command at its deadline.
    try {
      this.#send(JSON.stringify({ t: "exec_cancel", id }));
    } catch {
      // A transport closing between its state check and the send must not break this.
    }
  }

  exec(
    command: string,
    options?: {
      cwd?: string;
      env?: Record<string, string>;
      timeoutMs?: number;
      /** The caller's id for it, to cancel it by. */
      requestId?: string;
    },
  ): Promise<RemoteExecResult> {
    const timeoutMs = Math.min(
      options?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
      MAX_EXEC_TIMEOUT_MS,
    );
    const id = options?.requestId ?? this.#nextId();
    const cancelledUntil = this.#cancelled.get(id);
    if (cancelledUntil !== undefined) {
      if (cancelledUntil >= Date.now())
        return Promise.reject(new RemoteError("aborted", "Command aborted."));
      this.#cancelled.delete(id);
    }
    const frame = JSON.stringify({
      t: "exec",
      id,
      command,
      ...(options?.cwd ? { cwd: options.cwd } : {}),
      ...(options?.env ? { env: options.env } : {}),
      timeoutMs,
    });
    const waited = this.#wait<RemoteExecResult>(
      id,
      "exec",
      timeoutMs + this.#execGraceMs,
      `No result after ${Math.round(timeoutMs / 1000)}s. The command may still be running, or the connection was lost.`,
    );
    if (!this.#send(frame)) {
      this.#settle(id);
      waited.catch(() => {});
      return Promise.reject(
        new RemoteError("offline", "The computer is offline."),
      );
    }
    return waited;
  }

  async readFile(
    path: string,
    maxBytes: number = REMOTE_FILE_CAP,
  ): Promise<Uint8Array> {
    const id = this.#nextId();
    const waited = this.#wait<Uint8Array>(
      id,
      "read",
      this.#fileOpTimeoutMs,
      "No response from the computer. The connection may have been lost.",
    );
    const waiter = this.#waiters.get(id);
    if (waiter !== undefined) waiter.maxBytes = maxBytes;
    if (!this.#send(JSON.stringify({ t: "read", id, path, maxBytes }))) {
      this.#settle(id);
      waited.catch(() => {});
      throw new RemoteError("offline", "The computer is offline.");
    }
    return waited;
  }

  async writeFile(path: string, bytes: Uint8Array): Promise<void> {
    if (bytes.length > REMOTE_FILE_CAP) {
      throw new RemoteError(
        "too_large",
        `${Math.round(bytes.length / (1024 * 1024))} MB is over the ${Math.round(REMOTE_FILE_CAP / (1024 * 1024))} MB limit for files on a paired computer.`,
      );
    }
    const id = this.#nextId();
    const waited = this.#wait<void>(
      id,
      "write",
      this.#fileOpTimeoutMs,
      "No response from the computer. The connection may have been lost.",
    );
    // Each frame is made as it is sent, not all of them first: a file's base64 is never held
    // whole beside its bytes.
    const count = Math.max(1, Math.ceil(bytes.length / FILE_CHUNK_BYTES));
    const frame = (index: number): string => {
      if (index === 0)
        return JSON.stringify({
          t: "write_begin",
          id,
          path,
          size: bytes.length,
        });
      if (index === count + 1) return JSON.stringify({ t: "write_end", id });
      const seq = index - 1;
      const data = bytesToBase64(
        bytes.subarray(seq * FILE_CHUNK_BYTES, (seq + 1) * FILE_CHUNK_BYTES),
      );
      return JSON.stringify({ t: "write_chunk", id, seq, data });
    };
    for (let index = 0; index <= count + 1; index++) {
      if (!this.#send(frame(index))) {
        this.#settle(id);
        waited.catch(() => {});
        throw new RemoteError("offline", "The computer is offline.");
      }
    }
    return waited;
  }

  /** A file-system operation the daemon carries out without a shell. */
  async fs(
    request: Omit<FsFrame, "t" | "id">,
  ): Promise<FsResultFrame["value"]> {
    const id = this.#nextId();
    const waited = this.#wait<FsResultFrame["value"]>(
      id,
      "fs",
      this.#fileOpTimeoutMs,
      "No response from the computer. The connection may have been lost.",
    );
    if (!this.#send(JSON.stringify({ t: "fs", id, ...request }))) {
      this.#settle(id);
      waited.catch(() => {});
      throw new RemoteError("offline", "The computer is offline.");
    }
    return waited;
  }

  /**
   * A picture read for a model, made smaller on the machine; null where the daemon says to read
   * it as it is. Only a daemon that said `images` in its hello understands this.
   */
  async image(
    request: Omit<ImageFrame, "t" | "id">,
  ): Promise<ImageResultFrame["value"]> {
    const id = this.#nextId();
    const waited = this.#wait<ImageResultFrame["value"]>(
      id,
      "image",
      this.#fileOpTimeoutMs,
      "No response from the computer. The connection may have been lost.",
    );
    if (!this.#send(JSON.stringify({ t: "image", id, ...request }))) {
      this.#settle(id);
      waited.catch(() => {});
      throw new RemoteError("offline", "The computer is offline.");
    }
    return waited;
  }

  /**
   * Something to do with a job the daemon keeps going. One that follows a job waits as long as
   * it was told to, so the answer is given that long and a little more.
   */
  async job(request: Omit<JobFrame, "t" | "id">): Promise<unknown> {
    const id = this.#nextId();
    const waitMs = Math.min(
      Math.max(0, request.waitMs ?? 0),
      MAX_EXEC_TIMEOUT_MS,
    );
    const now = Date.now();
    const waited = this.#wait<unknown>(
      id,
      "job",
      waitMs + this.#fileOpTimeoutMs,
      "No response from the computer. The connection may have been lost.",
      {
        request: { ...request, waitMs },
        waitUntil: now + waitMs,
        // A connection that comes and goes is not followed for ever.
        hardUntil: now + waitMs + this.#fileOpTimeoutMs + this.#reconnectMs,
      },
    );
    if (!this.#send(JSON.stringify({ t: "job", id, ...request, waitMs }))) {
      this.#settle(id);
      waited.catch(() => {});
      throw new RemoteError("offline", "The computer is offline.");
    }
    return waited;
  }

  /** Something to do with a terminal. A read waits as long as it was told to, and a little more. */
  async term(request: Omit<TermFrame, "t" | "id">): Promise<unknown> {
    const id = this.#nextId();
    const waitMs = Math.min(
      Math.max(0, request.waitMs ?? 0),
      MAX_TERMINAL_WAIT_MS,
    );
    const waited = this.#wait<unknown>(
      id,
      "term",
      waitMs + this.#fileOpTimeoutMs,
      "No response from the computer. The connection may have been lost.",
    );
    if (!this.#send(JSON.stringify({ t: "term", id, ...request, waitMs }))) {
      this.#settle(id);
      waited.catch(() => {});
      throw new RemoteError("offline", "The computer is offline.");
    }
    return waited;
  }

  /**
   * Ask one of the machine's own ports. Resolves when it starts to answer; the body follows as
   * the daemon sends it. Cancelling the body tells the daemon to stop.
   */
  async http(request: {
    port: number;
    method: string;
    path: string;
    headers: [string, string][];
    body?: ReadableStream<Uint8Array> | null;
  }): Promise<TunnelAnswer> {
    const id = this.#nextId();
    const waited = this.#wait<TunnelAnswer>(
      id,
      "http",
      TUNNEL_HEAD_TIMEOUT_MS,
      `Port ${request.port} did not answer in time.`,
    );
    const offline = () => {
      this.#settle(id);
      waited.catch(() => {});
      return new RemoteError("offline", "The computer is offline.");
    };
    const headers = request.headers.filter(
      ([name]) => !HOP_BY_HOP_HEADERS.has(name.toLowerCase()),
    );
    const body = request.body ?? null;
    const head = {
      t: "http",
      id,
      port: request.port,
      method: request.method,
      path: request.path,
    };
    if (!this.#send(JSON.stringify({ ...head, headers, body: body !== null })))
      throw offline();
    if (body !== null) {
      // Sent as it is read, so a large upload is never held whole.
      void (async () => {
        let total = 0;
        const reader = body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.length;
            if (total > TUNNEL_BODY_CAP) throw new Error("too large");
            for (let at = 0; at < value.length; at += 256 * 1024) {
              const data = bytesToBase64(value.subarray(at, at + 256 * 1024));
              if (
                !this.#send(
                  JSON.stringify({ t: "http_body", id, data, last: false }),
                )
              )
                return;
            }
          }
          this.#send(
            JSON.stringify({ t: "http_body", id, data: "", last: true }),
          );
        } catch {
          this.#send(JSON.stringify({ t: "http_cancel", id }));
          this.#settle(id)?.reject(
            new RemoteError("too_large", "The request is over the size limit."),
          );
        }
      })();
    }
    return waited;
  }

  /**
   * Open a WebSocket to one of the machine's own ports. Resolves when the server there has
   * accepted it, and rejects when it has not.
   */
  async socket(request: {
    port: number;
    path: string;
    headers: [string, string][];
    protocols: string[];
  }): Promise<TunnelSocketAnswer> {
    const id = this.#nextId();
    const waited = this.#wait<TunnelSocketAnswer>(
      id,
      "ws",
      TUNNEL_HEAD_TIMEOUT_MS,
      `Port ${request.port} did not answer in time.`,
    );
    const headers = request.headers.filter(
      ([name]) => !HOP_BY_HOP_HEADERS.has(name.toLowerCase()),
    );
    if (!this.#send(JSON.stringify({ t: "ws", id, ...request, headers }))) {
      this.#settle(id);
      waited.catch(() => {});
      throw new RemoteError("offline", "The computer is offline.");
    }
    return waited;
  }

  #endSocket(id: string, code: number, reason: string): void {
    const controller = this.#sockets.get(id);
    if (controller === undefined) return;
    this.#sockets.delete(id);
    try {
      controller.enqueue({ close: true, code, reason });
      controller.close();
    } catch {
      // Nobody is reading any more.
    }
  }

  #endBody(id: string, failure?: Error): void {
    const body = this.#bodies.get(id);
    if (body === undefined) return;
    this.#bodies.delete(id);
    clearTimeout(body.timer);
    try {
      if (failure === undefined) body.controller.close();
      else body.controller.error(failure);
    } catch {
      // Already cancelled by whoever was reading.
    }
  }

  /**
   * Feed one raw socket message from the daemon. One that is not a frame of the protocol, field
   * by field, is dropped; so is one nobody waits for.
   */
  onFrame(raw: unknown): void {
    const frame = decodeDaemonFrame(raw);
    if (frame === null || !("id" in frame)) return;

    if (frame.t === "err") {
      this.#endBody(frame.id, new RemoteError(frame.code, frame.message));
      this.#settle(frame.id)?.reject(
        new RemoteError(frame.code, frame.message),
      );
      return;
    }
    if (frame.t === "term_result") {
      const waiter = this.#settle(frame.id);
      if (waiter?.kind === "term") waiter.resolve(frame.value);
      return;
    }
    if (frame.t === "ws_open") {
      const waiter = this.#settle(frame.id);
      const id = frame.id;
      const hangUp = (code?: number, reason?: string) => {
        if (!this.#sockets.delete(id)) return;
        this.#send(JSON.stringify({ t: "ws_close", id, code, reason }));
      };
      // Opened for somebody who stopped waiting: closed again.
      if (waiter?.kind !== "ws")
        return void this.#send(JSON.stringify({ t: "ws_close", id }));
      const events = new ReadableStream<TunnelSocketEvent>({
        start: (controller) => void this.#sockets.set(id, controller),
        cancel: () => hangUp(1001, "Nobody is listening"),
      });
      waiter.resolve({
        protocol: frame.protocol,
        events,
        send: (data, binary) => {
          if (!this.#sockets.has(id)) return;
          if (!this.#send(JSON.stringify({ t: "ws_data", id, data, binary }))) {
            this.#endSocket(id, 1001, "The computer went offline");
          }
        },
        close: (code, reason) => {
          const controller = this.#sockets.get(id);
          hangUp(code, reason);
          try {
            controller?.close();
          } catch {
            // Already ended.
          }
        },
      } satisfies TunnelSocketAnswer);
      return;
    }
    if (frame.t === "ws_data") {
      try {
        this.#sockets
          .get(frame.id)
          ?.enqueue({ data: frame.data, binary: frame.binary });
      } catch {
        // Nobody is reading any more.
      }
      return;
    }
    if (frame.t === "ws_close") {
      this.#endSocket(frame.id, frame.code ?? 1005, frame.reason ?? "");
      return;
    }
    if (frame.t === "http_head") {
      const waiter = this.#settle(frame.id);
      if (waiter?.kind !== "http") return;
      const id = frame.id;
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          const timer = setTimeout(() => {
            this.#send(JSON.stringify({ t: "http_cancel", id }));
            this.#endBody(
              id,
              new RemoteError("timeout", "The answer took too long."),
            );
          }, TUNNEL_TIMEOUT_MS);
          this.#bodies.set(id, { controller, timer });
        },
        cancel: () => {
          const held = this.#bodies.get(id);
          if (held !== undefined) clearTimeout(held.timer);
          this.#bodies.delete(id);
          this.#send(JSON.stringify({ t: "http_cancel", id }));
        },
      });
      waiter.resolve({ status: frame.status, headers: frame.headers, body });
      return;
    }
    if (frame.t === "http_chunk") {
      const body = this.#bodies.get(frame.id);
      if (body === undefined) return;
      if (frame.data !== "") body.controller.enqueue(base64ToBytes(frame.data));
      if (frame.last) this.#endBody(frame.id);
      return;
    }
    if (frame.t === "exec_result") {
      const waiter = this.#settle(frame.id);
      if (waiter?.kind === "exec") {
        waiter.resolve({
          stdout: frame.stdout,
          stderr: frame.stderr,
          exitCode: frame.exitCode,
        });
      }
      return;
    }
    if (frame.t === "file_chunk") {
      // Assembled on the live waiter; it is not settled until the last chunk.
      const waiter = this.#waiters.get(frame.id);
      if (waiter === undefined || waiter.kind !== "read") return;
      // Decoded as each arrives, so the base64 is let go of at once, and counted against the
      // most the read may take: a computer that sends more is refused without being held.
      const part = base64ToBytes(frame.data);
      waiter.chunks ??= new Map();
      waiter.chunks.set(frame.seq, part);
      waiter.received = (waiter.received ?? 0) + part.length;
      if (waiter.received > (waiter.maxBytes ?? REMOTE_FILE_CAP)) {
        // What else it sends of this read is not waited for, and is dropped as it arrives.
        this.#settle(frame.id);
        waiter.reject(
          new RemoteError(
            "too_large",
            "The file is larger than may be read from the computer.",
          ),
        );
        return;
      }
      if (!frame.last) return;
      this.#settle(frame.id);
      const bytes = new Uint8Array(waiter.received);
      const count = waiter.chunks.size;
      let offset = 0;
      for (let seq = 0; seq < count; seq++) {
        const chunk = waiter.chunks.get(seq);
        if (chunk === undefined) {
          waiter.reject(
            new RemoteError("io", "The file transfer arrived incomplete."),
          );
          return;
        }
        bytes.set(chunk, offset);
        offset += chunk.length;
        // Each chunk is let go of once it is copied.
        waiter.chunks.delete(seq);
      }
      waiter.resolve(bytes);
      return;
    }
    if (frame.t === "fs_result") {
      const waiter = this.#settle(frame.id);
      if (waiter?.kind === "fs") waiter.resolve(frame.value);
      return;
    }
    if (frame.t === "image_result") {
      const waiter = this.#settle(frame.id);
      if (waiter?.kind === "image") waiter.resolve(frame.value);
      return;
    }
    if (frame.t === "job_result") {
      const waiter = this.#waiters.get(frame.id);
      if (waiter?.kind !== "job") return;
      const job = waiter.job;
      if (job !== undefined && isLost(frame.value)) {
        // Asked twice, one ask may find nothing because the other just saw the job end and
        // removed it (see LOST_GRACE_MS): the other is given a moment to say how it ended.
        this.#waiters.delete(frame.id);
        waiter.ids = waiter.ids.filter((each) => each !== frame.id);
        job.held = frame.value;
        if (waiter.ids.some((each) => this.#waiters.get(each) === waiter)) {
          clearTimeout(waiter.timer);
          waiter.timer = setTimeout(() => {
            this.#drop(waiter);
            waiter.resolve(job.held);
          }, LOST_GRACE_MS);
          return;
        }
        this.#drop(waiter);
        waiter.resolve(frame.value);
        return;
      }
      this.#drop(waiter);
      waiter.resolve(frame.value);
      return;
    }
    if (frame.t === "ok") {
      const waiter = this.#settle(frame.id);
      if (waiter?.kind === "write") waiter.resolve(undefined);
    }
  }
}

/** Whether a job's answer says there is no such job, or nothing can be known of it. */
function isLost(value: unknown): boolean {
  return (value as { state?: unknown } | null)?.state === "lost";
}
