import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Readable, Writable } from "node:stream";
import { MAX_JSON_RPC_LINE_BYTES } from "./bounded-line-reader.js";

export const PROVIDER_BRIDGE_RECORD_DIR_ENV = "BB_PROVIDER_BRIDGE_RECORD_DIR";

export const BRIDGE_RECORDING_DIRECTIONS = [
  "runtime→bridge",
  "bridge→runtime",
  "provider→bridge",
  "bridge→provider",
] as const;

export type BridgeRecordingDirection =
  (typeof BRIDGE_RECORDING_DIRECTIONS)[number];

export type BridgeRecordingRuntimeDirection = Extract<
  BridgeRecordingDirection,
  "runtime→bridge" | "bridge→runtime"
>;

export const BRIDGE_RECORDING_PROCESS_SCOPE = "_process";

export interface BridgeRecordingEntry {
  ts: number;
  run: number;
  seq: number;
  dir: BridgeRecordingDirection;
  line: string;
}

export function bridgeRecordingFileName(
  direction: BridgeRecordingDirection,
): string {
  return `${direction}.ndjson`;
}

export interface RecordBridgeLineArgs {
  direction: BridgeRecordingDirection;
  line: string;
  threadId: string | null;
}

export interface BridgeRecorderChildStreams {
  stdin?: Writable | null;
  stdout?: Readable | null;
}

export interface BridgeRecorder {
  record(args: RecordBridgeLineArgs): void;
  recordRuntimeLine(
    direction: BridgeRecordingRuntimeDirection,
    line: string,
  ): void;
  recordChildIo(
    child: BridgeRecorderChildStreams,
    scope: { threadId: string | null },
  ): void;
  close(): void;
}

export function createRecordingLineSplitter(
  onLine: (line: string) => void,
  maxLineBytes: number = MAX_JSON_RPC_LINE_BYTES,
): { push: (chunk: string | Uint8Array) => void } {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let discarding = false;
  return {
    push(chunk) {
      const text =
        typeof chunk === "string" ? chunk : decoder.write(Buffer.from(chunk));
      let start = 0;
      for (;;) {
        const newlineIndex = text.indexOf("\n", start);
        if (newlineIndex === -1) {
          break;
        }
        if (!discarding) {
          const line = pending + text.slice(start, newlineIndex);
          onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
        }
        discarding = false;
        pending = "";
        start = newlineIndex + 1;
      }
      if (discarding) {
        return;
      }
      pending += text.slice(start);
      if (Buffer.byteLength(pending) > maxLineBytes) {
        discarding = true;
        pending = "";
      }
    },
  };
}

function safeScopeSegment(threadId: string | null): string {
  if (threadId === null || threadId === "") {
    return BRIDGE_RECORDING_PROCESS_SCOPE;
  }
  const sanitized = threadId.replace(/[^A-Za-z0-9_.-]+/g, "-");
  return sanitized === "" || sanitized.startsWith("_")
    ? `t-${sanitized}`
    : sanitized;
}

type JsonObject = Record<string, unknown>;

function parseJsonObjectLine(line: string): JsonObject | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  return asJsonObject(parsed);
}

function asJsonObject(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function jsonRpcId(message: JsonObject): string | number | undefined {
  return typeof message.id === "string" || typeof message.id === "number"
    ? message.id
    : undefined;
}

function pendingKey(id: string | number): string {
  return `${typeof id}:${String(id)}`;
}

const MCP_SIGN_IN_METHODS: ReadonlySet<string> = new Set([
  "thread/mcpSignIn/start",
  "thread/mcpSignIn/complete",
  "mcpServer/oauth/login",
  "mcpServer/oauthLogin/completed",
]);

const CLAUDE_MCP_SIGN_IN_SUBTYPES: ReadonlySet<string> = new Set([
  "mcp_authenticate",
  "mcp_oauth_callback_url",
]);

const MCP_SIGN_IN_PAYLOAD_NOT_RECORDED = "MCP sign-in payload not recorded";

const ANSWERING_DIRECTION: Record<
  BridgeRecordingDirection,
  BridgeRecordingDirection
> = {
  "runtime→bridge": "bridge→runtime",
  "bridge→runtime": "runtime→bridge",
  "bridge→provider": "provider→bridge",
  "provider→bridge": "bridge→provider",
};

function createMcpSignInFrameStubber(): (args: {
  direction: BridgeRecordingDirection;
  message: JsonObject;
  scope: string;
}) => string | null {
  const signInRequests = new Map<string, string>();
  const requestKey = (
    direction: BridgeRecordingDirection,
    scope: string,
    id: string | number,
  ) => `${direction}\u0000${scope}\u0000${pendingKey(id)}`;
  return ({ direction, message, scope }) => {
    const id = jsonRpcId(message);
    if (typeof message.method === "string") {
      if (!MCP_SIGN_IN_METHODS.has(message.method)) return null;
      if (id !== undefined) {
        signInRequests.set(requestKey(direction, scope, id), message.method);
      }
      return JSON.stringify({
        ...(message.jsonrpc === undefined ? {} : { jsonrpc: message.jsonrpc }),
        ...(id === undefined ? {} : { id }),
        method: message.method,
        payload: MCP_SIGN_IN_PAYLOAD_NOT_RECORDED,
      });
    }
    if (id !== undefined) {
      const key = requestKey(ANSWERING_DIRECTION[direction], scope, id);
      const answers = signInRequests.get(key);
      if (answers === undefined) return null;
      signInRequests.delete(key);
      const error = asJsonObject(message.error);
      return JSON.stringify({
        ...(message.jsonrpc === undefined ? {} : { jsonrpc: message.jsonrpc }),
        id,
        answers,
        ok: error === null,
        ...(error !== null && typeof error.code === "number"
          ? { error: { code: error.code } }
          : {}),
        payload: MCP_SIGN_IN_PAYLOAD_NOT_RECORDED,
      });
    }
    if (message.type === "control_request") {
      const request = asJsonObject(message.request);
      if (
        request === null ||
        typeof request.subtype !== "string" ||
        !CLAUDE_MCP_SIGN_IN_SUBTYPES.has(request.subtype)
      ) {
        return null;
      }
      if (typeof message.request_id === "string") {
        signInRequests.set(
          requestKey(direction, scope, message.request_id),
          request.subtype,
        );
      }
      return JSON.stringify({
        type: message.type,
        request_id: message.request_id,
        request: { subtype: request.subtype },
        payload: MCP_SIGN_IN_PAYLOAD_NOT_RECORDED,
      });
    }
    if (message.type === "control_response") {
      const response = asJsonObject(message.response);
      if (response === null || typeof response.request_id !== "string") {
        return null;
      }
      const key = requestKey(
        ANSWERING_DIRECTION[direction],
        scope,
        response.request_id,
      );
      const answers = signInRequests.get(key);
      if (answers === undefined) return null;
      signInRequests.delete(key);
      return JSON.stringify({
        type: message.type,
        response: {
          subtype: response.subtype,
          request_id: response.request_id,
        },
        answers,
        ok: response.subtype === "success",
        payload: MCP_SIGN_IN_PAYLOAD_NOT_RECORDED,
      });
    }
    return null;
  };
}

export function createBridgeRecorder(args: { dir: string }): BridgeRecorder {
  const dir = resolve(args.dir);
  const fds = new Map<string, number>();
  const runtimeRequestThreads = new Map<string, string | null>();
  const bridgeRequestThreads = new Map<string, string | null>();
  const run = Date.now();
  const stubMcpSignInFrame = createMcpSignInFrameStubber();
  let seq = 0;
  let closed = false;

  function fdFor(scope: string, direction: BridgeRecordingDirection): number {
    const key = `${scope}\u0000${direction}`;
    const existing = fds.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const scopeDir = join(dir, scope);
    mkdirSync(scopeDir, { recursive: true });
    const fd = openSync(
      join(scopeDir, bridgeRecordingFileName(direction)),
      "a",
    );
    fds.set(key, fd);
    return fd;
  }

  function write(
    recordArgs: RecordBridgeLineArgs,
    message: JsonObject | null,
    stubScope: string,
  ): void {
    if (closed) {
      return;
    }
    seq += 1;
    const stub =
      message === null
        ? null
        : stubMcpSignInFrame({
            direction: recordArgs.direction,
            message,
            scope: stubScope,
          });
    const entry: BridgeRecordingEntry = {
      ts: Date.now(),
      run,
      seq,
      dir: recordArgs.direction,
      line: stub ?? recordArgs.line,
    };
    try {
      writeSync(
        fdFor(safeScopeSegment(recordArgs.threadId), recordArgs.direction),
        `${JSON.stringify(entry)}\n`,
      );
    } catch (error) {
      process.stderr.write(
        `provider bridge recorder: failed to append to ${dir}: ${
          error instanceof Error ? error.message : String(error)
        }\n`,
      );
    }
  }

  function record(recordArgs: RecordBridgeLineArgs): void {
    if (closed) {
      return;
    }
    write(
      recordArgs,
      parseJsonObjectLine(recordArgs.line),
      recordArgs.threadId ?? "",
    );
  }

  function recordRuntimeLine(
    direction: BridgeRecordingRuntimeDirection,
    line: string,
  ): void {
    if (closed) {
      return;
    }
    const message = parseJsonObjectLine(line);
    const params = message === null ? null : asJsonObject(message.params);
    let threadId: string | null =
      typeof params?.threadId === "string" ? params.threadId : null;
    const id = message === null ? undefined : jsonRpcId(message);
    if (message !== null && id !== undefined) {
      const key = pendingKey(id);
      if (typeof message.method === "string") {
        (direction === "runtime→bridge"
          ? runtimeRequestThreads
          : bridgeRequestThreads
        ).set(key, threadId);
      } else {
        const pending =
          direction === "runtime→bridge"
            ? bridgeRequestThreads
            : runtimeRequestThreads;
        const owner = pending.get(key);
        if (owner !== undefined) {
          pending.delete(key);
          threadId = owner;
        }
      }
    }
    write({ direction, line, threadId }, message, "");
  }

  function recordChildIo(
    child: BridgeRecorderChildStreams,
    scope: { threadId: string | null },
  ): void {
    const { stdin, stdout } = child;
    if (stdout) {
      const splitter = createRecordingLineSplitter((line) =>
        record({
          direction: "provider→bridge",
          line,
          threadId: scope.threadId,
        }),
      );
      stdout.on("data", (chunk: Buffer | string) => splitter.push(chunk));
    }
    if (stdin) {
      const splitter = createRecordingLineSplitter((line) =>
        record({
          direction: "bridge→provider",
          line,
          threadId: scope.threadId,
        }),
      );
      const originalWrite = stdin.write.bind(stdin);
      stdin.write = ((
        chunk: string | Uint8Array,
        ...rest: unknown[]
      ): boolean => {
        splitter.push(chunk);
        return (originalWrite as (...args: unknown[]) => boolean)(
          chunk,
          ...rest,
        );
      }) as typeof stdin.write;
    }
  }

  return {
    record,
    recordRuntimeLine,
    recordChildIo,
    close() {
      closed = true;
      for (const fd of fds.values()) {
        try {
          closeSync(fd);
        } catch {}
      }
      fds.clear();
    },
  };
}

const RECORDER_GLOBAL_KEY = Symbol.for("bb.providerBridgeRecorder");

interface RecorderGlobalSlot {
  recorder: BridgeRecorder | null;
  resolved: boolean;
}

function globalSlot(): RecorderGlobalSlot {
  const holder = globalThis as unknown as Record<symbol, RecorderGlobalSlot>;
  const existing = holder[RECORDER_GLOBAL_KEY];
  if (existing !== undefined) {
    return existing;
  }
  const slot: RecorderGlobalSlot = { recorder: null, resolved: false };
  holder[RECORDER_GLOBAL_KEY] = slot;
  return slot;
}

export function getBridgeRecorder(): BridgeRecorder | null {
  const slot = globalSlot();
  if (!slot.resolved) {
    slot.resolved = true;
    const dir = process.env[PROVIDER_BRIDGE_RECORD_DIR_ENV];
    if (dir !== undefined && dir.trim() !== "") {
      slot.recorder = createBridgeRecorder({ dir: dir.trim() });
    }
  }
  return slot.recorder;
}

export function experimental_isProviderBridgeRecording(): boolean {
  return getBridgeRecorder() !== null;
}

export function experimental_recordProviderChildIo(
  child: BridgeRecorderChildStreams,
  scope: { threadId: string | null },
): void {
  getBridgeRecorder()?.recordChildIo(child, scope);
}
