import {
  getEnvironment,
  getHost,
  getThread,
  listTerminalSessionsChangedSince,
} from "@bb/db";
import type { TerminalSession } from "@bb/server-contract";
import {
  closeTerminalRequestSchema,
  createTerminalRequestSchema,
  terminalInputRequestSchema,
  terminalOutputQuerySchema,
  terminalResizeRequestSchema,
  type CloseTerminalRequest,
  type CreateTerminalRequest,
  type TerminalInputRequest,
  type TerminalListQuery,
  type TerminalOutputQuery,
  type TerminalOutputResponse,
  type TerminalResizeRequest,
  type UpdateTerminalRequest,
} from "@bb/server-contract";
import type { Client, Terminals } from "@get-bb/plugin";
import type { GraphProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import type {
  TerminalEnd,
  TerminalKeeper,
  TerminalRecord,
  TerminalScope,
  TerminalShells as ShellsForPlugin,
} from "@get-bb/plugin-sdk/internal/graph-types";
import { ApiError } from "../../errors.js";
import type { AppDeps, ServerLogger } from "../../types.js";
import {
  requireEnvironment,
  requirePublicThread,
} from "../lib/entity-lookup.js";
import { emitPluginTerminalInput } from "../plugins/plugin-thread-events.js";
import { toApiError, toHttpError } from "../plugins/service-errors.js";
import {
  isServerMoveFrozen,
  serverMovingError,
} from "../server-move/freeze-state.js";
import {
  isRunningShell,
  toTerminalSession,
  type OwnedShell,
  type RunningShell,
  type ShellExit,
  type ShellOwner,
  type ShellSize,
  type TerminalShells,
} from "./terminal-shells.js";

type Api = Client<typeof Terminals>;
type CloseReason = TerminalEnd["reason"];

export interface TerminalSessionsOptions {
  db: AppDeps["db"];
  hub: Pick<AppDeps["hub"], "listConnectedHostIds" | "notifyThread">;
  logger: ServerLogger;
  shells: TerminalShells;
}

interface TerminalArgs {
  terminalId: string;
}

interface CloseMatchingArgs {
  matches(terminal: TerminalRecord): boolean;
  message: string;
  reason: CloseReason;
}

const TERMINALS_OFF_MESSAGE =
  "Terminals are off. Turn on the Terminals plugin to use them.";

function toOwnedShell(record: TerminalRecord): OwnedShell {
  return { ...toTerminalSession(record), daemonSessionId: record.connectionId };
}

function toRecord(shell: OwnedShell): TerminalRecord {
  return { ...toTerminalSession(shell), connectionId: shell.daemonSessionId };
}

function toRunningShell(record: TerminalRecord): RunningShell | null {
  const shell = toOwnedShell(record);
  return isRunningShell(shell) ? shell : null;
}

function toScope(
  query: TerminalListQuery,
): Parameters<Api["list"]>[0]["scope"] {
  if (query.threadId !== undefined) {
    return { kind: "thread", threadId: query.threadId };
  }
  if (query.environmentId !== undefined) {
    return { kind: "environment", environmentId: query.environmentId };
  }
  return {
    kind: "host_path",
    hostId: query.hostId ?? "",
    ...(query.cwd === undefined ? {} : { cwd: query.cwd }),
  };
}

export class TerminalSessions implements ShellOwner {
  private readonly keepers = new Set<{
    keeper: TerminalKeeper;
    pluginId: string;
  }>();
  private readonly openTerminals = new Map<string, TerminalRecord>();
  private readonly unlistedExits = new Map<
    string,
    { end: TerminalEnd; hostId: string }
  >();
  private readonly standIn: TerminalKeeper = {
    open: () => [...this.openTerminals.values()],
    find: (terminalId) => this.openTerminals.get(terminalId) ?? null,
    type: (terminalId, dataBase64) => {
      const shell = this.runningShell(terminalId);
      if (shell === null) return false;
      this.openTerminals.set(terminalId, {
        ...toRecord(shell),
        lastUserInputAt: shell.lastUserInputAt ?? Date.now(),
      });
      return this.options.shells.sendInput(shell, dataBase64);
    },
    resize: (terminalId, size) => {
      const shell = this.runningShell(terminalId);
      if (shell === null) return false;
      this.openTerminals.set(terminalId, { ...toRecord(shell), ...size });
      return this.options.shells.sendResize(shell, size);
    },
    exited: (terminalId, end) => {
      const terminal = this.openTerminals.get(terminalId);
      if (terminal === undefined) return;
      this.unlistedExits.set(terminalId, { end, hostId: terminal.hostId });
      this.showEnd(
        {
          ...terminal,
          closeReason: end.reason,
          connectionId: null,
          exitCode: end.exitCode,
          status: "exited",
        },
        end,
      );
    },
    lost: (terminalId) => {
      const terminal = this.openTerminals.get(terminalId);
      if (terminal === undefined) return;
      this.showChange({
        ...terminal,
        connectionId:
          terminal.status === "running" ? terminal.connectionId : null,
        status: "disconnected",
      });
    },
    resumed: (terminalId, connectionId) => {
      const terminal = this.openTerminals.get(terminalId);
      if (terminal === undefined) return;
      this.showChange({ ...terminal, connectionId, status: "running" });
    },
  };
  private readonly runningOnDaemon = new Map<string, readonly string[]>();
  private keeper: TerminalKeeper = this.standIn;
  private api: Api | null = null;
  private connection = new AbortController();
  private settle: () => void = () => {};
  private starting: Promise<void> | null = new Promise((resolve) => {
    this.settle = resolve;
  });

  constructor(private readonly options: TerminalSessionsOptions) {
    options.shells.setOwner(this);
  }

  connect(provider: GraphProvider | undefined, pluginId: string | undefined) {
    this.connection.abort();
    this.connection = new AbortController();
    this.keeper = this.standIn;
    this.api = null;
    if (provider === undefined) return;
    const { signal } = this.connection;
    const consumer = {
      plugin: "bb",
      signal,
      order: "",
      live: () => !signal.aborted,
      invoke: async <T>(_label: string, run: () => T | Promise<T>) => run(),
    };
    this.api = provider.client(consumer) as Api;
    provider.listen(
      "typed",
      consumer,
      (event) =>
        emitPluginTerminalInput(
          (event as { terminal: TerminalSession }).terminal,
        ),
      undefined,
      signal,
    );
    const kept = [...this.keepers]
      .filter((entry) => entry.pluginId === pluginId)
      .at(-1);
    if (kept !== undefined) {
      this.keeper = kept.keeper;
      this.catchUpKeeper(kept.keeper);
    }
    this.pluginsStarted();
  }

  pluginsStarted(): void {
    this.starting = null;
    this.settle();
  }

  whenStarted(): Promise<void> | null {
    return this.starting;
  }

  shellsFor(
    pluginId: string,
    onDispose: (dispose: () => void) => void,
  ): ShellsForPlugin {
    const { shells, db } = this.options;
    const checked = <T>(run: () => T): T => {
      try {
        return run();
      } catch (error) {
        throw toHttpError(error);
      }
    };
    const waited = async <T>(run: () => Promise<T>): Promise<T> => {
      try {
        return await run();
      } catch (error) {
        throw toHttpError(error);
      }
    };
    const delivered = (connectionId: string, sent: boolean): boolean => {
      if (!sent) this.disconnected(connectionId);
      return sent;
    };
    const toRequest = ({
      scope,
      ...request
    }: {
      scope: TerminalScope;
      cols: number;
      rows: number;
    }) => {
      const parsed = createTerminalRequestSchema.safeParse({
        ...request,
        target: scope,
      });
      if (parsed.success) return parsed.data;
      throw new ApiError(
        400,
        "invalid_request",
        parsed.error.issues[0]?.message ?? "Invalid terminal",
      );
    };
    return {
      keep: (keeper) => {
        const entry = { keeper, pluginId };
        this.keepers.add(entry);
        onDispose(() => {
          this.keepers.delete(entry);
          if (this.keeper === keeper) this.connect(undefined, undefined);
        });
      },
      earlier: (since) =>
        listTerminalSessionsChangedSince(db, since).map(toRecord),
      check: (scope) =>
        checked(() => {
          if (scope.kind === "thread") requirePublicThread(db, scope.threadId);
          else if (scope.kind === "environment")
            requireEnvironment(db, scope.environmentId);
          else shells.requireHost(scope.hostId);
        }),
      place: (request) =>
        checked(() => {
          const { id, target } = toRequest(request);
          const place = shells.place(target);
          return {
            terminalId: id ?? shells.newId(),
            threadId: place.threadId,
            environmentId: place.environmentId,
            hostId: place.hostId,
            connectionId: shells.requireConnection(place.hostId),
            cwd: place.initialCwd,
          };
        }),
      open: (terminalId, options) =>
        waited(async () => {
          const { cols, rows, start, target } = toRequest(options);
          const place = shells.place(target);
          const opened = await shells.open({
            cols,
            daemonSessionId: shells.requireConnection(place.hostId),
            place,
            rows,
            start: start ?? { mode: "shell" },
            terminalId,
          });
          return (
            opened && {
              cols: opened.cols,
              rows: opened.rows,
              cwd: opened.initialCwd,
              title: opened.title,
            }
          );
        }),
      input: (terminal, dataBase64) => {
        const shell = toRunningShell(terminal);
        if (shell !== null && dataBase64 === "") return true;
        return (
          shell !== null &&
          delivered(
            shell.daemonSessionId,
            shells.sendInput(
              shell,
              terminalInputRequestSchema.parse({ dataBase64 }).dataBase64,
            ),
          )
        );
      },
      resize: (terminal, { cols, rows }) => {
        const shell = toRunningShell(terminal);
        return (
          shell !== null &&
          delivered(
            shell.daemonSessionId,
            shells.sendResize(
              shell,
              terminalResizeRequestSchema.parse({ cols, rows }),
            ),
          )
        );
      },
      close: (terminalId, connectionId, reason) =>
        delivered(connectionId, shells.close(connectionId, terminalId, reason)),
      output: (terminal, options) =>
        waited(() =>
          shells.readOutput({
            query: terminalOutputQuerySchema.parse({
              limitChunks: options?.limitChunks,
              sinceSeq: options?.sinceSeq,
              tailBytes: options?.tailBytes,
            }),
            shell: toOwnedShell(terminal),
          }),
        ),
      changed: (terminal) => this.showChange(terminal),
      ended: (terminal, why) => this.showEnd(terminal, why),
    };
  }

  async listTerminals({
    query,
  }: {
    query: TerminalListQuery;
  }): Promise<TerminalSession[]> {
    const { sessions } = await this.ask((api) =>
      api.list({ scope: toScope(query) }),
    );
    return [...sessions];
  }

  getTerminal({ terminalId }: TerminalArgs): Promise<TerminalSession> {
    return this.ask((api) => api.get(terminalId));
  }

  async createTerminal({
    payload: { target, ...request },
  }: {
    payload: CreateTerminalRequest;
  }): Promise<TerminalSession> {
    const { initial } = await this.ask((api) =>
      api.create({ ...request, scope: target }),
    );
    return initial;
  }

  renameTerminal({
    payload,
    terminalId,
  }: TerminalArgs & {
    payload: UpdateTerminalRequest;
  }): Promise<TerminalSession> {
    return this.ask((api) => api.rename(terminalId, payload.title));
  }

  restartTerminal({ terminalId }: TerminalArgs): Promise<TerminalSession> {
    return this.ask((api) => api.restart(terminalId));
  }

  closeTerminal({
    payload,
    terminalId,
  }: TerminalArgs & {
    payload: CloseTerminalRequest;
  }): Promise<TerminalSession> {
    const { mode } = closeTerminalRequestSchema.parse(payload);
    return this.ask((api) => api.close(terminalId, { mode }));
  }

  sendTerminalInput({
    payload,
    terminalId,
  }: TerminalArgs & {
    payload: TerminalInputRequest;
  }): Promise<TerminalSession> {
    return this.ask((api) => api.input(terminalId, payload));
  }

  resizeTerminal({
    payload,
    terminalId,
  }: TerminalArgs & {
    payload: TerminalResizeRequest;
  }): Promise<TerminalSession> {
    return this.ask((api) => api.resize(terminalId, payload));
  }

  readTerminalOutput({
    query,
    terminalId,
  }: TerminalArgs & {
    query: TerminalOutputQuery;
  }): Promise<TerminalOutputResponse> {
    return this.ask((api) => api.output(terminalId, query));
  }

  listThreadIdsWithOpenTerminals(): string[] {
    return [
      ...new Set(
        this.keeper
          .open()
          .flatMap(({ threadId }) => (threadId === null ? [] : [threadId])),
      ),
    ];
  }

  async closeTerminalsOnHost(hostId: string): Promise<void> {
    if (this.api === null) {
      this.closeMatching({
        matches: (terminal) => terminal.hostId === hostId,
        message: "Terminal session closed",
        reason: "user",
      });
      return;
    }
    await Promise.all(
      this.keeper
        .open()
        .filter((terminal) => terminal.hostId === hostId)
        .map(({ id }) =>
          this.closeTerminal({
            payload: { mode: "force", reason: "user" },
            terminalId: id,
          }),
        ),
    );
  }

  closeDeletedThreadTerminals({ threadId }: { threadId: string }): void {
    this.closeMatching({
      matches: (terminal) => terminal.threadId === threadId,
      message: "Terminal session closed because the thread was deleted",
      reason: "thread-deleted",
    });
  }

  closeArchivedThreadTerminals({ threadId }: { threadId: string }): void {
    this.closeMatching({
      matches: (terminal) => terminal.threadId === threadId,
      message: "Terminal session closed because the thread was archived",
      reason: "thread-archived",
    });
  }

  closeDestroyedEnvironmentTerminals({
    environmentId,
  }: {
    environmentId: string;
  }): void {
    this.closeMatching({
      matches: (terminal) => terminal.environmentId === environmentId,
      message: "Terminal session closed because the environment was destroyed",
      reason: "environment-destroyed",
    });
  }

  handleDaemonSessionClosed({ sessionId }: { sessionId: string }): void {
    this.disconnected(sessionId);
  }

  recordRunningShells({
    daemonSessionId,
    terminalIds,
  }: {
    daemonSessionId: string;
    terminalIds: readonly string[];
  }): void {
    this.runningOnDaemon.set(daemonSessionId, terminalIds);
  }

  reconcileDisconnectedHostTerminals({
    daemonSessionId,
    hostId,
  }: {
    daemonSessionId: string;
    hostId: string;
  }): void {
    const { logger, shells } = this.options;
    this.closeEndedShells(daemonSessionId);
    const instanceId = shells.daemonInstanceOf(daemonSessionId);
    for (const terminal of this.keeper.open()) {
      if (terminal.hostId !== hostId || terminal.status !== "disconnected") {
        continue;
      }
      const stillRuns =
        instanceId !== null &&
        terminal.connectionId !== null &&
        shells.daemonInstanceOf(terminal.connectionId) === instanceId;
      if (stillRuns) {
        logger.info(
          { terminalId: terminal.id, sessionId: daemonSessionId },
          "Terminal session reattached to reconnected daemon",
        );
        this.keeper.resumed(terminal.id, daemonSessionId);
        shells.catchUp({ daemonSessionId, terminalId: terminal.id });
        continue;
      }
      shells.close(daemonSessionId, terminal.id, "daemon-disconnect");
      this.keeper.exited(terminal.id, {
        code: "host_disconnected",
        exitCode: null,
        message: "Host disconnected from terminal session",
        reason: "daemon-disconnect",
      });
    }
  }

  find(terminalId: string): OwnedShell | null {
    const terminal = this.keeper.find(terminalId);
    return terminal && toOwnedShell(terminal);
  }

  type(shell: RunningShell, dataBase64: string): boolean {
    return this.keeper.type(shell.id, dataBase64);
  }

  resize(shell: RunningShell, { cols, rows }: ShellSize): boolean {
    return this.keeper.resize(shell.id, { cols, rows });
  }

  exited(exit: ShellExit): void {
    const end: TerminalEnd = {
      code: "terminal_exited",
      exitCode: exit.exitCode,
      message: "Terminal session exited",
      reason: exit.closeReason,
    };
    const terminal = this.keeper.find(exit.terminalId);
    if (terminal === null) {
      if (this.keeper === this.standIn) {
        this.unlistedExits.set(exit.terminalId, { end, hostId: exit.hostId });
      }
      return;
    }
    if (terminal.connectionId === exit.daemonSessionId) {
      this.keeper.exited(exit.terminalId, end);
    }
  }

  disconnected(daemonSessionId: string): void {
    const { logger, shells } = this.options;
    const lost = this.keeper
      .open()
      .filter(
        (terminal) =>
          terminal.connectionId === daemonSessionId &&
          terminal.status !== "disconnected",
      );
    this.runningOnDaemon.delete(daemonSessionId);
    shells.cancelCatchUps(daemonSessionId);
    for (const terminal of lost) {
      this.keeper.lost(terminal.id);
      shells.interrupt(terminal.id);
      logger.info(
        { terminalId: terminal.id, sessionId: daemonSessionId },
        "Terminal session disconnected with daemon session",
      );
    }
  }

  private closeEndedShells(daemonSessionId: string): void {
    if (this.keeper === this.standIn) return;
    const terminalIds = this.runningOnDaemon.get(daemonSessionId) ?? [];
    this.runningOnDaemon.delete(daemonSessionId);
    for (const terminalId of terminalIds) {
      const terminal = this.keeper.find(terminalId);
      if (terminal !== null && terminal.status !== "exited") continue;
      this.options.logger.info(
        { terminalId, sessionId: daemonSessionId },
        "Closing a shell whose terminal ended while its host was away",
      );
      this.options.shells.close(
        daemonSessionId,
        terminalId,
        terminal?.closeReason ?? "user",
      );
    }
  }

  private runningShell(terminalId: string): RunningShell | null {
    const terminal = this.openTerminals.get(terminalId);
    return terminal === undefined ? null : toRunningShell(terminal);
  }

  private async ask<T>(call: (api: Api) => Promise<T>): Promise<T> {
    if (this.starting !== null) await this.starting;
    if (this.api === null) {
      throw isServerMoveFrozen(this.options.db)
        ? serverMovingError()
        : new ApiError(501, "not_configured", TERMINALS_OFF_MESSAGE);
    }
    try {
      return await call(this.api);
    } catch (error) {
      throw toApiError(error);
    }
  }

  private closeMatching({ matches, message, reason }: CloseMatchingArgs): void {
    for (const terminal of this.keeper.open()) {
      if (!matches(terminal)) continue;
      if (
        terminal.connectionId !== null &&
        terminal.status !== "disconnected"
      ) {
        this.options.shells.close(terminal.connectionId, terminal.id, reason);
      }
      this.keeper.exited(terminal.id, {
        code: "terminal_closed",
        exitCode: null,
        message,
        reason,
      });
    }
  }

  private catchUpKeeper(keeper: TerminalKeeper): void {
    const { hub, shells } = this.options;
    const seen = new Map(this.openTerminals);
    const exits = new Map(this.unlistedExits);
    this.openTerminals.clear();
    this.unlistedExits.clear();
    for (const terminal of keeper.open()) {
      this.openTerminals.set(terminal.id, terminal);
      const connectionId = shells.connectionTo(terminal.hostId);
      const exit = exits.get(terminal.id);
      const end =
        exit?.hostId === terminal.hostId ? exit.end : this.orphanEnd(terminal);
      if (end !== null) {
        if (connectionId !== null) {
          shells.close(connectionId, terminal.id, end.reason);
        }
        keeper.exited(terminal.id, end);
        continue;
      }
      if (terminal.status === "disconnected") continue;
      if (connectionId === null || terminal.connectionId !== connectionId) {
        keeper.lost(terminal.id);
        continue;
      }
      if (terminal.status === "starting") {
        shells.close(connectionId, terminal.id, "open-timeout");
        keeper.exited(terminal.id, {
          code: "terminal_open_cancelled",
          exitCode: null,
          message: "Terminals restarted while this one was starting",
          reason: "open-timeout",
        });
        continue;
      }
      const last = seen.get(terminal.id);
      if (last === undefined) continue;
      if (last.lastUserInputAt !== null && terminal.lastUserInputAt === null) {
        keeper.type(terminal.id, "");
      }
      if (last.cols !== terminal.cols || last.rows !== terminal.rows) {
        keeper.resize(terminal.id, { cols: last.cols, rows: last.rows });
      }
    }
    for (const hostId of hub.listConnectedHostIds()) {
      const daemonSessionId = shells.connectionTo(hostId);
      if (daemonSessionId !== null) {
        this.reconcileDisconnectedHostTerminals({ daemonSessionId, hostId });
      }
    }
  }

  private orphanEnd(terminal: TerminalRecord): TerminalEnd | null {
    const { db } = this.options;
    const ended = (reason: CloseReason, message: string): TerminalEnd => ({
      code: "terminal_closed",
      exitCode: null,
      message,
      reason,
    });
    if (terminal.threadId !== null) {
      const thread = getThread(db, terminal.threadId);
      if (thread === null || thread.deletedAt !== null) {
        return ended(
          "thread-deleted",
          "Terminal session closed because the thread was deleted",
        );
      }
    }
    if (
      terminal.environmentId !== null &&
      getEnvironment(db, terminal.environmentId) === null
    ) {
      return ended(
        "environment-destroyed",
        "Terminal session closed because the environment was destroyed",
      );
    }
    const host = getHost(db, terminal.hostId);
    return host === null || host.destroyedAt !== null
      ? ended("daemon-disconnect", "The machine of this terminal was removed")
      : null;
  }

  private showChange(terminal: TerminalRecord): void {
    this.openTerminals.set(terminal.id, terminal);
    this.notifyThread(terminal);
    this.options.shells.showSession(toTerminalSession(terminal));
  }

  private showEnd(
    terminal: TerminalRecord,
    why: Pick<TerminalEnd, "code" | "message">,
  ): void {
    this.openTerminals.delete(terminal.id);
    this.notifyThread(terminal);
    this.options.shells.end({
      code: why.code,
      message: why.message,
      session: toTerminalSession(terminal),
    });
  }

  private notifyThread({ threadId }: TerminalRecord): void {
    if (threadId !== null) {
      this.options.hub.notifyThread(threadId, ["terminals-changed"]);
    }
  }
}
