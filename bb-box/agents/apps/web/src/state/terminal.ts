// agents: a thread's terminals as atoms, over the page's panels (`@bb-box/agents-client`'s
// `createTerminals`: the machines plugin's terminal operations). Each terminal on screen reads
// its screen (`terminalScreenAtom`); the drawer lists the terminals the page opened or attached
// to (`knownTerminalsAtom`); typing, resizing, opening and closing are commands.
import type {
  KnownTerminal,
  TerminalLaunch,
  TerminalScreen,
  TerminalTarget,
} from "@bb-box/agents-client/panels";
import { EMPTY_TERMINAL_SCREEN } from "@bb-box/agents-client/panels";
import {
  type AtomCommand,
  type AtomCommandConcurrency,
  type AtomCommandResult,
  createAtomCommandScheduler,
} from "~/model/state/atomCommand";
import type { ThreadId } from "@bb-box/agents-shared/types";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";

import { threadPanels } from "./panels";

/**
 * A terminal as the drawer lists it: the page's own record of it, with the name the drawer
 * shows for one it knows of ("Terminal") and whether a process runs in it besides the shell,
 * which the machine does not say.
 */
export interface TerminalSummary extends KnownTerminal {
  readonly label: string;
  readonly hasRunningSubprocess: boolean;
}

/** A terminal's screen, with what the page knows of it. */
export interface TerminalSessionState extends TerminalScreen {
  readonly summary: TerminalSummary | null;
  readonly hasRunningSubprocess: boolean;
}

export interface KnownTerminalSessionTarget {
  readonly threadId: ThreadId;
  readonly terminalId: string;
}

export interface KnownTerminalSession {
  readonly target: KnownTerminalSessionTarget;
  readonly state: TerminalSessionState;
}

export const EMPTY_TERMINAL_SESSION_STATE = Object.freeze<TerminalSessionState>(
  {
    ...EMPTY_TERMINAL_SCREEN,
    summary: null,
    hasRunningSubprocess: false,
  },
);

function latestTimestamp(
  left: string | null,
  right: string | null,
): string | null {
  if (left === null) return right;
  if (right === null) return left;
  return Date.parse(left) >= Date.parse(right) ? left : right;
}

export function combineTerminalSessionState(
  summary: TerminalSummary | null,
  screen: TerminalScreen,
): TerminalSessionState {
  return {
    ...screen,
    summary,
    status:
      screen.version > 0 ? screen.status : (summary?.status ?? screen.status),
    hasRunningSubprocess: summary?.hasRunningSubprocess ?? false,
    updatedAt: latestTimestamp(summary?.updatedAt ?? null, screen.updatedAt),
  };
}

export function selectRunningSubprocessTerminalIds(
  sessions: ReadonlyArray<KnownTerminalSession>,
): ReadonlyArray<string> {
  return sessions
    .filter((session) => session.state.hasRunningSubprocess)
    .map((session) => session.target.terminalId);
}

const summaries = new WeakMap<KnownTerminal, TerminalSummary>();
const summaryOf = (known: KnownTerminal): TerminalSummary => {
  let summary = summaries.get(known);
  if (summary === undefined) {
    summary = { ...known, label: "Terminal", hasRunningSubprocess: false };
    summaries.set(known, summary);
  }
  return summary;
};

const signedOut = () =>
  AsyncResult.failure(
    Cause.fail(new Error("You are signed out. Sign in again.")),
  );

/** The terminals the page opened or attached to, in every thread. */
export const knownTerminalsAtom = Atom.make(
  (get): AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>, Error> => {
    let stop = () => {};
    let alive = true;
    get.addFinalizer(() => {
      alive = false;
      stop();
    });
    void threadPanels().then((panels) => {
      if (!alive) return;
      if (panels === undefined) return get.setSelf(signedOut());
      const update = () =>
        get.setSelf(
          AsyncResult.success(panels.terminals.known().map(summaryOf)),
        );
      stop = panels.terminals.subscribe(update);
      update();
    });
    return AsyncResult.initial(true);
  },
).pipe(Atom.keepAlive, Atom.withLabel("agents-terminals"));

/** How long a screen nobody shows keeps reading its terminal, for a quick return to it. */
const SCREEN_IDLE_TTL_MS = 5 * 60_000;

const screenFamily = Atom.family((key: string) => {
  const { launch, observe } = JSON.parse(key) as {
    launch: TerminalLaunch;
    observe: boolean;
  };
  return Atom.make((get): TerminalScreen => {
    let stop = () => {};
    let alive = true;
    get.addFinalizer(() => {
      alive = false;
      stop();
    });
    void threadPanels().then((panels) => {
      if (!alive) return;
      if (panels === undefined) {
        return get.setSelf({
          ...EMPTY_TERMINAL_SCREEN,
          status: "error",
          error: "You are signed out. Sign in again.",
          version: 1,
        });
      }
      stop = panels.terminals.attach(launch, (screen) => get.setSelf(screen), {
        observe,
      });
    });
    return EMPTY_TERMINAL_SCREEN;
  }).pipe(
    Atom.setIdleTTL(SCREEN_IDLE_TTL_MS),
    Atom.withLabel(`agents-terminal:${key}`),
  );
});

/**
 * A terminal's screen, from its scroll-back on. Opened where it is not open yet; with `observe`
 * (someone who may only read the thread) it must be open already.
 */
export const terminalScreenAtom = (launch: TerminalLaunch, observe = false) =>
  screenFamily(JSON.stringify({ launch, observe }));

const failed = (error: unknown): AtomCommandResult<void, Error> =>
  AsyncResult.failure(
    Cause.fail(error instanceof Error ? error : new Error(String(error))),
  );

/** Opening, starting again and closing a thread's terminals go one at a time. */
const lifecycle = createAtomCommandScheduler();
const byThread = {
  mode: "serial" as const,
  key: (input: TerminalTarget) => input.threadId,
};
/** Of the sizes a terminal is given in a burst, only the last is sent. */
const resizes = createAtomCommandScheduler();

function terminalCommand<Input extends TerminalTarget>(
  label: string,
  run: (
    terminals: NonNullable<
      Awaited<ReturnType<typeof threadPanels>>
    >["terminals"],
    input: Input,
  ) => Promise<void>,
  schedule?: {
    scheduler: typeof lifecycle;
    concurrency: AtomCommandConcurrency<Input>;
  },
): AtomCommand<Input, void, Error> {
  const execute = async (
    input: Input,
  ): Promise<AtomCommandResult<void, Error>> => {
    try {
      const panels = await threadPanels();
      if (panels === undefined)
        return failed(new Error("You are signed out. Sign in again."));
      await run(panels.terminals, input);
      return AsyncResult.success(undefined);
    } catch (error) {
      return failed(error);
    }
  };
  return {
    label,
    run: (registry, input) =>
      schedule === undefined
        ? execute(input)
        : schedule.scheduler.schedule(
            registry,
            schedule.concurrency,
            input,
            () => execute(input),
          ),
  };
}

export const openTerminal = terminalCommand<TerminalLaunch>(
  "agents:terminal:open",
  (terminals, input) => terminals.open(input),
  { scheduler: lifecycle, concurrency: byThread },
);
export const writeTerminal = terminalCommand<
  TerminalTarget & { readonly data: string }
>("agents:terminal:write", (terminals, input) =>
  terminals.write(input, input.data),
);
export const resizeTerminal = terminalCommand<
  TerminalTarget & { readonly cols: number; readonly rows: number }
>(
  "agents:terminal:resize",
  (terminals, input) => terminals.resize(input, input.cols, input.rows),
  {
    scheduler: resizes,
    concurrency: {
      mode: "latest",
      key: (input) => JSON.stringify([input.threadId, input.terminalId]),
    },
  },
);
export const closeTerminal = terminalCommand<TerminalTarget>(
  "agents:terminal:close",
  (terminals, input) => terminals.close(input),
  { scheduler: lifecycle, concurrency: byThread },
);
