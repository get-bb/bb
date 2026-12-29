import { randomUUID } from "node:crypto";
import {
  createTerminalSessionId,
  getSessionById,
  listWorkEnvironmentIdsByThreadIds,
} from "@bb/db";
import type { TerminalSessionCloseReason } from "@bb/domain";
import type {
  HostDaemonDaemonWsMessage,
  HostDaemonServerWsMessage,
} from "@bb/host-daemon-contract";
import type {
  CreateTerminalRequest,
  TerminalClientMessage,
  TerminalCreateTarget,
  TerminalOutputChunk,
  TerminalOutputQuery,
  TerminalOutputResponse,
  TerminalSession,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { requireWorkspaceCommandTarget } from "../environments/workspace-command-target.js";
import { resolveHostEnvironment } from "../hosts/host-environment.js";
import { assertUsableHostId } from "../hosts/primary-host.js";
import {
  requireConnectedHostSession,
  requirePublicThread,
  requireReadyEnvironment,
} from "../lib/entity-lookup.js";
import {
  threadEnvironmentUnavailableDetails,
  throwThreadEnvironmentUnavailable,
} from "../lib/lifecycle-api-errors.js";
import { serverMovingError } from "../server-move/freeze-state.js";
import {
  type PendingRpcKey,
  PendingRpcRegistry,
} from "./pending-rpc-registry.js";
import { TerminalOutputFlowControl } from "./terminal-output-flow-control.js";

const DEFAULT_TERMINAL_OPEN_TIMEOUT_MS = 10_000;
const HOST_HOME_INITIAL_CWD = "~";
const BROWSER_TERMINAL_REPLAY_MAX_BYTES = 512 * 1024;
const TERMINAL_SCROLLBACK_MAX_BYTES = 4 * 1024 * 1024;
const TERMINAL_ATTACH_CANCELLED = new Error("Terminal attach cancelled");

type TerminalOpenedMessage = Extract<
  HostDaemonDaemonWsMessage,
  { type: "terminal.opened" }
>;
type TerminalReplayMessage = Extract<
  HostDaemonDaemonWsMessage,
  { type: "terminal.replay" }
>;
type TerminalOutputMessage = Extract<
  HostDaemonDaemonWsMessage,
  { type: "terminal.output" }
>;
type TerminalApiErrorStatus = ConstructorParameters<typeof ApiError>[0];
type TerminalDaemonOpenTarget = Extract<
  HostDaemonServerWsMessage,
  { type: "terminal.open" }
>["target"];

interface ShellPlace {
  daemonTarget: TerminalDaemonOpenTarget;
  environmentId: string | null;
  hostId: string;
  initialCwd: string;
  projectId: string | null;
  threadId: string | null;
}

export interface OwnedShell extends TerminalSession {
  daemonSessionId: string | null;
}

export type RunningShell = OwnedShell & {
  daemonSessionId: string;
  status: "running";
};

export interface ShellSize {
  cols: number;
  rows: number;
}

export interface ShellExit {
  closeReason: TerminalSessionCloseReason;
  daemonSessionId: string;
  exitCode: number | null;
  hostId: string;
  terminalId: string;
}

export interface ShellOwner {
  disconnected(daemonSessionId: string): void;
  exited(exit: ShellExit): void;
  find(terminalId: string): OwnedShell | null;
  resize(shell: RunningShell, size: ShellSize): boolean;
  type(shell: RunningShell, dataBase64: string): boolean;
}

interface OpenShellArgs extends ShellSize {
  daemonSessionId: string;
  place: ShellPlace;
  start: NonNullable<CreateTerminalRequest["start"]>;
  terminalId: string;
}

interface ReadShellOutputArgs {
  query: TerminalOutputQuery;
  shell: OwnedShell;
}

interface EndShellArgs {
  code: string;
  message: string;
  session: TerminalSession;
}

interface TerminalShellsOptions {
  attachTimeoutMs?: number;
  config: AppDeps["config"];
  db: AppDeps["db"];
  hub: AppDeps["hub"];
  openTimeoutMs?: number;
}

interface TerminalClientSocket {
  close(code?: number, reason?: string): void;
  send(data: string): void;
}

interface PendingTerminalRpcKey extends PendingRpcKey {
  daemonSessionId: string;
  requestId: string;
  terminalId: string;
}

interface PendingTerminalAttachKey extends PendingTerminalRpcKey {
  socket: TerminalClientSocket;
}

interface RejectPendingOpenForTerminalArgs {
  code: string;
  message: string;
  status: TerminalApiErrorStatus;
  terminalId: string;
}

interface AttachBrowserTerminalArgs {
  outputAcks: boolean;
  socket: TerminalClientSocket;
  sinceSeq: number;
  terminalId: string;
}

interface DetachBrowserTerminalArgs {
  socket: TerminalClientSocket;
  terminalId: string;
}

interface HandleBrowserTerminalMessageArgs {
  message: TerminalClientMessage;
  socket: TerminalClientSocket;
  terminalId: string;
}

interface GetRunningBrowserTerminalArgs {
  socket: TerminalClientSocket;
  terminalId: string;
}

interface GetBrowserTerminalSessionArgs {
  reportMissing?: boolean;
  socket: TerminalClientSocket;
  terminalId: string;
}

interface SendTerminalSocketErrorArgs {
  code: string;
  message: string;
  socket: TerminalClientSocket;
}

interface RejectPendingAttachesForTerminalArgs {
  code: string;
  message: string;
  terminalId: string;
}

interface HandleDaemonTerminalMessageArgs {
  hostId: string;
  message: HostDaemonDaemonWsMessage;
  sessionId: string;
}

interface RefuseDaemonTerminalOpenArgs {
  message: TerminalOpenedMessage;
  sessionId: string;
}

interface BoundedTerminalOutput {
  chunks: TerminalOutputChunk[];
  truncated: boolean;
}

function toTerminalOutputChunk(
  chunk: TerminalOutputMessage["chunk"],
): TerminalOutputChunk {
  return {
    seq: chunk.seq,
    dataBase64: chunk.dataBase64,
  };
}

function terminalRpcKey(
  daemonSessionId: string,
  terminalId: string,
  requestId: string,
): string {
  return `${daemonSessionId}\0${terminalId}\0${requestId}`;
}

function terminalResponseRpcKey(
  daemonSessionId: string,
  message: { requestId: string; terminalId: string },
): string {
  return terminalRpcKey(daemonSessionId, message.terminalId, message.requestId);
}

function terminalTimeoutError(code: string, message: string): () => ApiError {
  return () => new ApiError(504, code, message);
}

function applyTerminalOutputBounds(args: {
  chunks: readonly TerminalOutputChunk[];
  query: TerminalOutputQuery;
  replayNextSeq: number;
  requestedSinceSeq: number;
}): BoundedTerminalOutput {
  const { chunks, query, replayNextSeq, requestedSinceSeq } = args;
  const limit = query.limitChunks ?? chunks.length;
  const earliest = Math.max(0, chunks.length - limit);
  let start = earliest;
  if (query.tailBytes !== undefined) {
    start = chunks.length;
    let byteLength = 0;
    while (start > earliest) {
      const chunk = chunks[start - 1];
      const size = Buffer.byteLength(chunk.dataBase64, "base64");
      if (start < chunks.length && byteLength + size > query.tailBytes) break;
      start -= 1;
      byteLength += size;
      if (byteLength >= query.tailBytes) break;
    }
  }
  return {
    chunks: chunks.slice(start),
    truncated:
      start > 0 || (chunks[0]?.seq ?? replayNextSeq) > requestedSinceSeq,
  };
}

export function isRunningShell(shell: OwnedShell): shell is RunningShell {
  return shell.status === "running" && shell.daemonSessionId !== null;
}

export function toTerminalSession(row: TerminalSession): TerminalSession {
  return {
    id: row.id,
    threadId: row.threadId,
    environmentId: row.environmentId,
    hostId: row.hostId,
    title: row.title,
    initialCwd: row.initialCwd,
    cols: row.cols,
    rows: row.rows,
    status: row.status,
    exitCode: row.exitCode,
    closeReason: row.closeReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastUserInputAt: row.lastUserInputAt,
  };
}

export class TerminalShells {
  private readonly pendingAttaches: PendingRpcRegistry<
    PendingTerminalAttachKey,
    TerminalReplayMessage
  >;
  private readonly pendingOutputReads: PendingRpcRegistry<
    PendingTerminalRpcKey,
    TerminalReplayMessage
  >;
  private readonly pendingOpens: PendingRpcRegistry<
    PendingTerminalRpcKey,
    TerminalOpenedMessage
  >;
  private readonly pendingCatchUps: PendingRpcRegistry<
    PendingTerminalRpcKey,
    TerminalReplayMessage
  >;
  private readonly catchingUpTerminalIds = new Set<string>();
  private readonly forwardedNextSeqByTerminalId = new Map<string, number>();
  private readonly outputAckSocketVisibility = new WeakMap<
    TerminalClientSocket,
    boolean
  >();
  private readonly outputFlow: TerminalOutputFlowControl;
  private owner: ShellOwner | null = null;

  constructor(private readonly options: TerminalShellsOptions) {
    this.outputFlow = new TerminalOutputFlowControl({
      sendDaemonMessage: (daemonSessionId, message) => {
        this.options.hub.sendDaemonSessionMessage(daemonSessionId, message);
      },
    });
    const attachTimeoutMs =
      options.attachTimeoutMs ?? DEFAULT_TERMINAL_OPEN_TIMEOUT_MS;
    const openTimeoutMs =
      options.openTimeoutMs ?? DEFAULT_TERMINAL_OPEN_TIMEOUT_MS;
    this.pendingAttaches = new PendingRpcRegistry<
      PendingTerminalAttachKey,
      TerminalReplayMessage
    >({
      onFail: (key, error) => this.failTerminalAttach(key, error),
      onSettle: (key, message) => this.completePendingAttach(key, message),
      timeoutMs: attachTimeoutMs,
      timeoutError: terminalTimeoutError(
        "terminal_attach_timeout",
        "Timed out attaching terminal session",
      ),
    });
    this.pendingOutputReads = new PendingRpcRegistry({
      timeoutMs: attachTimeoutMs,
      timeoutError: terminalTimeoutError(
        "terminal_output_timeout",
        "Timed out reading terminal output",
      ),
    });
    this.pendingOpens = new PendingRpcRegistry({
      timeoutMs: openTimeoutMs,
      timeoutError: terminalTimeoutError(
        "terminal_open_timeout",
        "Timed out opening terminal session",
      ),
    });
    this.pendingCatchUps = new PendingRpcRegistry<
      PendingTerminalRpcKey,
      TerminalReplayMessage
    >({
      onFail: (key) => this.catchingUpTerminalIds.delete(key.terminalId),
      onSettle: (key, message) => this.completeTerminalCatchUp(key, message),
      timeoutMs: attachTimeoutMs,
      timeoutError: terminalTimeoutError(
        "terminal_catch_up_timeout",
        "Timed out replaying terminal output after the host reconnected",
      ),
    });
  }

  setOwner(owner: ShellOwner): void {
    this.owner = owner;
  }

  newId(): string {
    return createTerminalSessionId();
  }

  requireHost(hostId: string): void {
    assertUsableHostId(this.options, { hostId });
  }

  requireConnection(hostId: string): string {
    return requireConnectedHostSession(this.options, hostId).id;
  }

  connectionTo(hostId: string): string | null {
    return this.options.hub.getDaemonSessionIdForHost(hostId);
  }

  daemonInstanceOf(daemonSessionId: string): string | null {
    return (
      getSessionById(this.options.db, { sessionId: daemonSessionId })
        ?.instanceId ?? null
    );
  }

  place(target: TerminalCreateTarget): ShellPlace {
    switch (target.kind) {
      case "thread":
        return {
          ...this.place({
            kind: "environment",
            environmentId: this.threadEnvironmentId(target),
          }),
          threadId: target.threadId,
        };
      case "environment": {
        const environment = requireReadyEnvironment(
          this.options.db,
          target.environmentId,
        );
        const workspaceTarget = requireWorkspaceCommandTarget(environment);
        return {
          daemonTarget: {
            kind: "workspace",
            environmentId: workspaceTarget.environmentId,
            workspaceContext: workspaceTarget.workspaceContext,
          },
          environmentId: environment.id,
          hostId: workspaceTarget.hostId,
          initialCwd: workspaceTarget.workspaceContext.workspacePath,
          projectId: environment.projectId,
          threadId: null,
        };
      }
      case "host_path":
        this.requireHost(target.hostId);
        return {
          daemonTarget: {
            kind: "host_path",
            cwd: target.cwd,
          },
          environmentId: null,
          hostId: target.hostId,
          initialCwd: target.cwd ?? HOST_HOME_INITIAL_CWD,
          projectId: null,
          threadId: null,
        };
    }
  }

  private threadEnvironmentId(
    target: Extract<TerminalCreateTarget, { kind: "thread" }>,
  ): string {
    const thread = requirePublicThread(this.options.db, target.threadId);
    const workEnvironmentIds =
      listWorkEnvironmentIdsByThreadIds(this.options.db, {
        threadIds: [thread.id],
      }).get(thread.id) ?? [];
    if (target.environmentId !== undefined) {
      if (
        target.environmentId !== thread.environmentId &&
        !workEnvironmentIds.includes(target.environmentId)
      ) {
        throw new ApiError(
          400,
          "invalid_request",
          `Environment ${target.environmentId} is neither the environment of thread ${thread.id} nor one it works in`,
        );
      }
      return target.environmentId;
    }
    if (thread.environmentId === null && workEnvironmentIds.length > 1) {
      throw new ApiError(
        400,
        "invalid_request",
        `Thread ${thread.id} works in several environments (${workEnvironmentIds.join(", ")}): name the one to open the terminal in`,
      );
    }
    return (
      thread.environmentId ??
      workEnvironmentIds[0] ??
      throwThreadEnvironmentUnavailable(
        threadEnvironmentUnavailableDetails("never_attached", null),
      )
    );
  }

  async open(args: OpenShellArgs): Promise<TerminalOpenedMessage | null> {
    const contributedEnv = await resolveHostEnvironment(this.options, {
      hostId: args.place.hostId,
      projectId: args.place.projectId,
    });
    const requestId = randomUUID();
    const rpcKey = terminalRpcKey(
      args.daemonSessionId,
      args.terminalId,
      requestId,
    );
    const opened = this.pendingOpens.claim({
      daemonSessionId: args.daemonSessionId,
      requestId,
      rpcKey,
      terminalId: args.terminalId,
    }).promise;
    const sent = this.options.hub.sendDaemonSessionMessage(
      args.daemonSessionId,
      {
        type: "terminal.open",
        contributedEnv,
        requestId,
        terminalId: args.terminalId,
        ...(args.place.threadId !== null
          ? { threadId: args.place.threadId }
          : {}),
        target: args.place.daemonTarget,
        cols: args.cols,
        rows: args.rows,
        start: args.start,
      },
    );
    if (!sent) {
      this.pendingOpens.cancel(rpcKey);
      return null;
    }
    return opened;
  }

  sendInput(shell: RunningShell, dataBase64: string): boolean {
    return this.options.hub.sendDaemonSessionMessage(shell.daemonSessionId, {
      type: "terminal.input",
      terminalId: shell.id,
      dataBase64,
    });
  }

  sendResize(shell: RunningShell, size: ShellSize): boolean {
    return this.options.hub.sendDaemonSessionMessage(shell.daemonSessionId, {
      type: "terminal.resize",
      terminalId: shell.id,
      cols: size.cols,
      rows: size.rows,
    });
  }

  close(
    daemonSessionId: string,
    terminalId: string,
    reason: TerminalSessionCloseReason,
  ): boolean {
    return this.options.hub.sendDaemonSessionMessage(daemonSessionId, {
      type: "terminal.close",
      terminalId,
      reason,
    });
  }

  async readOutput({
    query,
    shell,
  }: ReadShellOutputArgs): Promise<TerminalOutputResponse> {
    const terminalId = shell.id;
    const daemonSessionId =
      shell.daemonSessionId ?? this.connectionTo(shell.hostId);
    if (daemonSessionId === null) {
      throw new ApiError(502, "host_disconnected", "Host is not connected");
    }
    const requestId = randomUUID();
    const pendingReplayKey = terminalRpcKey(
      daemonSessionId,
      terminalId,
      requestId,
    );
    const pendingReplay = this.pendingOutputReads.claim({
      daemonSessionId,
      requestId,
      rpcKey: pendingReplayKey,
      terminalId,
    }).promise;
    const requestedSinceSeq = query.sinceSeq ?? 0;
    const sent = this.options.hub.sendDaemonSessionMessage(daemonSessionId, {
      type: "terminal.attach",
      requestId,
      terminalId,
      sinceSeq: requestedSinceSeq,
      tailBytes: query.tailBytes ?? TERMINAL_SCROLLBACK_MAX_BYTES,
    });
    if (!sent) {
      this.pendingOutputReads.cancel(pendingReplayKey);
      this.owner?.disconnected(daemonSessionId);
      throw new ApiError(502, "host_disconnected", "Host is not connected");
    }

    const replay = await pendingReplay;
    const bounded = applyTerminalOutputBounds({
      chunks: replay.chunks.map(toTerminalOutputChunk),
      query,
      replayNextSeq: replay.nextSeq,
      requestedSinceSeq,
    });
    return {
      chunks: bounded.chunks,
      nextSeq: replay.nextSeq,
      truncated: bounded.truncated,
      status: shell.status,
      exitCode: shell.exitCode,
      closeReason: shell.closeReason,
    };
  }

  showSession(session: TerminalSession): void {
    this.options.hub.sendTerminalClientMessage(session.id, {
      type: "session-updated",
      session,
    });
  }

  end({ code, message, session }: EndShellArgs): void {
    const terminalId = session.id;
    this.rejectPendingOpenForTerminal({
      terminalId,
      status: 409,
      code,
      message,
    });
    this.forwardedNextSeqByTerminalId.delete(terminalId);
    this.outputFlow.forgetTerminal(terminalId);
    this.options.hub.sendTerminalClientMessage(terminalId, {
      type: "exited",
      session,
    });
    this.rejectPendingAttachesForTerminal({ terminalId, code, message });
    this.rejectPendingOutputReadsForTerminal({ terminalId, code, message });
  }

  cancelCatchUps(daemonSessionId: string): void {
    this.pendingCatchUps.failAllMatching(
      (pending) => pending.daemonSessionId === daemonSessionId,
      new ApiError(502, "host_disconnected", "Host is not connected"),
    );
  }

  interrupt(terminalId: string): void {
    this.rejectPendingOpenForTerminal({
      terminalId,
      status: 502,
      code: "host_disconnected",
      message: "Host disconnected while opening terminal session",
    });
    const lost = {
      terminalId,
      code: "host_disconnected",
      message: "Host disconnected from terminal session",
    };
    this.rejectPendingAttachesForTerminal(lost);
    this.rejectPendingOutputReadsForTerminal(lost);
  }

  private find(terminalId: string): OwnedShell | null {
    return this.owner?.find(terminalId) ?? null;
  }

  attachBrowserTerminal(args: AttachBrowserTerminalArgs): void {
    if (args.outputAcks) {
      this.outputAckSocketVisibility.set(args.socket, true);
    }
    const current = this.getBrowserTerminalSession({
      ...args,
      reportMissing: false,
    });
    if (!current) {
      throw new ApiError(
        404,
        "terminal_not_found",
        "Terminal session not found",
      );
    }

    const session = toTerminalSession(current);
    if (current.status === "disconnected") {
      this.holdBrowserTerminalForReattach({
        session,
        sinceSeq: args.sinceSeq,
        socket: args.socket,
      });
      return;
    }
    if (current.status !== "running" || current.daemonSessionId === null) {
      this.options.hub.sendTerminalSocketMessage(args.socket, {
        type: "attached",
        session,
        replayStartSeq: 0,
        nextSeq: 0,
      });
      if (current.status === "exited") {
        this.options.hub.sendTerminalSocketMessage(args.socket, {
          type: "exited",
          session,
        });
      } else {
        this.sendTerminalSocketError({
          socket: args.socket,
          code: "terminal_not_running",
          message: "Terminal session is not running",
        });
      }
      return;
    }

    this.options.hub.claimTerminalResizeOwnership(current.id, args.socket);
    this.outputFlow.subscribe(current.id, args.socket, current.daemonSessionId);
    const requestId = randomUUID();
    const pendingAttach: PendingTerminalAttachKey = {
      daemonSessionId: current.daemonSessionId,
      requestId,
      rpcKey: terminalRpcKey(current.daemonSessionId, current.id, requestId),
      socket: args.socket,
      terminalId: current.id,
    };
    void this.pendingAttaches
      .claim(pendingAttach)
      .promise.catch(() => undefined);
    const sent = this.options.hub.sendDaemonSessionMessage(
      current.daemonSessionId,
      {
        type: "terminal.attach",
        requestId,
        terminalId: current.id,
        sinceSeq: args.sinceSeq,
        tailBytes: BROWSER_TERMINAL_REPLAY_MAX_BYTES,
      },
    );
    if (!sent) {
      this.pendingAttaches.cancel(pendingAttach.rpcKey);
      this.holdBrowserTerminalForReattach({
        session,
        sinceSeq: args.sinceSeq,
        socket: args.socket,
      });
      this.owner?.disconnected(current.daemonSessionId);
    }
  }

  private holdBrowserTerminalForReattach(args: {
    session: TerminalSession;
    sinceSeq: number;
    socket: TerminalClientSocket;
  }): void {
    this.options.hub.registerTerminalClient(args.session.id, args.socket);
    this.outputFlow.subscribe(args.session.id, args.socket, null);
    this.setOutputFlowClientState(args.session.id, args.socket, args.sinceSeq);
    this.forwardedNextSeqByTerminalId.set(
      args.session.id,
      Math.max(
        this.forwardedNextSeqByTerminalId.get(args.session.id) ?? 0,
        args.sinceSeq,
      ),
    );
    this.options.hub.sendTerminalSocketMessage(args.socket, {
      type: "attached",
      session: args.session,
      replayStartSeq: args.sinceSeq,
      nextSeq: args.sinceSeq,
    });
  }

  detachBrowserTerminal(args: DetachBrowserTerminalArgs): void {
    this.options.hub.unregisterTerminalClient(args.terminalId, args.socket);
    this.outputFlow.removeClient(args.terminalId, args.socket);
    if (!this.options.hub.hasTerminalClients(args.terminalId)) {
      this.forwardedNextSeqByTerminalId.delete(args.terminalId);
    }
    this.pendingAttaches.failAllMatching(
      (pending) =>
        pending.terminalId === args.terminalId &&
        pending.socket === args.socket,
      TERMINAL_ATTACH_CANCELLED,
    );
  }

  handleBrowserTerminalMessage(args: HandleBrowserTerminalMessageArgs): void {
    switch (args.message.type) {
      case "ping":
        this.options.hub.sendTerminalSocketMessage(args.socket, {
          type: "pong",
        });
        return;
      case "input":
        this.forwardBrowserTerminalInput(args);
        return;
      case "resize":
        this.resizeBrowserTerminal(args);
        return;
      case "ack":
        this.outputFlow.acknowledge(
          args.terminalId,
          args.socket,
          args.message.nextSeq,
        );
        return;
      case "visibility":
        if (this.outputAckSocketVisibility.has(args.socket)) {
          this.outputAckSocketVisibility.set(args.socket, args.message.visible);
        }
        this.outputFlow.setVisible(
          args.terminalId,
          args.socket,
          args.message.visible,
        );
        return;
    }
  }

  refuseDaemonTerminalOpen(args: RefuseDaemonTerminalOpenArgs): void {
    this.pendingOpens.fail(
      terminalResponseRpcKey(args.sessionId, args.message),
      serverMovingError(),
    );
  }

  handleDaemonTerminalMessage(args: HandleDaemonTerminalMessageArgs): void {
    switch (args.message.type) {
      case "heartbeat":
        return;
      case "terminal.opened":
        this.pendingOpens.settle(
          terminalResponseRpcKey(args.sessionId, args.message),
          args.message,
        );
        return;
      case "terminal.error":
        const rpcKey = terminalResponseRpcKey(args.sessionId, args.message);
        this.pendingOpens.fail(
          rpcKey,
          new ApiError(
            502,
            args.message.code,
            `Terminal failed to open: ${args.message.message}`,
          ),
        );
        this.pendingAttaches.fail(
          rpcKey,
          new ApiError(502, args.message.code, args.message.message),
        );
        this.pendingOutputReads.fail(
          rpcKey,
          new ApiError(
            502,
            args.message.code,
            `Terminal output read failed: ${args.message.message}`,
          ),
        );
        return;
      case "terminal.exited":
        this.owner?.exited({
          closeReason: args.message.closeReason,
          daemonSessionId: args.sessionId,
          exitCode: args.message.exitCode,
          hostId: args.hostId,
          terminalId: args.message.terminalId,
        });
        return;
      case "terminal.output": {
        this.outputFlow.recordOutput(
          args.message.terminalId,
          args.sessionId,
          args.message.chunk.seq,
        );
        if (!this.options.hub.hasTerminalClients(args.message.terminalId)) {
          return;
        }
        const current = this.find(args.message.terminalId);
        if (
          current?.status !== "running" ||
          current.daemonSessionId !== args.sessionId ||
          this.catchingUpTerminalIds.has(current.id)
        ) {
          return;
        }
        this.forwardTerminalOutput(current.id, args.message.chunk);
        return;
      }
      case "terminal.replay":
        this.pendingAttaches.settle(
          terminalResponseRpcKey(args.sessionId, args.message),
          args.message,
        );
        this.pendingOutputReads.settle(
          terminalResponseRpcKey(args.sessionId, args.message),
          args.message,
        );
        this.pendingCatchUps.settle(
          terminalResponseRpcKey(args.sessionId, args.message),
          args.message,
        );
        return;
    }
  }

  private forwardBrowserTerminalInput(
    args: HandleBrowserTerminalMessageArgs,
  ): void {
    if (args.message.type !== "input") {
      return;
    }
    const current = this.getRunningBrowserTerminal(args);
    if (!current) {
      return;
    }
    if (this.owner?.type(current, args.message.dataBase64) !== true) {
      this.sendTerminalSocketError({
        socket: args.socket,
        code: "host_disconnected",
        message: "Host is not connected",
      });
      this.owner?.disconnected(current.daemonSessionId);
    }
  }

  private resizeBrowserTerminal(args: HandleBrowserTerminalMessageArgs): void {
    if (
      args.message.type !== "resize" ||
      !this.options.hub.isTerminalResizeOwner(args.terminalId, args.socket)
    ) {
      return;
    }
    const current = this.getRunningBrowserTerminal(args);
    if (!current) {
      return;
    }
    if (this.owner?.resize(current, args.message) !== true) {
      this.sendTerminalSocketError({
        socket: args.socket,
        code: "host_disconnected",
        message: "Host is not connected",
      });
      this.owner?.disconnected(current.daemonSessionId);
    }
  }

  private getRunningBrowserTerminal(
    args: GetRunningBrowserTerminalArgs,
  ): RunningShell | null {
    const current = this.getBrowserTerminalSession(args);
    if (!current) {
      return null;
    }
    if (!isRunningShell(current)) {
      if (current.status !== "disconnected") {
        this.sendTerminalSocketError({
          socket: args.socket,
          code: "terminal_not_running",
          message: "Terminal session is not running",
        });
      }
      return null;
    }
    return current;
  }

  private getBrowserTerminalSession(
    args: GetBrowserTerminalSessionArgs,
  ): OwnedShell | null {
    const current = this.find(args.terminalId);
    if (!current) {
      if (args.reportMissing !== false) {
        this.sendTerminalSocketError({
          socket: args.socket,
          code: "terminal_not_found",
          message: "Terminal session not found",
        });
      }
      return null;
    }
    return current;
  }

  catchUp(args: { daemonSessionId: string; terminalId: string }): void {
    const sinceSeq = this.forwardedNextSeqByTerminalId.get(args.terminalId);
    if (
      sinceSeq === undefined ||
      !this.options.hub.hasTerminalClients(args.terminalId)
    ) {
      return;
    }
    this.outputFlow.bindDaemonSession(args.terminalId, args.daemonSessionId);
    const requestId = randomUUID();
    const pending: PendingTerminalRpcKey = {
      daemonSessionId: args.daemonSessionId,
      requestId,
      rpcKey: terminalRpcKey(args.daemonSessionId, args.terminalId, requestId),
      terminalId: args.terminalId,
    };
    this.catchingUpTerminalIds.add(args.terminalId);
    void this.pendingCatchUps.claim(pending).promise.catch(() => undefined);
    const sent = this.options.hub.sendDaemonSessionMessage(
      args.daemonSessionId,
      {
        type: "terminal.attach",
        requestId,
        terminalId: args.terminalId,
        sinceSeq,
        tailBytes: BROWSER_TERMINAL_REPLAY_MAX_BYTES,
      },
    );
    if (!sent) {
      this.pendingCatchUps.fail(
        pending.rpcKey,
        new ApiError(502, "host_disconnected", "Host is not connected"),
      );
    }
  }

  private completeTerminalCatchUp(
    pending: PendingTerminalRpcKey,
    message: TerminalReplayMessage,
  ): void {
    this.catchingUpTerminalIds.delete(pending.terminalId);
    for (const chunk of message.chunks) {
      this.forwardTerminalOutput(pending.terminalId, chunk);
    }
  }

  private forwardTerminalOutput(
    terminalId: string,
    chunk: TerminalOutputMessage["chunk"],
  ): void {
    const nextSeq = this.forwardedNextSeqByTerminalId.get(terminalId) ?? 0;
    if (chunk.seq < nextSeq) {
      return;
    }
    this.forwardedNextSeqByTerminalId.set(terminalId, chunk.seq + 1);
    this.options.hub.sendTerminalClientMessage(terminalId, {
      type: "output",
      chunk: toTerminalOutputChunk(chunk),
    });
  }

  private completePendingAttach(
    pending: PendingTerminalAttachKey,
    message: TerminalReplayMessage,
  ): void {
    const current = this.find(pending.terminalId);
    if (!current) {
      this.outputFlow.removeClient(pending.terminalId, pending.socket);
      this.options.hub.unregisterTerminalClient(
        pending.terminalId,
        pending.socket,
      );
      this.sendTerminalSocketError({
        socket: pending.socket,
        code: "terminal_not_found",
        message: "Terminal session not found",
      });
      return;
    }

    this.options.hub.registerTerminalClient(current.id, pending.socket);
    this.setOutputFlowClientState(current.id, pending.socket, message.nextSeq);
    this.forwardedNextSeqByTerminalId.set(
      current.id,
      Math.max(
        this.forwardedNextSeqByTerminalId.get(current.id) ?? 0,
        message.nextSeq,
      ),
    );
    this.options.hub.sendTerminalSocketMessage(pending.socket, {
      type: "attached",
      session: toTerminalSession(current),
      replayStartSeq: message.replayStartSeq,
      nextSeq: message.nextSeq,
    });
    for (const chunk of message.chunks) {
      this.options.hub.sendTerminalSocketMessage(pending.socket, {
        type: "output",
        chunk: toTerminalOutputChunk(chunk),
      });
    }
  }

  private setOutputFlowClientState(
    terminalId: string,
    socket: TerminalClientSocket,
    nextSeq: number,
  ): void {
    const visible = this.outputAckSocketVisibility.get(socket);
    this.outputFlow.setClientState(terminalId, socket, {
      acknowledgesOutput: visible !== undefined,
      nextSeq,
      visible: visible ?? false,
    });
  }

  private rejectPendingOpenForTerminal(
    args: RejectPendingOpenForTerminalArgs,
  ): void {
    this.pendingOpens.failAllMatching(
      (pending) => pending.terminalId === args.terminalId,
      new ApiError(args.status, args.code, args.message),
    );
  }

  private rejectPendingAttachesForTerminal(
    args: RejectPendingAttachesForTerminalArgs,
  ): void {
    this.pendingAttaches.failAllMatching(
      (pending) => pending.terminalId === args.terminalId,
      new ApiError(409, args.code, args.message),
    );
  }

  private rejectPendingOutputReadsForTerminal(
    args: RejectPendingAttachesForTerminalArgs,
  ): void {
    this.pendingOutputReads.failAllMatching(
      (pending) => pending.terminalId === args.terminalId,
      new ApiError(409, args.code, args.message),
    );
  }

  private failTerminalAttach(
    pending: PendingTerminalAttachKey,
    error: Error,
  ): void {
    if (error === TERMINAL_ATTACH_CANCELLED) {
      return;
    }
    this.outputFlow.removeClient(pending.terminalId, pending.socket);
    this.options.hub.unregisterTerminalClient(
      pending.terminalId,
      pending.socket,
    );
    this.sendTerminalSocketError({
      socket: pending.socket,
      code:
        error instanceof ApiError ? error.body.code : "terminal_attach_failed",
      message: error instanceof ApiError ? error.body.message : error.message,
    });
  }

  private sendTerminalSocketError(args: SendTerminalSocketErrorArgs): void {
    this.options.hub.sendTerminalSocketMessage(args.socket, {
      type: "error",
      code: args.code,
      message: args.message,
    });
  }
}
