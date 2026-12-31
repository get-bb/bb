import {
  terminalClientMessageSchema,
  terminalServerMessageSchema,
} from "@bb/server-contract";
import { ApiError } from "../errors.js";
import type { AppDeps } from "../types.js";
import { parseSocketMessage } from "./decode-payload.js";

type TerminalProtocolDeps = Pick<
  AppDeps,
  "terminalSessions" | "terminalShells"
>;

interface TerminalSocket {
  close(code?: number, reason?: string): void;
  send(data: string): void;
}

interface TerminalSocketOpenArgs {
  outputAcks: boolean;
  socket: TerminalSocket;
  sinceSeq: number;
  terminalId: string;
}

interface TerminalSocketMessageArgs {
  raw: unknown;
  socket: TerminalSocket;
  terminalId: string;
}

interface TerminalSocketCloseArgs {
  socket: TerminalSocket;
  terminalId: string;
}

interface TerminalSocketErrorArgs {
  code: string;
  message: string;
  socket: TerminalSocket;
}

function sendTerminalSocketError(args: TerminalSocketErrorArgs): void {
  const payload = terminalServerMessageSchema.parse({
    type: "error",
    code: args.code,
    message: args.message,
  });
  args.socket.send(JSON.stringify(payload));
}

function closeTerminalSocketWithError(args: TerminalSocketErrorArgs): void {
  sendTerminalSocketError(args);
  args.socket.close(1008, args.code);
}

function closeTerminalSocketForError(
  socket: TerminalSocket,
  error: unknown,
): void {
  if (error instanceof ApiError) {
    closeTerminalSocketWithError({
      socket,
      code: error.body.code,
      message: error.body.message,
    });
    return;
  }
  closeTerminalSocketWithError({
    socket,
    code: "terminal_socket_error",
    message: error instanceof Error ? error.message : String(error),
  });
}

const messagesBeforeStart = new WeakMap<TerminalSocket, unknown[]>();

export function onTerminalSocketOpen(
  deps: TerminalProtocolDeps,
  args: TerminalSocketOpenArgs,
): void {
  const starting = deps.terminalSessions.whenStarted();
  if (starting !== null) {
    messagesBeforeStart.set(args.socket, []);
    void starting.then(() => {
      const messages = messagesBeforeStart.get(args.socket);
      if (messages === undefined) return;
      messagesBeforeStart.delete(args.socket);
      onTerminalSocketOpen(deps, args);
      for (const raw of messages)
        onTerminalSocketMessage(deps, { ...args, raw });
    });
    return;
  }
  try {
    deps.terminalShells.attachBrowserTerminal({
      outputAcks: args.outputAcks,
      socket: args.socket,
      sinceSeq: args.sinceSeq,
      terminalId: args.terminalId,
    });
  } catch (error) {
    closeTerminalSocketForError(args.socket, error);
  }
}

export function onTerminalSocketMessage(
  deps: TerminalProtocolDeps,
  args: TerminalSocketMessageArgs,
): void {
  const waiting = messagesBeforeStart.get(args.socket);
  if (waiting !== undefined) {
    waiting.push(args.raw);
    return;
  }
  const message = parseSocketMessage(
    args.socket,
    args.raw,
    terminalClientMessageSchema,
  );
  if (message === null) {
    return;
  }

  try {
    deps.terminalShells.handleBrowserTerminalMessage({
      message,
      socket: args.socket,
      terminalId: args.terminalId,
    });
  } catch (error) {
    closeTerminalSocketForError(args.socket, error);
  }
}

export function onTerminalSocketClose(
  deps: TerminalProtocolDeps,
  args: TerminalSocketCloseArgs,
): void {
  if (messagesBeforeStart.delete(args.socket)) return;
  deps.terminalShells.detachBrowserTerminal({
    socket: args.socket,
    terminalId: args.terminalId,
  });
}
