// A thread's terminals, for the page's terminal drawer and its terminal tabs. The page names
// each terminal and attaches to it; the machine's daemon keeps the shell and its scroll-back,
// read by offset (`machines.terminalOpen`, `terminalRead`, `terminalWrite`, `terminalResize`,
// `terminalClose`, `terminalList`), so attaching again (a reload, another tab) replays what was
// printed and carries on from there. The page's screen of each terminal is kept here: the
// output, as the drawer draws it (`terminalOutput.ts`), and whether it runs.
import type { Terminal, TerminalOutput } from "@bb-box/agents-protocol";
import { createOrderedWrites } from "./ordered.ts";
import type { Call, Places } from "./places.ts";
import {
  appendOutput,
  EMPTY_TERMINAL_OUTPUT_STATE,
  resetOutput,
  type TerminalOutputState,
} from "./terminalOutput.ts";

/** A terminal, by the thread and the page's name for it. */
export type TerminalTarget = { threadId: string; terminalId: string };

/** How a terminal is started, where it is not open yet. */
export type TerminalLaunch = TerminalTarget & {
  /** The place the page started it in, as it names places (`dc://...`). Kept to be said back. */
  cwd?: string;
  worktreePath?: string | null;
  cols?: number;
  rows?: number;
  env?: Record<string, string>;
};

/** A terminal the page opened or attached to, as the drawer lists it. */
export type KnownTerminal = TerminalTarget & {
  /** The place it was started in, as the page named it; the machine's directory before that. */
  cwd: string;
  worktreePath: string | null;
  status: "running" | "exited";
  exitCode: number | null;
  /** When the page was last told of it (ISO). */
  updatedAt: string;
};

/** The page's screen of a terminal. */
export type TerminalScreen = {
  readonly output: TerminalOutputState;
  readonly status: "running" | "exited" | "error" | "closed";
  readonly error: string | null;
  readonly updatedAt: string | null;
  /** Moves with every change. */
  readonly version: number;
  /** Moves when the screen starts over from a fresh scroll-back. */
  readonly lifecycleVersion: number;
};

/** The most of a terminal's output a screen keeps. */
export const MAX_TERMINAL_SCREEN_BYTES = 512 * 1024;

export const EMPTY_TERMINAL_SCREEN: TerminalScreen = Object.freeze({
  output: EMPTY_TERMINAL_OUTPUT_STATE,
  status: "closed",
  error: null,
  updatedAt: null,
  version: 0,
  lifecycleVersion: 0,
});

let screenGeneration = 0;
/** A screen for a new attach: its output must not be taken for an older screen's by a renderer. */
export function freshTerminalScreen(): TerminalScreen {
  return {
    ...EMPTY_TERMINAL_SCREEN,
    output: { ...EMPTY_TERMINAL_OUTPUT_STATE, generation: ++screenGeneration },
  };
}

/** The screen showing a terminal's scroll-back afresh: what a (re)attach starts from. */
export function screenShowing(
  screen: TerminalScreen,
  scrollBack: string,
  running: boolean,
): TerminalScreen {
  return {
    output: resetOutput(screen.output, scrollBack, MAX_TERMINAL_SCREEN_BYTES),
    status: running ? "running" : "exited",
    error: null,
    updatedAt: new Date().toISOString(),
    version: screen.version + 1,
    // A screen that showed something before starts over.
    lifecycleVersion:
      screen.version === 0
        ? screen.lifecycleVersion
        : screen.lifecycleVersion + 1,
  };
}

/** The screen with what the terminal printed next. */
export function screenPrinted(
  screen: TerminalScreen,
  data: string,
): TerminalScreen {
  return {
    ...screen,
    output: appendOutput(screen.output, data, MAX_TERMINAL_SCREEN_BYTES),
    status: screen.status === "closed" ? "running" : screen.status,
    error: null,
    version: screen.version + 1,
  };
}

/** The screen of a terminal that has ended. */
export function screenEnded(screen: TerminalScreen): TerminalScreen {
  return {
    ...screen,
    status: "exited",
    error: null,
    version: screen.version + 1,
  };
}

/** The screen of a terminal that could not be shown. */
export function screenFailed(
  screen: TerminalScreen,
  message: string,
): TerminalScreen {
  return {
    ...screen,
    status: "error",
    error: message,
    version: screen.version + 1,
  };
}

/** How long one read waits for more output before asking again. */
const WAIT_MS = 15_000;
/** How long a read that got no answer at all waits before it is asked again, at most. */
const RETRY_MAX_MS = 15_000;

/** The machine's names are shorter and plainer than the page's may be. */
export function machineTerminalId(terminalId: string): string {
  if (/^[A-Za-z0-9_.-]{1,64}$/.test(terminalId)) return terminalId;
  let hash = 0x811c9dc5;
  for (let at = 0; at < terminalId.length; at++) {
    hash = Math.imul(hash ^ terminalId.charCodeAt(at), 0x01000193) >>> 0;
  }
  return `t-${hash.toString(36)}-${terminalId.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40)}`;
}

const bytesOf = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const sentence = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export type Terminals = ReturnType<typeof createTerminals>;

export function createTerminals(options: {
  call: Call;
  /** The status a refused call was answered with; undefined for one that got no answer at all. */
  statusOf(error: unknown): number | undefined;
  places: Places;
  /** Something was typed into one of a thread's terminals. */
  typed?(threadId: string): void;
}) {
  const { call, places } = options;
  const keyOf = (target: TerminalTarget) =>
    `${target.threadId}\n${target.terminalId}`;

  /** What the page knows of each terminal it opened or attached to. */
  let known: readonly KnownTerminal[] = [];
  /** What the page was told each terminal was started in. */
  const launched = new Map<
    string,
    { cwd: string; worktreePath: string | null }
  >();
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  const upsert = (target: TerminalTarget, terminal: Terminal) => {
    const shown = launched.get(keyOf(target));
    const entry: KnownTerminal = {
      threadId: target.threadId,
      terminalId: target.terminalId,
      cwd: shown?.cwd ?? terminal.cwd ?? "/",
      worktreePath: shown?.worktreePath ?? null,
      status: terminal.exit === null ? "running" : "exited",
      exitCode: terminal.exit?.code ?? null,
      updatedAt: new Date().toISOString(),
    };
    known = [...known.filter((one) => keyOf(one) !== keyOf(target)), entry];
    tell();
  };
  const forget = (target: TerminalTarget) => {
    launched.delete(keyOf(target));
    if (!known.some((one) => keyOf(one) === keyOf(target))) return;
    known = known.filter((one) => keyOf(one) !== keyOf(target));
    tell();
  };

  /** Open the terminal, or find it open, where the thread works. */
  const open = async (launch: TerminalLaunch): Promise<Terminal> => {
    const id = machineTerminalId(launch.terminalId);
    const place = await places.placeOfThread(launch.threadId);
    if (place === undefined)
      throw new Error("This thread has no machine to open a terminal on yet.");
    if (launch.cwd !== undefined) {
      launched.set(keyOf(launch), {
        cwd: launch.cwd,
        worktreePath: launch.worktreePath ?? null,
      });
    }
    const start = () =>
      call("machines.terminalOpen", {
        threadId: launch.threadId,
        terminalId: id,
        cols: launch.cols ?? 80,
        rows: launch.rows ?? 24,
        machine: place.machine,
        cwd: place.path,
        ...(launch.env === undefined ? {} : { env: launch.env }),
      }) as Promise<Terminal>;
    let terminal = await start();
    // One that has ended is still there to be read; starting again takes its place.
    if (terminal.exit !== null) {
      await close(launch).catch(() => {});
      terminal = await start();
    } else if (
      launch.cols !== undefined &&
      launch.rows !== undefined &&
      (terminal.cols !== launch.cols || terminal.rows !== launch.rows)
    ) {
      await resize(launch, launch.cols, launch.rows).catch(() => {});
    }
    upsert(launch, terminal);
    return terminal;
  };

  /** A terminal that is open already, or a refusal. */
  const find = async (target: TerminalTarget): Promise<Terminal> => {
    const id = machineTerminalId(target.terminalId);
    const { terminals } = (await call("machines.terminalList", {
      threadId: target.threadId,
    })) as {
      terminals: Terminal[];
    };
    const found = terminals.find((one) => one.terminalId === id);
    if (found === undefined) throw new Error("That terminal is not open.");
    return found;
  };

  const read = (target: TerminalTarget, after: number, waitMs: number) =>
    call("machines.terminalRead", {
      threadId: target.threadId,
      terminalId: machineTerminalId(target.terminalId),
      after,
      waitMs,
    }) as Promise<TerminalOutput>;

  const ordered = createOrderedWrites();
  /** Type into a terminal, in the order typed: see `createOrderedWrites`. */
  const write = (target: TerminalTarget, data: string): Promise<void> =>
    ordered(keyOf(target), data, async (batch) => {
      await call("machines.terminalWrite", {
        threadId: target.threadId,
        terminalId: machineTerminalId(target.terminalId),
        data: batch,
      });
    }).finally(() => options.typed?.(target.threadId));

  const resize = async (
    target: TerminalTarget,
    cols: number,
    rows: number,
  ): Promise<void> => {
    await call("machines.terminalResize", {
      threadId: target.threadId,
      terminalId: machineTerminalId(target.terminalId),
      cols,
      rows,
    });
  };

  const close = async (target: TerminalTarget): Promise<void> => {
    await call("machines.terminalClose", {
      threadId: target.threadId,
      terminalId: machineTerminalId(target.terminalId),
    });
  };

  /**
   * Show a terminal on a screen: `listener` is told the screen as it changes, from the
   * scroll-back on, until the returned function is called. With `observe` the terminal must be
   * open already (someone who may only read it); otherwise it is opened where it is not.
   */
  const attach = (
    launch: TerminalLaunch,
    listener: (screen: TerminalScreen) => void,
    attachOptions: { observe?: boolean } = {},
  ): (() => void) => {
    const controller = new AbortController();
    const ended = controller.signal;
    let screen = freshTerminalScreen();
    const show = (next: TerminalScreen) => {
      screen = next;
      if (!ended.aborted) listener(screen);
    };
    void (async () => {
      const terminal =
        attachOptions.observe === true
          ? await find(launch)
          : await open(launch);
      if (ended.aborted) return;
      const scrollBack = await read(launch, 0, 0);
      if (ended.aborted) return;
      show(
        screenShowing(
          screen,
          new TextDecoder().decode(bytesOf(scrollBack.data)),
          terminal.exit === null,
        ),
      );
      const decoder = new TextDecoder();
      let after = scrollBack.next;
      let delay = 500;
      while (!ended.aborted) {
        let piece: TerminalOutput;
        try {
          piece = await read(launch, after, WAIT_MS);
          delay = 500;
        } catch (error) {
          // A read that got no answer (the network) is asked again; a refusal ends the screen.
          if (options.statusOf(error) !== undefined) throw error;
          await new Promise((resolve) => setTimeout(resolve, delay));
          delay = Math.min(delay * 2, RETRY_MAX_MS);
          continue;
        }
        if (ended.aborted) return;
        after = piece.next;
        const data = decoder.decode(bytesOf(piece.data), { stream: true });
        if (data !== "") show(screenPrinted(screen, data));
        if (piece.exit !== null) {
          show(screenEnded(screen));
          upsert(launch, { ...terminal, exit: piece.exit });
          return;
        }
      }
    })().catch((error: unknown) => {
      show(screenFailed(screen, sentence(error)));
    });
    return () => controller.abort();
  };

  return {
    attach,
    /** Open a terminal where it is not open yet. */
    open: (launch: TerminalLaunch) => open(launch).then(() => undefined),
    write,
    resize,
    /** End a terminal, and forget it. */
    async close(target: TerminalTarget): Promise<void> {
      await close(target).catch(() => {});
      forget(target);
    },
    /** The terminals the page opened or attached to, in the order it was told of them. */
    known: (): readonly KnownTerminal[] => known,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
