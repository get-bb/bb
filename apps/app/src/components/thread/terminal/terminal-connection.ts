import { TerminalWebSocketTransport } from "@bb/client-core";
import { TERMINAL_DATA_MAX_BYTES } from "@bb/domain";
import type {
  TerminalServerMessage,
  TerminalSession,
} from "@bb/server-contract";
import type {
  ExperimentalTerminalConnection,
  ExperimentalTerminalConnectOptions,
} from "@get-bb/plugin-sdk";
import { decodeBase64Bytes } from "@/lib/base64-bytes";
import { buildTerminalWebSocketUrl } from "./terminal-websocket-url";

export interface TerminalConnection extends ExperimentalTerminalConnection {
  isDrawingOldOutput(): boolean;
  noticeSession(session: TerminalSession): void;
}

interface ConnectTerminalArgs {
  getSession(): TerminalSession;
  onSessionChange(session: TerminalSession): void;
  options: ExperimentalTerminalConnectOptions;
}

function encodeBytesBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function encodeTerminalInputChunks(value: string): string[] {
  const bytes = new TextEncoder().encode(value);
  const chunks: string[] = [];
  for (
    let offset = 0;
    offset < bytes.byteLength;
    offset += TERMINAL_DATA_MAX_BYTES
  ) {
    chunks.push(
      encodeBytesBase64(
        bytes.subarray(offset, offset + TERMINAL_DATA_MAX_BYTES),
      ),
    );
  }
  return chunks;
}

export function connectTerminal({
  getSession,
  onSessionChange,
  options,
}: ConnectTerminalArgs): TerminalConnection {
  let closed = false;
  let liveOutputSeq: number | null = null;
  let oldOutputBeingDrawn = 0;
  let exitNoticed = false;

  function noticeSession(session: TerminalSession): void {
    if (session.status !== "exited") {
      exitNoticed = false;
      return;
    }
    if (exitNoticed || closed) return;
    exitNoticed = true;
    options.onNotice(
      session.exitCode === null
        ? "Terminal exited"
        : `Terminal exited with code ${session.exitCode}`,
    );
  }

  function receive(message: TerminalServerMessage): void {
    switch (message.type) {
      case "attached":
        liveOutputSeq = message.nextSeq;
        onSessionChange(message.session);
        return;
      case "session-updated":
        onSessionChange(message.session);
        return;
      case "exited":
        onSessionChange(message.session);
        noticeSession(message.session);
        return;
      case "error":
        options.onNotice(`Terminal error: ${message.message}`);
        return;
      case "output": {
        const { seq, dataBase64 } = message.chunk;
        const isOld = liveOutputSeq !== null && seq < liveOutputSeq;
        let drawn = false;
        if (isOld) oldOutputBeingDrawn += 1;
        const noticeDrawn = () => {
          if (drawn) return;
          drawn = true;
          if (isOld) oldOutputBeingDrawn -= 1;
          transport.acknowledgeOutput(seq + 1);
        };
        options.onOutput(decodeBase64Bytes(dataBase64), noticeDrawn);
        if (options.onOutput.length < 2) noticeDrawn();
        return;
      }
      case "pong":
        return;
    }
  }

  const transport = new TerminalWebSocketTransport({
    onConnectionState: (state) => {
      if (!closed) options.onStateChange(state);
    },
    onInputOverflow: (maxBytes) =>
      options.onNotice(
        `Terminal input queue is full (${maxBytes} bytes); input was not sent`,
      ),
    onInvalidMessage: () =>
      options.onNotice("Terminal received an invalid server message"),
    onMessage: receive,
    onSequenceGap: () => {
      options.onReset();
      options.onNotice("Some terminal output was unavailable after reconnect");
    },
    shouldReconnect: () => !closed && getSession().status === "running",
    url: buildTerminalWebSocketUrl({ terminalId: getSession().id }),
  });

  const reportVisibility = () =>
    transport.setVisible(document.visibilityState === "visible");

  noticeSession(getSession());
  transport.sendResize(options.cols, options.rows);
  reportVisibility();
  document.addEventListener("visibilitychange", reportVisibility);
  transport.start();

  return {
    send(data) {
      if (
        closed ||
        oldOutputBeingDrawn > 0 ||
        getSession().status !== "running"
      ) {
        return;
      }
      for (const chunk of encodeTerminalInputChunks(data)) {
        transport.sendInput(chunk);
      }
    },
    resize: ({ cols, rows }) => transport.sendResize(cols, rows),
    close() {
      if (closed) return;
      closed = true;
      document.removeEventListener("visibilitychange", reportVisibility);
      transport.dispose();
    },
    isDrawingOldOutput: () => oldOutputBeingDrawn > 0,
    noticeSession,
  };
}
