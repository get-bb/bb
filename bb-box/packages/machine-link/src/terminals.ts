import {
  MAX_TERMINAL_WAIT_MS,
  MAX_TERMINALS,
  TERMINAL_READ_BYTES,
  TERMINAL_SCROLLBACK_BYTES,
  type TerminalInfo,
} from "./wire/index.ts";

/** A shell on a real tty, as whatever started it lets it be driven. */
export interface Pty {
  write(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
  /** End it, and everything it started. */
  kill(): void;
  onData(listener: (bytes: Uint8Array) => void): void;
  onExit(
    listener: (exit: { code: number | null; signal: string | null }) => void,
  ): void;
}

export type PtyOptions = {
  cols: number;
  rows: number;
  cwd?: string;
  shell?: string;
  env?: Record<string, string>;
};

/** What a read of a terminal answers, as bytes. */
export type TerminalChunk = {
  offset: number;
  bytes: Uint8Array;
  next: number;
  exit: TerminalInfo["exit"];
  cols: number;
  rows: number;
};

type Terminal = {
  info: TerminalInfo;
  pty: Pty;
  /** What it printed lately, oldest first. Together they start at byte `start`. */
  chunks: Uint8Array[];
  start: number;
  held: number;
  waiting: Set<() => void>;
  endedAt: number | null;
};

export class TerminalError extends Error {
  constructor(
    readonly code: "not_found" | "invalid",
    message: string,
  ) {
    super(message);
  }
}

export type TerminalBookOptions = {
  readonly spawn: (options: PtyOptions) => Pty;
  readonly scrollback?: number;
  readonly now?: () => number;
  /** A terminal that ended is remembered this long, for whoever comes back to see how. */
  readonly keepEndedMs?: number;
};

const clamp = (
  value: number | undefined,
  low: number,
  high: number,
  otherwise: number,
) =>
  Number.isFinite(value)
    ? Math.min(high, Math.max(low, Math.floor(value!)))
    : otherwise;

/**
 * The terminals a daemon keeps, by scope and name. Each keeps the last of what it printed, so
 * that a client which attaches late, or again after its connection dropped, is replayed from
 * the byte it had reached. Reading is asking: nothing is pushed, so nothing is lost when no
 * one is listening.
 */
export class TerminalBook {
  readonly #terminals = new Map<string, Terminal>();
  readonly #options: TerminalBookOptions;
  readonly #now: () => number;
  readonly #scrollback: number;

  constructor(options: TerminalBookOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#scrollback = options.scrollback ?? TERMINAL_SCROLLBACK_BYTES;
  }

  #key = (scope: string, id: string) => `${scope}\n${id}`;

  #get(scope: string, id: string): Terminal {
    const terminal = this.#terminals.get(this.#key(scope, id));
    if (terminal === undefined)
      throw new TerminalError("not_found", `No such terminal: ${id}`);
    return terminal;
  }

  #forgetEnded(): void {
    const cutoff = this.#now() - (this.#options.keepEndedMs ?? 600_000);
    for (const [key, terminal] of this.#terminals) {
      if (terminal.endedAt !== null && terminal.endedAt < cutoff)
        this.#terminals.delete(key);
    }
  }

  open(scope: string, id: string, options: Partial<PtyOptions>): TerminalInfo {
    this.#forgetEnded();
    const existing = this.#terminals.get(this.#key(scope, id));
    // Opening one that is open is attaching to it.
    if (existing !== undefined && existing.info.exit === null)
      return { ...existing.info };
    if (
      this.list(scope).filter((one) => one.exit === null).length >=
      MAX_TERMINALS
    ) {
      throw new TerminalError(
        "invalid",
        `${MAX_TERMINALS} terminals are open here already.`,
      );
    }
    const cols = clamp(options.cols, 2, 1000, 80);
    const rows = clamp(options.rows, 2, 1000, 24);
    const pty = this.#options.spawn({ ...options, cols, rows });
    const terminal: Terminal = {
      info: {
        id,
        cols,
        rows,
        cwd: options.cwd ?? null,
        next: 0,
        exit: null,
        startedAt: this.#now(),
      },
      pty,
      chunks: [],
      start: 0,
      held: 0,
      waiting: new Set(),
      endedAt: null,
    };
    const wake = () => {
      for (const waiter of Array.from(terminal.waiting)) waiter();
    };
    pty.onData((bytes) => {
      if (bytes.length === 0) return;
      terminal.chunks.push(bytes);
      terminal.held += bytes.length;
      terminal.info.next += bytes.length;
      // Whole chunks go first; a chunk larger than everything kept is cut at its front.
      while (terminal.held > this.#scrollback && terminal.chunks.length > 0) {
        const over = terminal.held - this.#scrollback;
        const first = terminal.chunks[0]!;
        const cut = Math.min(over, first.length);
        if (cut === first.length) terminal.chunks.shift();
        else terminal.chunks[0] = first.subarray(cut);
        terminal.held -= cut;
        terminal.start += cut;
      }
      wake();
    });
    pty.onExit((exit) => {
      if (terminal.info.exit !== null) return;
      terminal.info.exit = exit;
      terminal.endedAt = this.#now();
      wake();
    });
    this.#terminals.set(this.#key(scope, id), terminal);
    return { ...terminal.info };
  }

  write(scope: string, id: string, bytes: Uint8Array): void {
    const terminal = this.#get(scope, id);
    if (terminal.info.exit !== null)
      throw new TerminalError("invalid", "The terminal has ended.");
    terminal.pty.write(bytes);
  }

  resize(scope: string, id: string, cols: number, rows: number): TerminalInfo {
    const terminal = this.#get(scope, id);
    terminal.info.cols = clamp(cols, 2, 1000, terminal.info.cols);
    terminal.info.rows = clamp(rows, 2, 1000, terminal.info.rows);
    if (terminal.info.exit === null)
      terminal.pty.resize(terminal.info.cols, terminal.info.rows);
    return { ...terminal.info };
  }

  /** End a terminal and forget it. One that is already gone is not an error. */
  close(scope: string, id: string): void {
    const key = this.#key(scope, id);
    const terminal = this.#terminals.get(key);
    if (terminal === undefined) return;
    this.#terminals.delete(key);
    if (terminal.info.exit === null) {
      terminal.pty.kill();
      terminal.info.exit = { code: null, signal: "SIGHUP" };
    }
    for (const waiter of Array.from(terminal.waiting)) waiter();
  }

  /** What a terminal printed from byte `from` on, waiting up to `waitMs` for more or its end. */
  async read(
    scope: string,
    id: string,
    options: { from?: number; waitMs?: number; maxBytes?: number },
  ): Promise<TerminalChunk> {
    const terminal = this.#get(scope, id);
    const from = Math.max(0, Math.floor(options.from ?? 0));
    const waitMs = clamp(options.waitMs, 0, MAX_TERMINAL_WAIT_MS, 0);
    if (
      from >= terminal.info.next &&
      terminal.info.exit === null &&
      waitMs > 0
    ) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          terminal.waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        terminal.waiting.add(done);
      });
    }
    const offset = Math.min(Math.max(from, terminal.start), terminal.info.next);
    const most = clamp(
      options.maxBytes,
      1,
      TERMINAL_READ_BYTES,
      TERMINAL_READ_BYTES,
    );
    const bytes = new Uint8Array(Math.min(most, terminal.info.next - offset));
    let at = terminal.start;
    let filled = 0;
    for (const chunk of terminal.chunks) {
      if (filled === bytes.length) break;
      const skip = Math.max(0, offset + filled - at);
      if (skip < chunk.length) {
        const part = chunk.subarray(skip, skip + bytes.length - filled);
        bytes.set(part, filled);
        filled += part.length;
      }
      at += chunk.length;
    }
    const next = offset + bytes.length;
    return {
      offset,
      bytes,
      next,
      // The end is told once everything before it has been.
      exit: next >= terminal.info.next ? terminal.info.exit : null,
      cols: terminal.info.cols,
      rows: terminal.info.rows,
    };
  }

  list(scope: string): TerminalInfo[] {
    this.#forgetEnded();
    const prefix = `${scope}\n`;
    return [...this.#terminals]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, terminal]) => ({ ...terminal.info }));
  }

  /** End every terminal of a scope: its machine was let go of. */
  release(scope: string): void {
    for (const info of this.list(scope)) this.close(scope, info.id);
  }

  /** End every terminal there is: the daemon is going. */
  closeAll(): void {
    for (const [key, terminal] of this.#terminals) {
      if (terminal.info.exit === null) terminal.pty.kill();
      this.#terminals.delete(key);
    }
  }
}
