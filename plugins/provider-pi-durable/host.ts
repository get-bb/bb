import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import { lineDiff } from "./src/line-diff.js";
import {
  machineHostContract,
  machineHostSignals,
  MAX_EXEC_OUTPUT_CHARS,
  MAX_READ_CHARS,
} from "./src/machine-contract.js";

const OUTPUT_FLUSH_MS = 100;
const KILL_GRACE_MS = 2_000;

function resolvePath(path: string): string {
  if (path === "~") {
    return homedir();
  }
  if (path.startsWith("~/")) {
    return join(homedir(), path.slice(2));
  }
  return isAbsolute(path) ? path : resolve(homedir(), path);
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export default experimental_defineHostEntry({
  contract: machineHostContract,
  experimental_signals: machineHostSignals,
  handlers: {
    describe: () => ({
      hostname: hostname(),
      platform: process.platform,
      homeDirectory: homedir(),
    }),

    exec: async (input, context) => {
      const cwd = resolvePath(input.cwd ?? "~");
      const startedAt = Date.now();
      const windows = process.platform === "win32";
      const child = spawn(
        windows ? "cmd.exe" : "/bin/sh",
        windows ? ["/d", "/s", "/c", input.command] : ["-c", input.command],
        { cwd, detached: !windows, stdio: ["ignore", "pipe", "pipe"] },
      );
      let output = "";
      let truncated = false;
      let pending = "";
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      let sending = Promise.resolve();
      let timedOut = false;

      const flush = (): void => {
        if (flushTimer !== null) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (pending.length === 0) {
          return;
        }
        const text = pending;
        pending = "";
        sending = sending
          .then(() =>
            context.experimental_emitSignal("execOutput", {
              callId: input.callId,
              text,
            }),
          )
          .catch(() => undefined);
      };
      const onData = (chunk: Buffer): void => {
        const text = chunk.toString("utf8");
        const room = MAX_EXEC_OUTPUT_CHARS - output.length;
        if (room <= 0) {
          truncated = true;
          return;
        }
        const kept = text.slice(0, room);
        truncated = truncated || kept.length < text.length;
        output += kept;
        pending += kept;
        flushTimer ??= setTimeout(flush, OUTPUT_FLUSH_MS);
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);

      const kill = (signal: NodeJS.Signals): void => {
        if (child.pid === undefined) {
          return;
        }
        try {
          if (windows) {
            child.kill(signal);
          } else {
            process.kill(-child.pid, signal);
          }
        } catch {}
      };
      const stop = (): void => {
        kill("SIGTERM");
        setTimeout(() => {
          kill("SIGKILL");
        }, KILL_GRACE_MS).unref();
      };
      const timeout = setTimeout(() => {
        timedOut = true;
        stop();
      }, input.timeoutMs);
      context.signal.addEventListener("abort", stop, { once: true });
      try {
        let startError: string | null = null;
        const exitCode = await new Promise<number | null>((done) => {
          child.once("error", (error) => {
            startError = error.message;
            done(null);
          });
          child.once("close", (code) => {
            done(code);
          });
        });
        flush();
        await sending;
        return {
          cwd,
          exitCode,
          output,
          truncated,
          timedOut,
          durationMs: Date.now() - startedAt,
          startError,
        };
      } finally {
        clearTimeout(timeout);
        context.signal.removeEventListener("abort", stop);
      }
    },

    read: async (input) => {
      const path = resolvePath(input.path);
      const content = await readFile(path, "utf8");
      return {
        path,
        content: content.slice(0, MAX_READ_CHARS),
        truncated: content.length > MAX_READ_CHARS,
        bytes: (await stat(path)).size,
      };
    },

    write: async (input) => {
      const path = resolvePath(input.path);
      const before = await readText(path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, input.content, "utf8");
      return {
        path,
        created: before === null,
        bytes: Buffer.byteLength(input.content, "utf8"),
        diff: lineDiff(path, before ?? "", input.content),
      };
    },

    edit: async (input) => {
      const path = resolvePath(input.path);
      const before = await readText(path);
      if (before === null) {
        throw new Error(`${path} does not exist`);
      }
      const first = before.indexOf(input.oldText);
      if (first === -1) {
        throw new Error(`The text to replace was not found in ${path}`);
      }
      if (before.indexOf(input.oldText, first + 1) !== -1) {
        throw new Error(
          `The text to replace occurs more than once in ${path}: give more of the lines around it`,
        );
      }
      const after =
        before.slice(0, first) +
        input.newText +
        before.slice(first + input.oldText.length);
      await writeFile(path, after, "utf8");
      return { path, diff: lineDiff(path, before, after) };
    },
  },
});
