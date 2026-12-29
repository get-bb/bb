import { type Client, type Terminals, sliceUtf16Head } from "@get-bb/plugin";
import type {
  TerminalEnd,
  TerminalKeeper,
  TerminalRecord,
  TerminalScope,
  TerminalShells,
} from "@get-bb/plugin/experimental";
import { HttpError } from "@get-bb/plugin/server";
import type { TerminalStore } from "./store.js";

type Api = Client<typeof Terminals>;
type Session = Awaited<ReturnType<Api["get"]>>;
type Request = Parameters<Api["create"]>[0];

const CLOSE_TIMEOUT_MS = 5_000;
const NOT_RUNNING = "Terminal session is not running";
const OUTPUT_DISCARDED =
  "The host no longer has the output of this exited terminal. Hosts keep terminal output for 30 minutes after a terminal exits, so read it sooner or run the command again.";
const OUTPUT_HOST_GONE =
  "The host session that ran this terminal is no longer connected, so its output is gone. Hosts keep terminal output for 30 minutes after a terminal exits and lose it when the host daemon restarts.";

interface Closing {
  readonly reason: TerminalEnd["reason"];
  readonly done: Promise<TerminalRecord>;
  resolve(terminal: TerminalRecord): void;
  reject(error: Error): void;
}

export interface TerminalListEnv {
  readonly store: TerminalStore;
  readonly shells: Client<typeof TerminalShells>;
  readonly log: { warn(message: string, ...rest: unknown[]): void };
  readonly signal: AbortSignal;
  typed(terminal: Session): void;
  readonly closeTimeoutMs?: number;
}

function httpError(status: number, code: string, message: string) {
  return new HttpError({ status, code, message, body: { code, message } });
}

const notFound = () =>
  httpError(404, "terminal_not_found", "Terminal session not found");
const notConnected = () =>
  httpError(502, "host_disconnected", "Host is not connected");
const codeOf = (error: unknown) =>
  error instanceof HttpError ? error.code : null;

function toSession({ connectionId: _, ...session }: TerminalRecord): Session {
  return session;
}

function commandTitle(command: string): string {
  const title = command.trim().replace(/\s+/g, " ");
  return title.length <= 80 ? title : `${sliceUtf16Head(title, 77)}...`;
}

function firstTitle({ start, title }: Request, before: number): string {
  if (title !== undefined) return title.trim();
  if (start?.mode === "command") return commandTitle(start.command);
  if (start?.mode === "argv") return commandTitle(start.argv.join(" "));
  return `Terminal ${before + 1}`;
}

function checkedTitle(title: string): string {
  const checked = title.trim();
  if (checked.length < 1 || checked.length > 200)
    throw httpError(
      400,
      "invalid_request",
      "A terminal title has 1 to 200 characters",
    );
  return checked;
}

function restartScope(terminal: TerminalRecord): TerminalScope {
  if (terminal.threadId !== null)
    return { kind: "thread", threadId: terminal.threadId };
  if (terminal.environmentId !== null)
    return { kind: "environment", environmentId: terminal.environmentId };
  return {
    kind: "host_path",
    hostId: terminal.hostId,
    cwd: terminal.initialCwd === "~" ? null : terminal.initialCwd,
  };
}

export function createTerminalList({
  store,
  shells,
  log,
  signal,
  typed,
  closeTimeoutMs = CLOSE_TIMEOUT_MS,
}: TerminalListEnv): { api: Api; keeper: TerminalKeeper } {
  const closing = new Map<string, Closing>();
  const restarting = new Map<string, Promise<Session>>();

  function find(terminalId: string): TerminalRecord {
    const terminal = store.find(terminalId);
    if (terminal === null) throw notFound();
    return terminal;
  }

  function running(terminalId: string): TerminalRecord {
    const terminal = find(terminalId);
    if (terminal.status !== "running")
      throw httpError(409, "terminal_not_running", NOT_RUNNING);
    return terminal;
  }

  const keeper: TerminalKeeper = {
    open: store.open,
    find: store.find,
    type(terminalId, dataBase64) {
      const first = store.type(terminalId);
      if (first) shells.changed(first);
      const terminal = first ?? store.find(terminalId);
      if (terminal === null || !shells.input(terminal, dataBase64))
        return false;
      if (dataBase64 !== "") typed(toSession(terminal));
      return true;
    },
    resize(terminalId, size) {
      const changed = store.resize(terminalId, size);
      if (changed) shells.changed(changed);
      const terminal = changed ?? store.find(terminalId);
      return terminal !== null && shells.resize(terminal, size);
    },
    exited(terminalId, end) {
      const terminal = store.exit(terminalId, end);
      if (terminal === null) return;
      closing.get(terminalId)?.resolve(terminal);
      shells.ended(terminal, end);
    },
    lost(terminalId) {
      const terminal = store.lose(terminalId);
      if (terminal === null) return;
      closing
        .get(terminalId)
        ?.reject(
          httpError(
            502,
            "host_disconnected",
            "Host disconnected while closing terminal session",
          ),
        );
      shells.changed(terminal);
    },
    resumed(terminalId, connectionId) {
      const terminal = store.resume(terminalId, connectionId);
      if (terminal) shells.changed(terminal);
    },
  };

  function endStart(
    terminalId: string,
    reason: TerminalEnd["reason"],
    message: string,
  ) {
    keeper.exited(terminalId, {
      reason,
      exitCode: null,
      code: "terminal_open_failed",
      message,
    });
  }

  async function create(request: Request): Promise<Session> {
    const { id, scope, cols, rows, start } = request;
    if (id !== undefined && store.find(id) !== null)
      throw httpError(
        409,
        "terminal_id_conflict",
        `Terminal session ${id} already exists`,
      );
    const place = shells.place(request);
    const { connectionId, terminalId } = place;
    const title = firstTitle(request, store.count(scope));
    store.create(place, title, { cols, rows });

    let started;
    try {
      started = await shells.open(terminalId, { scope, cols, rows, start });
    } catch (error) {
      const code = codeOf(error);
      const late = code === "terminal_open_timeout" || code === "server_moving";
      if (late) shells.close(terminalId, connectionId, "open-timeout");
      if (!signal.aborted && code !== "host_disconnected")
        endStart(
          terminalId,
          late ? "open-timeout" : "process-exit",
          error instanceof Error ? error.message : String(error),
        );
      throw error;
    }
    if (signal.aborted) {
      if (started) shells.close(terminalId, connectionId, "open-timeout");
      throw httpError(
        409,
        "terminal_open_cancelled",
        "Terminals restarted while this one was starting",
      );
    }
    if (started === null) {
      endStart(terminalId, "daemon-disconnect", "Host is not connected");
      throw httpError(
        502,
        "host_disconnected",
        `Host is not connected for terminal ${terminalId}`,
      );
    }
    const terminal = store.started(terminalId, connectionId, {
      ...started,
      title: request.title === undefined ? started.title : title,
    });
    if (terminal) {
      shells.changed(terminal);
      return toSession(terminal);
    }
    const finished = store.find(terminalId);
    if (
      finished?.status === "exited" &&
      finished.closeReason === "process-exit"
    )
      return toSession(finished);
    shells.close(
      terminalId,
      connectionId,
      finished?.closeReason ?? "daemon-disconnect",
    );
    throw httpError(
      409,
      "terminal_open_cancelled",
      "Terminal session was cancelled before it opened",
    );
  }

  function waitForExit({ id }: TerminalRecord, reason: TerminalEnd["reason"]) {
    let resolve!: Closing["resolve"];
    let reject!: Closing["reject"];
    const promise = new Promise<TerminalRecord>((settle, fail) => {
      resolve = settle;
      reject = fail;
    });
    const timer = setTimeout(() => {
      const message = "Timed out waiting for terminal process to exit";
      log.warn(`${message}: ${id}`);
      if (!signal.aborted)
        keeper.exited(id, {
          reason,
          exitCode: null,
          code: "terminal_close_timeout",
          message,
        });
      reject(httpError(504, "terminal_close_timeout", message));
    }, closeTimeoutMs);
    timer.unref?.();
    const done = promise.finally(() => {
      clearTimeout(timer);
      closing.delete(id);
    });
    const entry: Closing = { reason, done, resolve, reject };
    closing.set(id, entry);
    return entry;
  }

  async function close(
    terminal: TerminalRecord,
    mode: Parameters<Api["close"]>[1]["mode"],
  ): Promise<Session> {
    const { id, connectionId, status } = terminal;
    if (status === "exited") return toSession(terminal);
    if (mode === "if-clean" && terminal.lastUserInputAt !== null)
      return toSession(terminal);
    if (status === "disconnected" || connectionId === null) {
      keeper.exited(id, {
        reason: "user",
        exitCode: null,
        code: "terminal_closed",
        message: "Terminal session closed",
      });
      return toSession(store.find(id) ?? terminal);
    }
    const waiting = closing.get(id);
    if (waiting) return toSession(await waiting.done);
    const { done, reject } = waitForExit(terminal, "user");
    if (!shells.close(id, connectionId, "user")) reject(notConnected());
    return toSession(await done);
  }

  async function restart(terminalId: string): Promise<Session> {
    const terminal = find(terminalId);
    const next = await create({
      cols: terminal.cols,
      rows: terminal.rows,
      scope: restartScope(terminal),
      start: { mode: "shell" },
      title: terminal.title,
    });
    if (terminal.status === "exited") return next;
    try {
      await close(find(terminalId), "force");
    } catch (error) {
      const unused = store.find(next.id);
      if (unused)
        void close(unused, "force").catch((failure: unknown) =>
          log.warn(
            `Could not close ${next.id} after a restart failed`,
            failure,
          ),
        );
      throw error;
    }
    return next;
  }

  async function exitedOutput(
    terminal: TerminalRecord,
    options: Parameters<Api["output"]>[1],
  ) {
    try {
      return await shells.output(terminal, options);
    } catch (error) {
      const code = codeOf(error);
      if (code !== "terminal_not_found" && code !== "host_disconnected")
        throw error;
      throw httpError(
        409,
        "terminal_output_unavailable",
        code === "terminal_not_found" ? OUTPUT_DISCARDED : OUTPUT_HOST_GONE,
      );
    }
  }

  const api: Api = {
    async list({ scope, signal: caller }) {
      caller?.throwIfAborted();
      shells.check(scope);
      return { sessions: store.list(scope).map(toSession) };
    },
    async get(terminalId, options) {
      options?.signal?.throwIfAborted();
      return toSession(find(terminalId));
    },
    async create(request) {
      const initial = await create(request);
      return { id: initial.id, initial };
    },
    async rename(terminalId, title) {
      const renamed = store.rename(terminalId, checkedTitle(title));
      if (renamed === null) throw notFound();
      shells.changed(renamed);
      return toSession(renamed);
    },
    async input(terminalId, { dataBase64 }) {
      running(terminalId);
      if (!keeper.type(terminalId, dataBase64)) throw notConnected();
      return toSession(find(terminalId));
    },
    async resize(terminalId, { cols, rows }) {
      running(terminalId);
      if (!keeper.resize(terminalId, { cols, rows })) throw notConnected();
      return toSession(find(terminalId));
    },
    async output(terminalId, options) {
      const terminal = find(terminalId);
      if (terminal.status === "exited") return exitedOutput(terminal, options);
      if (terminal.status !== "running")
        throw httpError(
          409,
          "terminal_output_unavailable",
          "Terminal output is unavailable because the session is not running",
        );
      try {
        return await shells.output(terminal, options);
      } catch (error) {
        const exited =
          codeOf(error) === "terminal_exited" ? store.find(terminalId) : null;
        if (exited?.status !== "exited") throw error;
        return exitedOutput(exited, options);
      }
    },
    restart(terminalId) {
      const current = restarting.get(terminalId);
      if (current) return current;
      const next = restart(terminalId).finally(() =>
        restarting.delete(terminalId),
      );
      restarting.set(terminalId, next);
      return next;
    },
    close: async (terminalId, { mode }) => close(find(terminalId), mode),
  };
  return { api, keeper };
}
