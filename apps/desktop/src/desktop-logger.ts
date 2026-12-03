import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DesktopAutoUpdateLogger } from "./desktop-auto-update.js";

const MAX_LOG_BYTES = 10 * 1024 * 1024;
const MAX_ARCHIVED_LOG_FILES = 4;
const guardedStderrStreams = new WeakSet<NodeJS.WriteStream>();
const brokenStderrStreams = new WeakSet<NodeJS.WriteStream>();

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function isClosedStreamError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "EPIPE" || error.code === "ERR_STREAM_DESTROYED")
  );
}

function ensureStderrGuarded(stream: NodeJS.WriteStream): void {
  if (guardedStderrStreams.has(stream)) return;
  guardedStderrStreams.add(stream);
  stream.on("error", (error: unknown) => {
    if (isClosedStreamError(error)) {
      brokenStderrStreams.add(stream);
      return;
    }
    if (stream.listenerCount("error") === 1) {
      throw error;
    }
  });
}

export function createDesktopLogger(args: {
  logDir: string;
}): DesktopAutoUpdateLogger {
  const filePath = join(args.logDir, "desktop.log");
  let logDirReady = false;
  let reportedWriteFailure = false;
  ensureStderrGuarded(process.stderr);

  function writeStderr(message: string): void {
    const stream = process.stderr;
    if (
      brokenStderrStreams.has(stream) ||
      stream.destroyed ||
      !stream.writable ||
      stream.writableEnded
    ) {
      return;
    }
    ensureStderrGuarded(stream);
    try {
      stream.write(`${message}\n`);
    } catch (error) {
      if (isClosedStreamError(error)) {
        brokenStderrStreams.add(stream);
      }
    }
  }

  function currentLogBytes(): number {
    try {
      return statSync(filePath).size;
    } catch (error) {
      if (isMissingFileError(error)) return 0;
      throw error;
    }
  }

  function archivePath(index: number): string {
    return join(args.logDir, `desktop.${index}.log`);
  }

  function rotate(): void {
    for (let index = MAX_ARCHIVED_LOG_FILES; index > 1; index -= 1) {
      try {
        renameSync(archivePath(index - 1), archivePath(index));
      } catch (error) {
        if (!isMissingFileError(error)) throw error;
      }
    }
    renameSync(filePath, archivePath(1));
  }

  function write(level: number, message: string): void {
    const record = `${JSON.stringify({ component: "desktop", level, time: Date.now(), msg: message })}\n`;
    try {
      if (!logDirReady) {
        mkdirSync(args.logDir, { recursive: true });
        logDirReady = true;
      }
      const size = currentLogBytes();
      if (size > 0 && size + Buffer.byteLength(record) > MAX_LOG_BYTES) {
        rotate();
      }
      appendFileSync(filePath, record, { mode: 0o600 });
      reportedWriteFailure = false;
    } catch (error) {
      logDirReady = false;
      if (!reportedWriteFailure) {
        reportedWriteFailure = true;
        writeStderr(
          `[desktop] could not write ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    writeStderr(message);
  }

  return {
    error: (message) => write(50, message),
    info: (message) => write(30, message),
    warn: (message) => write(40, message),
  };
}
