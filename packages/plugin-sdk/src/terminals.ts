import type { PluginBbSdk } from "@get-bb/plugin-sdk";
type Api = PluginBbSdk["terminals"];
type Args<K extends keyof Api> = Omit<Parameters<Api[K]>[0], "terminalId">;
type Session = Awaited<ReturnType<Api["get"]>>;
export interface Terminals {
  create(options: Parameters<Api["create"]>[0]): Promise<CreatedTerminal>;
  list: Api["list"];
  get(terminalId: string, options?: Args<"get">): Promise<Session>;
  rename(terminalId: string, title: Args<"rename">["title"]): Promise<Session>;
  resize(terminalId: string, options: Args<"resize">): Promise<Session>;
  input(terminalId: string, options: Args<"input">): Promise<Session>;
  output(
    terminalId: string,
    options?: Args<"output">,
  ): ReturnType<Api["output"]>;
  restart(terminalId: string): Promise<Session>;
  close(terminalId: string, options: Args<"close">): Promise<Session>;
}
export interface CreatedTerminal {
  readonly id: string;
  readonly initial: Session;
}

export interface AppTerminals {
  observe(
    terminalId: string,
  ): import("./client.js").Observable<
    import("./resources.js").ResourceSnapshot<Session>
  >;
  output: Terminals["output"];
}

type Request = Parameters<Api["create"]>[0];
export type TerminalScope = Request["scope"];
export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}
/** A terminal as the plugin that lists them stores it. */
export interface TerminalRecord extends Readonly<Session> {
  /** The connection to the machine that the shell runs behind. Null once the shell is gone. */
  readonly connectionId: string | null;
}
/** A checked request for a new terminal, and where its shell will run. */
export interface TerminalPlace {
  readonly terminalId: string;
  readonly threadId: string | null;
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly connectionId: string;
  readonly cwd: string;
}
export interface TerminalStarted extends TerminalSize {
  readonly cwd: string;
  readonly title: string;
}
export interface TerminalEnd {
  readonly reason: NonNullable<Session["closeReason"]>;
  readonly exitCode: number | null;
  /** Says why, to a window that is still attached. */
  readonly code: string;
  readonly message: string;
}
/** What the plugin that lists terminals does when bb tells it something. */
export interface TerminalKeeper {
  /** Every terminal that has not exited. */
  open(): readonly TerminalRecord[];
  find(terminalId: string): TerminalRecord | null;
  /** Someone typed. Send it to the shell, and return false when that fails. Empty when they typed while this plugin was away. */
  type(terminalId: string, dataBase64: string): boolean;
  /** A window changed size. Send it to the shell, and return false when that fails. */
  resize(terminalId: string, size: TerminalSize): boolean;
  exited(terminalId: string, end: TerminalEnd): void;
  /** The machine went away. Its shells may still run. */
  lost(terminalId: string): void;
  /** The machine came back and the shell still runs. */
  resumed(terminalId: string, connectionId: string): void;
}
/**
 * The shells behind bb's terminals. bb runs them, so they outlive a restart of
 * the plugin that lists them. A plugin that provides `Terminals` uses this.
 */
export interface TerminalShells {
  /** Hand bb the list of terminals. It counts while this plugin is the one that provides `Terminals`. */
  keep(keeper: TerminalKeeper): void;
  /** Terminals from before a plugin listed them, changed after `since` in milliseconds. */
  earlier(since: number): readonly TerminalRecord[];
  /** Throw a "not found" error when a thread, environment or machine does not exist. */
  check(scope: Parameters<Api["list"]>[0]["scope"]): void;
  /** Check a request and find where it would run. Throws when that machine is away. */
  place(request: Request): TerminalPlace;
  /** Start the shell of a new terminal. Null when the machine went away first. */
  open(
    terminalId: string,
    request: Omit<Request, "id" | "title">,
  ): Promise<TerminalStarted | null>;
  /** The next three return false when the machine is away. */
  input(terminal: TerminalRecord, dataBase64: string): boolean;
  resize(terminal: TerminalRecord, size: TerminalSize): boolean;
  close(
    terminalId: string,
    connectionId: string,
    reason: TerminalEnd["reason"],
  ): boolean;
  output(
    terminal: TerminalRecord,
    options?: Args<"output">,
  ): ReturnType<Api["output"]>;
  /** Show a changed terminal in every window. */
  changed(terminal: TerminalRecord): void;
  /** Tell every window that a terminal is over. */
  ended(
    terminal: TerminalRecord,
    why: Pick<TerminalEnd, "code" | "message">,
  ): void;
}
