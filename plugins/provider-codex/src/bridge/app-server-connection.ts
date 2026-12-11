import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import {
  BRIDGE_JSON_RPC_ERRORS,
  experimental_killPortableProcess,
  experimental_readBoundedLines,
  experimental_recordProviderChildIo,
  experimental_serializeJsonRpcLine,
  experimental_spawnPortableProcess,
} from "@get-bb/plugin-sdk/provider-bridge";
import type { z } from "zod";

const STDERR_TAIL_MAX_CHUNKS = 40;
const CLOSE_AFTER_EXIT_GRACE_MS = 1_000;
const TERMINATE_ESCALATION_MS = 1_000;
const KILL_ESCALATION_MS = 4_000;
const CLOSED_STDIN_ERROR_CODES = new Set([
  "EPIPE",
  "EOF",
  "ERR_STREAM_DESTROYED",
]);

export interface CodexAppServerRequestResponder {
  readonly requestId: string | number;
  result(value: unknown): void;
  error(code: number, message: string): void;
}

export interface CodexAppServerExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderrTail: string;
  spawnFailed: boolean;
}

export class CodexAppServerTimeoutError extends Error {
  readonly code = BRIDGE_JSON_RPC_ERRORS.PROVIDER_TIMEOUT;

  constructor(method: string, timeoutMs: number) {
    super(`codex app-server did not answer ${method} within ${timeoutMs}ms`);
    this.name = "CodexAppServerTimeoutError";
  }
}

interface CreateCodexAppServerConnectionOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  recordThreadId: string | null;
  onNotification(method: string, params: unknown): void;
  onRequest(
    method: string,
    params: unknown,
    responder: CodexAppServerRequestResponder,
  ): void;
  onExit(info: CodexAppServerExitInfo): void;
}

interface CodexAppServerRequestArgs<TResult> {
  method: string;
  params?: unknown;
  resultSchema: z.ZodType<TResult>;
  timeoutMs?: number;
}

export interface CodexAppServerConnection {
  request<TResult>(args: CodexAppServerRequestArgs<TResult>): Promise<TResult>;
  kill(): Promise<void>;
  readonly exited: boolean;
}

export class CodexAppServerExitedError extends Error {
  readonly spawnFailed: boolean;

  constructor(message: string, options?: { spawnFailed?: boolean }) {
    super(message);
    this.name = "CodexAppServerExitedError";
    this.spawnFailed = options?.spawnFailed ?? false;
  }
}

export class CodexAppServerRpcError extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "CodexAppServerRpcError";
  }
}

interface PendingChildRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeout: NodeJS.Timeout | null;
}

interface ParsedChildMessage {
  id?: string | number;
  method?: string;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
  params?: unknown;
}

function parseChildLine(line: string): ParsedChildMessage | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as ParsedChildMessage;
}

function isClosedChildStdinError(error: Error): boolean {
  return (
    "code" in error &&
    typeof error.code === "string" &&
    CLOSED_STDIN_ERROR_CODES.has(error.code)
  );
}

export function createCodexAppServerConnection(
  options: CreateCodexAppServerConnectionOptions,
): CodexAppServerConnection {
  const child: ChildProcess = experimental_spawnPortableProcess({
    command: options.command,
    args: options.args,
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  experimental_recordProviderChildIo(child, {
    threadId: options.recordThreadId,
  });

  const pending = new Map<number, PendingChildRequest>();
  const stderrChunks: string[] = [];
  let nextRequestId = 1;
  let finalized = false;
  let spawnFailed = false;
  let exitStatus: {
    code: number | null;
    signal: NodeJS.Signals | null;
  } | null = null;
  let killStarted = false;
  let stdinFailure: CodexAppServerExitedError | null = null;
  let closeGraceTimer: NodeJS.Timeout | null = null;
  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  function pushStderrChunk(chunk: string): void {
    stderrChunks.push(chunk);
    if (stderrChunks.length > STDERR_TAIL_MAX_CHUNKS) {
      stderrChunks.shift();
    }
  }

  function rejectAllPending(error: Error): void {
    for (const [, request] of pending) {
      if (request.timeout !== null) {
        clearTimeout(request.timeout);
      }
      request.reject(error);
    }
    pending.clear();
  }

  function killChild(): Promise<void> {
    if (finalized || killStarted) {
      return exitPromise;
    }
    killStarted = true;
    const termination = setTimeout(() => {
      if (!finalized && exitStatus === null) {
        experimental_killPortableProcess(child, "SIGTERM");
      }
    }, TERMINATE_ESCALATION_MS);
    termination.unref?.();
    const escalation = setTimeout(() => {
      if (!finalized) {
        experimental_killPortableProcess(child, "SIGKILL");
      }
    }, KILL_ESCALATION_MS);
    escalation.unref?.();
    child.stdin?.end();
    return exitPromise;
  }

  function handleBrokenStdin(error: Error): void {
    if (
      finalized ||
      killStarted ||
      exitStatus !== null ||
      stdinFailure !== null
    ) {
      return;
    }
    const code =
      "code" in error && typeof error.code === "string"
        ? ` (${error.code})`
        : "";
    const detail = `stdin failed${code}: ${error.message}`;
    stdinFailure = new CodexAppServerExitedError(`codex app-server ${detail}`);
    pushStderrChunk(detail);
    killStarted = true;
    experimental_killPortableProcess(child, "SIGKILL");
  }

  function writeLine(message: object): void {
    if (killStarted || finalized || stdinFailure !== null) {
      return;
    }
    const stdin = child.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      if (exitStatus === null) {
        handleBrokenStdin(new Error("stdin is not writable"));
      }
      return;
    }
    stdin.write(`${experimental_serializeJsonRpcLine(message)}\n`);
  }

  function finalizeExit(status: {
    code: number | null;
    signal: NodeJS.Signals | null;
  }): void {
    if (finalized) {
      return;
    }
    finalized = true;
    if (closeGraceTimer !== null) {
      clearTimeout(closeGraceTimer);
      closeGraceTimer = null;
    }
    child.stdout?.destroy();
    child.stderr?.destroy();
    const stderrTail = stderrChunks.join("\n");
    rejectAllPending(
      new CodexAppServerExitedError(
        `codex app-server exited (code ${status.code ?? "null"}, signal ${status.signal ?? "null"})${
          stderrTail ? `: ${stderrTail}` : ""
        }`,
        { spawnFailed },
      ),
    );
    try {
      options.onExit({ ...status, stderrTail, spawnFailed });
    } finally {
      resolveExit();
    }
  }

  function handleStdoutLine(line: string): void {
    if (finalized) {
      return;
    }
    const message = parseChildLine(line);
    if (!message) {
      return;
    }

    const id = message.id;
    if (
      (typeof id === "string" || typeof id === "number") &&
      message.method === undefined
    ) {
      const numericId = typeof id === "number" ? id : Number(id);
      const request = pending.get(numericId);
      if (!request) {
        return;
      }
      pending.delete(numericId);
      if (request.timeout !== null) {
        clearTimeout(request.timeout);
      }
      if (message.error) {
        request.reject(
          new CodexAppServerRpcError(
            message.error.message ??
              `codex app-server returned error code ${message.error.code ?? "unknown"}`,
            message.error.code,
            message.error.data,
          ),
        );
      } else {
        request.resolve(message.result);
      }
      return;
    }

    if (typeof message.method !== "string") {
      return;
    }

    if (typeof id === "string" || typeof id === "number") {
      let settled = false;
      options.onRequest(message.method, message.params, {
        requestId: id,
        result(value) {
          if (settled || finalized) return;
          settled = true;
          writeLine({ jsonrpc: "2.0", id, result: value ?? null });
        },
        error(code, errorMessage) {
          if (settled || finalized) return;
          settled = true;
          writeLine({
            jsonrpc: "2.0",
            id,
            error: { code, message: errorMessage },
          });
        },
      });
      return;
    }

    options.onNotification(message.method, message.params);
  }

  if (child.stdout) {
    experimental_readBoundedLines({
      input: child.stdout,
      onLine: handleStdoutLine,
      onOverflow(bytes) {
        process.stderr.write(
          `codex bridge: dropped a ${bytes}-byte stdout line\n`,
        );
      },
    });
  }

  if (child.stderr) {
    const stderrLines = createInterface({
      input: child.stderr,
      terminal: false,
    });
    stderrLines.on("line", (line) => {
      pushStderrChunk(line);
    });
  }

  child.on("error", (error) => {
    spawnFailed = true;
    pushStderrChunk(error.message);
    finalizeExit({ code: null, signal: null });
  });

  child.stdin?.on("error", (error) => {
    if (!isClosedChildStdinError(error)) {
      throw error;
    }
    handleBrokenStdin(error);
  });

  child.on("exit", (code, signal) => {
    exitStatus = { code: code ?? null, signal: signal ?? null };
    closeGraceTimer = setTimeout(() => {
      finalizeExit(exitStatus ?? { code: null, signal: null });
    }, CLOSE_AFTER_EXIT_GRACE_MS);
    closeGraceTimer.unref?.();
  });

  child.on("close", (code, signal) => {
    finalizeExit(exitStatus ?? { code: code ?? null, signal: signal ?? null });
  });

  return {
    get exited() {
      return finalized || stdinFailure !== null;
    },

    request({ method, params, resultSchema, timeoutMs }) {
      if (finalized || killStarted) {
        return Promise.reject(
          new CodexAppServerExitedError("codex app-server is not running", {
            spawnFailed,
          }),
        );
      }
      if (stdinFailure !== null) {
        return Promise.reject(stdinFailure);
      }
      const id = nextRequestId;
      nextRequestId += 1;
      return new Promise((resolve, reject) => {
        const entry: PendingChildRequest = {
          resolve: (value) => {
            const parsed = resultSchema.safeParse(value);
            if (parsed.success) {
              resolve(parsed.data);
            } else {
              reject(
                new Error(
                  `codex app-server returned an unexpected ${method} result: ${parsed.error.message}`,
                ),
              );
            }
          },
          reject,
          timeout: null,
        };
        if (timeoutMs !== undefined) {
          entry.timeout = setTimeout(() => {
            pending.delete(id);
            reject(new CodexAppServerTimeoutError(method, timeoutMs));
          }, timeoutMs);
          entry.timeout.unref?.();
        }
        pending.set(id, entry);
        writeLine({ jsonrpc: "2.0", id, method, params });
      });
    },

    kill() {
      return killChild();
    },
  };
}
