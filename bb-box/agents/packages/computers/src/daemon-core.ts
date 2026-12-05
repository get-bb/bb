import {
  base64ToBytes,
  bytesToBase64,
  chunkBytes,
  type DaemonErrorCode,
  DEFAULT_EXEC_TIMEOUT_MS,
  EXEC_STDIO_CAP,
  type FsFrame,
  HOP_BY_HOP_HEADERS,
  type HostFrame,
  type HttpFrame,
  IMAGE_RESULT_BYTES,
  type ImageFrame,
  type ImageLimits,
  type JobFrame,
  JOB_WATCH_EVERY_MS,
  MAX_EXEC_TIMEOUT_MS,
  MAX_JOB_WATCHES,
  parseFrame,
  REMOTE_FILE_CAP,
  type RemoteFileStat,
  type TermFrame,
  TUNNEL_BODY_CAP,
  TUNNEL_MESSAGE_CAP,
  TUNNEL_TIMEOUT_MS,
  type WsFrame,
} from "@bb-box/agents-protocol";
import type { SandboxJobs } from "@bb-box/agents-sandbox";
import { type TerminalBook, TerminalError } from "./terminals.ts";
import type { ShrunkImage } from "./node-image.ts";

/** A request to one of the machine's own ports, and its answer, bodies as they arrive. */
export type TunnelRequest = {
  port: number;
  method: string;
  path: string;
  headers: [string, string][];
  body: AsyncIterable<Uint8Array> | null;
  signal: AbortSignal;
};
export type TunnelResponse = {
  status: number;
  headers: [string, string][];
  body: AsyncIterable<Uint8Array>;
};

/** A WebSocket to one of the machine's own ports, as the daemon holds it. */
export type TunnelSocketRequest = {
  port: number;
  path: string;
  headers: [string, string][];
  protocols: string[];
  /** Each message the server on the port sends. */
  onMessage(data: Uint8Array | string): void;
  /** The server closed it, or it broke. Called once. */
  onClose(code: number, reason: string): void;
};
export type TunnelSocket = {
  /** The subprotocol the server chose, or the empty string. */
  protocol: string;
  send(data: Uint8Array | string): void;
  close(code?: number, reason?: string): void;
};

/** Bytes handed over one piece at a time, to whoever iterates. */
class Channel implements AsyncIterable<Uint8Array> {
  readonly #queue: Uint8Array[] = [];
  #done = false;
  #failure: Error | undefined;
  #wake: (() => void) | undefined;
  push(bytes: Uint8Array): void {
    this.#queue.push(bytes);
    this.#wake?.();
  }
  end(failure?: Error): void {
    this.#done = true;
    this.#failure = failure;
    this.#wake?.();
  }
  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
    for (;;) {
      const next = this.#queue.shift();
      if (next !== undefined) yield next;
      else if (this.#failure !== undefined) throw this.#failure;
      else if (this.#done) return;
      else await new Promise<void>((resolve) => (this.#wake = resolve));
    }
  }
}

/** What the daemon does to its machine, injected: Node in the real daemon, fakes in tests. */
export interface DaemonIO {
  /** Run a shell command. Resolves with capped output; never rejects for a failing command. */
  exec(
    command: string,
    options: {
      cwd?: string;
      env: Record<string, string>;
      timeoutMs: number;
      signal?: AbortSignal;
    },
  ): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  /** File size, or null when there is no such file. */
  statSize(path: string): Promise<number | null>;
  readFile(path: string): Promise<Uint8Array>;
  /** Write, creating parent directories. */
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  /** The entry itself, not what a symlink points to; null when there is none. */
  stat(path: string): Promise<RemoteFileStat | null>;
  list(path: string): Promise<(RemoteFileStat & { name: string })[]>;
  realpath(path: string): Promise<string>;
  mkdir(path: string, recursive: boolean): Promise<void>;
  remove(
    path: string,
    options: { recursive: boolean; force: boolean },
  ): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /**
   * Commands the daemon keeps going by itself, kept apart by `scope` for each agent that works
   * on the machine. Absent: the daemon cannot, and says so.
   */
  jobs?(scope: string): SandboxJobs;
  /** The terminals this daemon keeps. Absent: it cannot open one, and says so. */
  terminals?: TerminalBook;
  /**
   * Stop every job of every scope that runs, its log ended with `why`, and answer once they
   * are gone. Absent: nothing of the jobs is stopped this way.
   */
  stopJobs?(why: string): Promise<void>;
  /** Ask one of the machine's own ports, on 127.0.0.1. Absent: it cannot, and says so. */
  http?(request: TunnelRequest): Promise<TunnelResponse>;
  /** Open a WebSocket to one of the machine's own ports. Absent: it cannot, and says so. */
  ws?(request: TunnelSocketRequest): Promise<TunnelSocket>;
  /**
   * A picture made as small as it can be for a model to look at, or undefined where it is not
   * one this can prepare. Absent: the daemon prepares none, and says so.
   */
  prepareImage?(
    bytes: Uint8Array,
    limits: ImageLimits,
  ): ShrunkImage | undefined | Promise<ShrunkImage | undefined>;
  /** Record one thing the agent did on this machine. */
  audit(entry: Record<string, unknown>): void;
}

/** A failed file operation's errno, as an error code the host understands. */
function errorCode(error: unknown): DaemonErrorCode {
  switch ((error as { code?: string } | undefined)?.code) {
    case "ENOENT":
      return "not_found";
    case "ENOTDIR":
      return "not_directory";
    case "EISDIR":
      return "is_directory";
    case "EACCES":
    case "EPERM":
      return "permission_denied";
    case "ENOTEMPTY":
    case "EEXIST":
    case "EINVAL":
      return "invalid";
    default:
      return "io";
  }
}

const MUTATING_FS_OPS = new Set<FsFrame["op"]>(["mkdir", "remove", "rename"]);

type PendingWrite = {
  path: string;
  size: number;
  chunks: Map<number, string>;
  startedAt: number;
};

const OUTBOX_CAP = 100;
/** A chunked write that never finished is dropped after this long. */
const WRITE_ASSEMBLY_TTL_MS = 120_000;

export type DaemonCoreOptions = {
  /** Refuse commands and writes; the agent may only read files. Decided by the machine's owner. */
  readonly readOnly?: boolean;
  /** Called when the host says there may be a newer daemon to become. */
  readonly onUpdate?: () => void;
  readonly now?: () => number;
  /** How often watched jobs are looked at. For tests. */
  readonly watchEveryMs?: number;
};

/**
 * The daemon side of the protocol, independent of any transport. It carries out host frames
 * against the injected IO and sends results back.
 *
 * A result that cannot be sent because the socket is down waits in a bounded outbox and is flushed
 * on reconnect. Closing the laptop lid mid-build means the build finishes, the result waits here,
 * and the host gets it on reconnect if it is still inside its deadline.
 */
export class DaemonCore {
  readonly #outbox: string[] = [];
  readonly #writes = new Map<string, PendingWrite>();
  /** Commands running now, to stop when the host cancels one. */
  readonly #execs = new Map<string, AbortController>();
  /** Which start of the host this daemon has heard from (`host`). */
  #boot: string | undefined;
  /** WebSockets to the machine's ports that are open. */
  readonly #sockets = new Map<string, TunnelSocket>();
  /** Requests through the tunnel that are under way: how to stop each, and its body's way in. */
  readonly #tunnels = new Map<
    string,
    { abort: AbortController; body: Channel | null; sent: number }
  >();
  #working = 0;
  /** Jobs the host asked to be told the end of, by scope and job: `${scope}\n${job}`. */
  readonly #watched = new Map<string, { scope: string; job: string }>();
  #watchTimer: ReturnType<typeof setInterval> | undefined;
  #watchLooking = false;
  readonly #watchEveryMs: number;
  readonly #io: DaemonIO;
  readonly #send: (frame: string) => boolean;
  readonly #readOnly: boolean;
  readonly #onUpdate: (() => void) | undefined;
  readonly #now: () => number;

  /** @param send Deliver one frame to the socket; false means not connected. */
  constructor(
    io: DaemonIO,
    send: (frame: string) => boolean,
    options: DaemonCoreOptions = {},
  ) {
    this.#io = io;
    this.#send = send;
    this.#readOnly = options.readOnly ?? false;
    this.#onUpdate = options.onUpdate;
    this.#now = options.now ?? Date.now;
    this.#watchEveryMs = options.watchEveryMs ?? JOB_WATCH_EVERY_MS;
  }

  /** How many jobs are watched for their end. */
  get watchCount(): number {
    return this.#watched.size;
  }

  /**
   * End the commands and terminals running here: they are their host's only while it runs,
   * and it is gone, or another start of it is here that never heard of them. Jobs carry on.
   */
  endCommands(): void {
    for (const controller of this.#execs.values()) controller.abort();
    this.#io.terminals?.closeAll();
  }

  /** End everything started here, jobs included (`why` ends each job's log). */
  async stopAll(why: string): Promise<void> {
    this.endCommands();
    await this.#io.stopJobs?.(why);
  }

  /** Stop watching jobs: the daemon is going away. A new one is told again what to watch. */
  close(): void {
    clearInterval(this.#watchTimer);
    this.#watchTimer = undefined;
    this.#watched.clear();
  }

  /**
   * Watch jobs for their end. The machine is looked at here, every couple of seconds, so that
   * the host need not keep asking: it is told once with a `job_end`, buffered while offline.
   * A job that ended already, or that there is nothing of, is told of at the next look.
   */
  #watch(scope: string, jobs: readonly string[]): void {
    for (const job of jobs) {
      if (this.#watched.size >= MAX_JOB_WATCHES) break;
      this.#watched.set(`${scope}\n${job}`, { scope, job });
    }
    if (this.#watched.size === 0 || this.#watchTimer !== undefined) return;
    const timer = setInterval(
      () => void this.#lookAtWatched(),
      this.#watchEveryMs,
    );
    // Watching is never a reason for the daemon to stay up.
    (timer as { unref?: () => void }).unref?.();
    this.#watchTimer = timer;
    void this.#lookAtWatched();
  }

  async #lookAtWatched(): Promise<void> {
    if (this.#watchLooking) return;
    this.#watchLooking = true;
    try {
      const byScope = new Map<string, string[]>();
      for (const { scope, job } of this.#watched.values()) {
        const jobs = byScope.get(scope);
        if (jobs === undefined) byScope.set(scope, [job]);
        else jobs.push(job);
      }
      // Scopes are apart from each other: each is looked at while the others are.
      await Promise.all(
        [...byScope].map(async ([scope, jobs]) => {
          let found: Record<string, { state: string }>;
          try {
            found = ((await this.#io.jobs?.(scope).check(jobs)) ??
              {}) as typeof found;
          } catch {
            // A job that cannot be named, or a machine that cannot be looked at now: looked at
            // again next time, and given up on only when it cannot be named.
            for (const job of jobs) {
              if (!/^[A-Za-z0-9_-]+$/.test(job))
                this.#watched.delete(`${scope}\n${job}`);
            }
            return;
          }
          for (const job of jobs) {
            const value = found[job];
            if (value === undefined || value.state === "running") continue;
            if (!this.#watched.delete(`${scope}\n${job}`)) continue;
            this.#sendOrBuffer(
              JSON.stringify({ t: "job_end", scope, job, value }),
            );
          }
        }),
      );
    } finally {
      this.#watchLooking = false;
      if (this.#watched.size === 0) {
        clearInterval(this.#watchTimer);
        this.#watchTimer = undefined;
      }
    }
  }

  get outboxSize(): number {
    return this.#outbox.length;
  }

  /** Whether something the host asked for is still being done, or a file is half arrived. */
  get busy(): boolean {
    return this.#working > 0 || this.#writes.size > 0;
  }

  /** Count a piece of work as under way until it ends. */
  #track(work: Promise<void>): void {
    this.#working++;
    void work.finally(() => this.#working--).catch(() => {});
  }

  /** The socket connected or reconnected: flush buffered results in order. */
  onOpen(): void {
    // Whoever held the other end of a WebSocket was on the connection that is gone.
    for (const [id, held] of this.#sockets) {
      this.#sockets.delete(id);
      try {
        held.close(1001, "The link went away");
      } catch {
        // Already closing.
      }
    }
    while (this.#outbox.length > 0) {
      if (!this.#send(this.#outbox[0]!)) return;
      this.#outbox.shift();
    }
  }

  #sendOrBuffer(frame: string): void {
    if (this.#outbox.length > 0 || !this.#send(frame)) {
      this.#outbox.push(frame);
      // Bounded: drop the oldest. Whoever waited for a result that old has given up.
      while (this.#outbox.length > OUTBOX_CAP) this.#outbox.shift();
    }
  }

  #error(id: string, code: DaemonErrorCode, message: string): void {
    this.#sendOrBuffer(JSON.stringify({ t: "err", id, code, message }));
  }

  #refuse(id: string, what: string): void {
    this.#io.audit({ ts: this.#now(), kind: "refused", what });
    this.#error(
      id,
      "read_only",
      `This computer is paired read-only, so it will not ${what}.`,
    );
  }

  /** Feed one raw socket message from the host. Work runs detached. */
  onFrame(raw: unknown): void {
    const frame = parseFrame<HostFrame>(raw);
    if (frame === null) return;
    this.#collectStaleWrites();

    switch (frame.t) {
      case "exec_cancel":
        this.#execs.get(frame.id)?.abort();
        return;
      case "exec":
        if (this.#readOnly) return this.#refuse(frame.id, "run commands");
        this.#track(
          this.#exec(
            frame.id,
            frame.command,
            frame.cwd,
            frame.env ?? {},
            frame.timeoutMs,
          ),
        );
        return;
      case "read":
        this.#track(
          this.#read(frame.id, frame.path, frame.maxBytes ?? REMOTE_FILE_CAP),
        );
        return;
      case "image":
        this.#track(this.#image(frame));
        return;
      case "write_begin":
        if (this.#readOnly) return this.#refuse(frame.id, "write files");
        if (typeof frame.size !== "number" || frame.size > REMOTE_FILE_CAP) {
          this.#error(
            frame.id,
            "too_large",
            "The file is over the size limit for a paired computer.",
          );
          return;
        }
        this.#writes.set(frame.id, {
          path: frame.path,
          size: frame.size,
          chunks: new Map(),
          startedAt: this.#now(),
        });
        return;
      case "write_chunk":
        this.#writes.get(frame.id)?.chunks.set(frame.seq, frame.data);
        return;
      case "write_end":
        // A refused write_begin already answered; its trailing frames find no pending write.
        if (this.#readOnly) return;
        this.#track(this.#finishWrite(frame.id));
        return;
      case "fs":
        if (this.#readOnly && MUTATING_FS_OPS.has(frame.op)) {
          return this.#refuse(frame.id, "change files");
        }
        this.#track(this.#fs(frame));
        return;
      case "job":
        // Looking at a job, watching one and stopping one change nothing a read-only computer
        // protects. Removing one removes its folder.
        if (this.#readOnly && frame.op === "start")
          return this.#refuse(frame.id, "run commands");
        if (this.#readOnly && frame.op === "remove")
          return this.#refuse(frame.id, "remove jobs");
        this.#track(this.#job(frame));
        return;
      case "term":
        // A terminal is a shell: a computer that runs no commands opens none, and types into none.
        if (this.#readOnly && (frame.op === "open" || frame.op === "write")) {
          return this.#refuse(frame.id, "open a terminal");
        }
        this.#track(this.#term(frame));
        return;
      case "http":
        this.#track(this.#http(frame));
        return;
      case "http_body": {
        const tunnel = this.#tunnels.get(frame.id);
        if (tunnel === undefined || tunnel.body === null) return;
        const bytes = base64ToBytes(frame.data);
        tunnel.sent += bytes.length;
        if (tunnel.sent > TUNNEL_BODY_CAP) {
          tunnel.body.end(new Error("The request is over the size limit."));
          tunnel.abort.abort();
          return;
        }
        if (bytes.length > 0) tunnel.body.push(bytes);
        if (frame.last) tunnel.body.end();
        return;
      }
      case "http_cancel":
        this.#tunnels.get(frame.id)?.abort.abort();
        return;
      case "ws":
        this.#track(this.#ws(frame));
        return;
      case "ws_data": {
        const held = this.#sockets.get(frame.id);
        if (held === undefined) return;
        try {
          held.send(frame.binary ? base64ToBytes(frame.data) : frame.data);
        } catch {
          // Closing: the close is told when it comes.
        }
        return;
      }
      case "ws_close": {
        const held = this.#sockets.get(frame.id);
        this.#sockets.delete(frame.id);
        try {
          held?.close(frame.code, frame.reason);
        } catch {
          // A code a socket may not send: closed without one.
          held?.close();
        }
        return;
      }
      case "update":
        this.#onUpdate?.();
        return;
      case "revoked":
        // The transport reacts to the close code; nothing to do here.
        return;
      case "host":
        // A host that started again knows nothing of the commands and terminals of the one
        // before it: nobody is left to read or end them.
        if (this.#boot !== undefined && this.#boot !== frame.boot)
          this.endCommands();
        this.#boot = frame.boot;
        return;
      case "stop_all":
        this.#track(
          this.stopAll(frame.why).then(() =>
            this.#sendOrBuffer(JSON.stringify({ t: "ok", id: frame.id })),
          ),
        );
        return;
    }
  }

  async #exec(
    id: string,
    command: string,
    cwd: string | undefined,
    env: Record<string, string>,
    timeoutMs?: number,
  ): Promise<void> {
    const deadline = Math.min(
      timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
      MAX_EXEC_TIMEOUT_MS,
    );
    const startedAt = this.#now();
    const controller = new AbortController();
    this.#execs.set(id, controller);
    let result: { stdout: string; stderr: string; exitCode: number };
    try {
      result = await this.#io.exec(command, {
        cwd,
        env,
        timeoutMs: deadline,
        signal: controller.signal,
      });
    } catch (error) {
      result = {
        stdout: "",
        stderr: `The daemon could not run the command: ${(error as Error)?.message}`,
        exitCode: 1,
      };
    } finally {
      this.#execs.delete(id);
    }
    this.#io.audit({
      ts: startedAt,
      kind: "exec",
      command,
      exitCode: result.exitCode,
      ms: this.#now() - startedAt,
    });
    this.#sendOrBuffer(
      JSON.stringify({
        t: "exec_result",
        id,
        stdout: result.stdout.slice(0, EXEC_STDIO_CAP),
        stderr: result.stderr.slice(0, EXEC_STDIO_CAP),
        exitCode: result.exitCode,
      }),
    );
  }

  async #job(frame: JobFrame): Promise<void> {
    const jobs = this.#io.jobs?.(frame.scope);
    if (jobs === undefined) {
      return this.#error(
        frame.id,
        "bad_request",
        "This computer cannot keep a command running.",
      );
    }
    const follow = {
      waitMs: Math.min(Math.max(0, frame.waitMs ?? 0), MAX_EXEC_TIMEOUT_MS),
      ...(frame.removeUnder === undefined
        ? {}
        : { removeUnder: frame.removeUnder }),
    };
    try {
      let value: unknown = true;
      switch (frame.op) {
        case "start": {
          if (frame.job === undefined || frame.command === undefined) {
            return this.#error(
              frame.id,
              "bad_request",
              "start needs a job and a command.",
            );
          }
          this.#io.audit({
            ts: this.#now(),
            kind: "job",
            command: frame.command,
          });
          value = await jobs.start(
            {
              id: frame.job,
              command: frame.command,
              ...(frame.cwd === undefined ? {} : { cwd: frame.cwd }),
              ...(frame.env === undefined ? {} : { env: frame.env }),
              lifeMs: frame.lifeMs ?? DEFAULT_EXEC_TIMEOUT_MS,
            },
            follow,
          );
          break;
        }
        case "follow":
          if (frame.job === undefined) {
            return this.#error(frame.id, "bad_request", "follow needs a job.");
          }
          value = await jobs.follow(frame.job, {
            ...follow,
            from: frame.from ?? 0,
          });
          break;
        case "stop":
          if (frame.job === undefined) {
            return this.#error(frame.id, "bad_request", "stop needs a job.");
          }
          this.#io.audit({ ts: this.#now(), kind: "job_stop", job: frame.job });
          await jobs.stop(frame.job);
          break;
        case "check":
          value = await jobs.check(frame.jobs ?? []);
          break;
        case "remove":
          await jobs.remove(frame.jobs ?? []);
          break;
        case "watch":
          this.#watch(frame.scope, frame.jobs ?? []);
          value = { watching: true };
          break;
      }
      this.#sendOrBuffer(
        JSON.stringify({ t: "job_result", id: frame.id, value }),
      );
    } catch (error) {
      this.#error(
        frame.id,
        errorCode(error),
        (error as Error)?.message ?? String(error),
      );
    }
  }

  async #term(frame: TermFrame): Promise<void> {
    const book = this.#io.terminals;
    if (book === undefined) {
      return this.#error(
        frame.id,
        "bad_request",
        "This computer cannot open a terminal.",
      );
    }
    const term = frame.term ?? "";
    try {
      let value: unknown = true;
      switch (frame.op) {
        case "open":
          this.#io.audit({ ts: this.#now(), kind: "terminal", terminal: term });
          value = book.open(frame.scope, term, {
            ...(frame.cols === undefined ? {} : { cols: frame.cols }),
            ...(frame.rows === undefined ? {} : { rows: frame.rows }),
            ...(frame.cwd === undefined ? {} : { cwd: frame.cwd }),
            ...(frame.shell === undefined ? {} : { shell: frame.shell }),
            ...(frame.env === undefined ? {} : { env: frame.env }),
          });
          break;
        case "write":
          book.write(frame.scope, term, base64ToBytes(frame.data ?? ""));
          break;
        case "resize":
          value = book.resize(
            frame.scope,
            term,
            frame.cols ?? 0,
            frame.rows ?? 0,
          );
          break;
        case "close":
          book.close(frame.scope, term);
          break;
        case "read": {
          const { bytes, ...rest } = await book.read(frame.scope, term, {
            ...(frame.from === undefined ? {} : { from: frame.from }),
            ...(frame.waitMs === undefined ? {} : { waitMs: frame.waitMs }),
          });
          value = { ...rest, data: bytesToBase64(bytes) };
          break;
        }
        case "list":
          value = book.list(frame.scope);
          break;
        case "release":
          book.release(frame.scope);
          break;
      }
      this.#sendOrBuffer(
        JSON.stringify({ t: "term_result", id: frame.id, value }),
      );
    } catch (error) {
      const code = error instanceof TerminalError ? error.code : "io";
      this.#error(frame.id, code, (error as Error)?.message ?? String(error));
    }
  }

  /**
   * One request to a port of the machine's. What it answers is sent as it arrives and is never
   * kept for later: an answer that cannot be sent has nobody waiting for it.
   */
  async #http(frame: HttpFrame): Promise<void> {
    const ask = this.#io.http;
    if (ask === undefined) {
      return this.#error(
        frame.id,
        "bad_request",
        "This computer's ports cannot be reached.",
      );
    }
    if (!Number.isInteger(frame.port) || frame.port < 1 || frame.port > 65535) {
      return this.#error(frame.id, "bad_request", "That is not a port.");
    }
    const abort = new AbortController();
    const body = frame.body ? new Channel() : null;
    this.#tunnels.set(frame.id, { abort, body, sent: 0 });
    const timer = setTimeout(() => abort.abort(), TUNNEL_TIMEOUT_MS);
    const send = (value: object) => {
      if (!this.#send(JSON.stringify({ id: frame.id, ...value })))
        abort.abort();
    };
    let answered = false;
    try {
      const response = await ask({
        port: frame.port,
        method: frame.method,
        path: frame.path.startsWith("/") ? frame.path : `/${frame.path}`,
        headers: frame.headers.filter(
          ([name]) => !HOP_BY_HOP_HEADERS.has(name.toLowerCase()),
        ),
        body,
        signal: abort.signal,
      });
      answered = true;
      send({
        t: "http_head",
        status: response.status,
        headers: response.headers.filter(
          ([name]) => !HOP_BY_HOP_HEADERS.has(name.toLowerCase()),
        ),
      });
      let total = 0;
      for await (const bytes of response.body) {
        if (abort.signal.aborted) break;
        total += bytes.length;
        if (total > TUNNEL_BODY_CAP)
          throw new Error("The answer is over the size limit.");
        // In pieces that each fit a frame.
        for (let at = 0; at < bytes.length; at += 256 * 1024) {
          send({
            t: "http_chunk",
            data: bytesToBase64(bytes.subarray(at, at + 256 * 1024)),
            last: false,
          });
        }
      }
      send({ t: "http_chunk", data: "", last: true });
    } catch (error) {
      const refused = (error as { code?: string })?.code === "ECONNREFUSED";
      const message = refused
        ? `Nothing is listening on port ${frame.port}.`
        : `The request to port ${frame.port} failed: ${(error as Error)?.message ?? String(error)}`;
      // After the head, an error is the stream ending early.
      if (answered) send({ t: "err", code: "io", message });
      else send({ t: "err", code: refused ? "not_found" : "io", message });
    } finally {
      clearTimeout(timer);
      abort.abort();
      this.#tunnels.delete(frame.id);
    }
  }

  /**
   * A WebSocket to a port of the machine's, for as long as both ends keep it. Its messages are
   * sent as they come and never kept: one that cannot be sent ends it.
   */
  async #ws(frame: WsFrame): Promise<void> {
    const dial = this.#io.ws;
    if (dial === undefined) {
      return this.#error(
        frame.id,
        "bad_request",
        "This computer's ports cannot be reached.",
      );
    }
    if (!Number.isInteger(frame.port) || frame.port < 1 || frame.port > 65535) {
      return this.#error(frame.id, "bad_request", "That is not a port.");
    }
    const { id } = frame;
    const drop = (code: number, reason: string) => {
      const held = this.#sockets.get(id);
      this.#sockets.delete(id);
      try {
        held?.close(code, reason);
      } catch {
        // Already closing.
      }
    };
    try {
      const socket = await dial({
        port: frame.port,
        path: frame.path.startsWith("/") ? frame.path : `/${frame.path}`,
        headers: frame.headers.filter(
          ([name]) => !HOP_BY_HOP_HEADERS.has(name.toLowerCase()),
        ),
        protocols: frame.protocols,
        onMessage: (data) => {
          const binary = typeof data !== "string";
          if (data.length > TUNNEL_MESSAGE_CAP)
            return drop(1009, "Message too big");
          const sent = this.#send(
            JSON.stringify({
              t: "ws_data",
              id,
              data: binary ? bytesToBase64(data) : data,
              binary,
            }),
          );
          if (!sent) drop(1001, "The link went away");
        },
        onClose: (code, reason) => {
          if (!this.#sockets.delete(id)) return;
          this.#send(JSON.stringify({ t: "ws_close", id, code, reason }));
        },
      });
      this.#sockets.set(id, socket);
      if (
        !this.#send(
          JSON.stringify({ t: "ws_open", id, protocol: socket.protocol }),
        )
      ) {
        drop(1001, "The link went away");
      }
    } catch (error) {
      const refused = (error as { code?: string })?.code === "ECONNREFUSED";
      this.#error(
        id,
        refused ? "not_found" : "io",
        refused
          ? `Nothing is listening on port ${frame.port}.`
          : `No WebSocket could be opened to port ${frame.port}: ${(error as Error)?.message ?? String(error)}`,
      );
    }
  }

  async #read(id: string, path: string, maxBytes: number): Promise<void> {
    const megabytes = (bytes: number) => Math.round(bytes / (1024 * 1024));
    const size = await this.#io.statSize(path).catch(() => null);
    if (size === null)
      return this.#error(id, "not_found", `No such file: ${path}`);
    const cap = Math.min(maxBytes, REMOTE_FILE_CAP);
    if (size > cap) {
      return this.#error(
        id,
        "too_large",
        `${path} is ${megabytes(size)} MB, over the ${megabytes(cap)} MB limit.`,
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.#io.readFile(path);
    } catch (error) {
      return this.#error(
        id,
        "io",
        `Could not read ${path}: ${(error as Error)?.message}`,
      );
    }
    this.#io.audit({
      ts: this.#now(),
      kind: "read",
      path,
      bytes: bytes.length,
    });
    const chunks = chunkBytes(bytes);
    chunks.forEach((data, seq) => {
      this.#sendOrBuffer(
        JSON.stringify({
          t: "file_chunk",
          id,
          seq,
          data,
          last: seq === chunks.length - 1,
        }),
      );
    });
  }

  /**
   * A picture read for a model, prepared here so that the server is sent no more of it than the
   * model can see. Answers null for whatever is to be read as it is instead.
   */
  async #image(frame: ImageFrame): Promise<void> {
    const answer = (value: unknown) =>
      this.#sendOrBuffer(
        JSON.stringify({ t: "image_result", id: frame.id, value }),
      );
    const prepare = this.#io.prepareImage;
    if (prepare === undefined) return answer(null);
    const size = await this.#io.statSize(frame.path).catch(() => null);
    if (size === null)
      return this.#error(frame.id, "not_found", `No such file: ${frame.path}`);
    if (size > REMOTE_FILE_CAP) return answer(null);
    let bytes: Uint8Array;
    try {
      bytes = await this.#io.readFile(frame.path);
    } catch (error) {
      return this.#error(
        frame.id,
        "io",
        `Could not read ${frame.path}: ${(error as Error)?.message}`,
      );
    }
    this.#io.audit({
      ts: this.#now(),
      kind: "read",
      path: frame.path,
      bytes: bytes.length,
    });
    let prepared: ShrunkImage | undefined;
    try {
      prepared = await prepare(bytes, {
        maxEdge: frame.maxEdge,
        maxPixels: frame.maxPixels,
        maxBytes: Math.min(frame.maxBytes, IMAGE_RESULT_BYTES),
      });
    } catch {
      prepared = undefined;
    }
    if (prepared === undefined) return answer(null);
    const { bytes: made, ...rest } = prepared;
    answer({ ...rest, data: bytesToBase64(made) });
  }

  async #fs(frame: FsFrame): Promise<void> {
    try {
      let value: unknown = true;
      switch (frame.op) {
        case "stat":
          value = await this.#io.stat(frame.path);
          break;
        case "list":
          value = await this.#io.list(frame.path);
          break;
        case "realpath":
          value = await this.#io.realpath(frame.path);
          break;
        case "mkdir":
          await this.#io.mkdir(frame.path, frame.recursive ?? false);
          break;
        case "remove":
          await this.#io.remove(frame.path, {
            recursive: frame.recursive ?? false,
            force: frame.force ?? false,
          });
          break;
        case "rename":
          if (frame.to === undefined)
            return this.#error(
              frame.id,
              "bad_request",
              "rename needs a destination.",
            );
          await this.#io.rename(frame.path, frame.to);
          break;
      }
      if (MUTATING_FS_OPS.has(frame.op)) {
        this.#io.audit({
          ts: this.#now(),
          kind: frame.op,
          path: frame.path,
          to: frame.to,
        });
      }
      this.#sendOrBuffer(
        JSON.stringify({ t: "fs_result", id: frame.id, value }),
      );
    } catch (error) {
      this.#error(
        frame.id,
        errorCode(error),
        (error as Error)?.message ?? String(error),
      );
    }
  }

  async #finishWrite(id: string): Promise<void> {
    const pending = this.#writes.get(id);
    this.#writes.delete(id);
    if (pending === undefined)
      return this.#error(id, "bad_request", "The write was never started.");
    const parts: Uint8Array[] = [];
    for (let seq = 0; seq < pending.chunks.size; seq++) {
      const data = pending.chunks.get(seq);
      if (data === undefined)
        return this.#error(id, "io", "The file transfer arrived incomplete.");
      parts.push(base64ToBytes(data));
    }
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    if (total !== pending.size) {
      return this.#error(
        id,
        "io",
        `The file transfer was ${total} of ${pending.size} bytes.`,
      );
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.length;
    }
    try {
      await this.#io.writeFile(pending.path, bytes);
    } catch (error) {
      return this.#error(
        id,
        "io",
        `Could not write ${pending.path}: ${(error as Error)?.message}`,
      );
    }
    this.#io.audit({
      ts: this.#now(),
      kind: "write",
      path: pending.path,
      bytes: total,
    });
    this.#sendOrBuffer(JSON.stringify({ t: "ok", id }));
  }

  #collectStaleWrites(): void {
    const cutoff = this.#now() - WRITE_ASSEMBLY_TTL_MS;
    for (const [id, pending] of this.#writes) {
      if (pending.startedAt < cutoff) this.#writes.delete(id);
    }
  }
}
