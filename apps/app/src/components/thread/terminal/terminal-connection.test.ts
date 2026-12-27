// @vitest-environment jsdom

import { TERMINAL_DATA_MAX_BYTES } from "@bb/domain";
import type { TerminalServerMessage } from "@bb/server-contract";
import { Terminal } from "@xterm/xterm";
import { afterEach, expect, it, vi } from "vitest";
import { makeTerminalSession } from "@/test/fixtures/terminal-sessions";
import {
  connectTerminal,
  encodeTerminalInputChunks,
} from "./terminal-connection";

const wire = vi.hoisted(() => ({
  sendInput: vi.fn<(dataBase64: string) => void>(),
  acknowledged: vi.fn<(nextSeq: number) => void>(),
  options: null as {
    onMessage(message: unknown): void;
    onSequenceGap(): void;
    shouldReconnect(): boolean;
  } | null,
}));

vi.mock("@bb/client-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@bb/client-core")>()),
  TerminalWebSocketTransport: class {
    constructor(options: NonNullable<typeof wire.options>) {
      wire.options = options;
    }
    sendInput = wire.sendInput;
    acknowledgeOutput = wire.acknowledged;
    sendResize() {}
    setVisible() {}
    start() {}
    dispose() {}
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  wire.options = null;
});

const session = makeTerminalSession({ status: "running" });
const receive = (message: TerminalServerMessage) =>
  wire.options?.onMessage(message);
const printed = (seq: number, data: string | Uint8Array) =>
  receive({
    type: "output",
    chunk: { seq, dataBase64: Buffer.from(data).toString("base64") },
  });

function connect() {
  const terminal = new Terminal({ cols: 80, rows: 24 });
  const notices: string[] = [];
  let current = session;
  const connection = connectTerminal({
    getSession: () => current,
    onSessionChange: (next) => {
      current = next;
    },
    options: {
      cols: 80,
      rows: 24,
      onOutput: (data, drawn) => terminal.write(data, drawn),
      onReset: () => terminal.reset(),
      onNotice: (text) => notices.push(text),
      onStateChange: () => {},
    },
  });
  terminal.onData((data) => connection.send(data));
  const drawn = () =>
    new Promise<void>((resolve) => terminal.write("", resolve));
  return { terminal, notices, connection, drawn };
}

it("splits a large paste at the wire limit without losing UTF-8 bytes", () => {
  const input = `${"a".repeat(TERMINAL_DATA_MAX_BYTES - 1)}🙂tail`;
  const chunks = encodeTerminalInputChunks(input).map((chunk) =>
    Buffer.from(chunk, "base64"),
  );
  expect(chunks).toHaveLength(2);
  expect(
    chunks.every((chunk) => chunk.byteLength <= TERMINAL_DATA_MAX_BYTES),
  ).toBe(true);
  expect(Buffer.concat(chunks).toString("utf8")).toBe(input);
});

it("keeps UTF-8 bytes intact when a glyph spans output chunks", async () => {
  const { terminal, drawn } = connect();
  const encoded = new TextEncoder().encode("🙂");
  printed(0, encoded.subarray(0, 2));
  printed(1, encoded.subarray(2));
  await drawn();
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("🙂");
  expect(wire.acknowledged.mock.calls).toEqual([[1], [2]]);
});

it("does not send the replies that old output asks for", async () => {
  const { connection, drawn } = connect();
  receive({ type: "attached", session, nextSeq: 1, replayStartSeq: 0 });
  printed(0, "\u001b[6n");
  expect(connection.isDrawingOldOutput()).toBe(true);
  await drawn();
  expect(connection.isDrawingOldOutput()).toBe(false);
  expect(wire.sendInput).not.toHaveBeenCalled();

  printed(1, "\u001b[6n");
  await drawn();
  expect(
    wire.sendInput.mock.calls.map(([data]) =>
      Buffer.from(data, "base64").toString("utf8"),
    ),
  ).toEqual(["\u001b[1;1R"]);
});

it("counts output as drawn when a renderer takes no callback", () => {
  const onOutput = vi.fn((_data: Uint8Array) => {});
  const connection = connectTerminal({
    getSession: () => session,
    onSessionChange: () => {},
    options: {
      cols: 80,
      rows: 24,
      onOutput: (data) => onOutput(data),
      onReset: () => {},
      onNotice: () => {},
      onStateChange: () => {},
    },
  });
  receive({ type: "attached", session, nextSeq: 1, replayStartSeq: 0 });
  printed(0, "old");
  connection.send("x");
  expect(onOutput).toHaveBeenCalledOnce();
  expect(wire.acknowledged).toHaveBeenCalledExactlyOnceWith(1);
  expect(wire.sendInput).toHaveBeenCalledOnce();
});

it("says once that the terminal exited, and then sends and reconnects no more", () => {
  const { connection, notices } = connect();
  const exited = makeTerminalSession({ status: "exited", exitCode: 3 });
  receive({ type: "exited", session: exited });
  connection.noticeSession(exited);
  connection.send("x");
  expect(notices).toEqual(["Terminal exited with code 3"]);
  expect(wire.sendInput).not.toHaveBeenCalled();
  expect(wire.options?.shouldReconnect()).toBe(false);
});

it("clears the screen when output is lost", async () => {
  const { terminal, notices, drawn } = connect();
  printed(0, "before");
  await drawn();
  wire.options?.onSequenceGap();
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("");
  expect(notices).toEqual([
    "Some terminal output was unavailable after reconnect",
  ]);
});
