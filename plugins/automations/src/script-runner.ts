import { sliceUtf16Head } from "@get-bb/plugin/server";
import {
  experimental_hostToolchain as hostToolchain,
  experimental_execHostFile,
  experimental_spawnHostProcess as spawn,
} from "@get-bb/plugin-sdk/process";
import type { ChildProcess } from "node:child_process";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { mkdir, stat } from "node:fs/promises";
import {
  AUTOMATION_SCRIPT_TIMEOUT_MAX_MS,
  type AutomationScriptInterpreter,
} from "./schemas.js";
import {
  resolveAutomationScriptPath,
  resolveDefaultInterpreter,
  scriptsRoot,
} from "./script-files.js";

const execFileAsync = experimental_execHostFile;
const SCRIPT_OUTPUT_MAX_BYTES = 1024 * 1024;
const SCRIPT_FAILURE_DETAIL_MAX_CHARS = 200;
const SCRIPT_TERMINATE_GRACE_MS = 1_000;
const SCRIPT_STOP_WAIT_MS = 3_000;
const SCRIPT_INTERRUPTED_REASON =
  "interrupted: the automations plugin stopped before the script finished";

let verifiedBbPath: string | null = null;

const BB_NOT_INJECTED_WARNING =
  "[bb] warning: could not locate the bb CLI, so `bb` is not on PATH for this script.";

async function commandWorks(command: string, args: string[]): Promise<boolean> {
  try {
    await execFileAsync(command, args, { timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

async function resolveBbBinary(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const candidate = hostToolchain.resolve("bb", { env });
  if (candidate === null) return null;
  if (candidate === verifiedBbPath) return candidate;
  if (!(await commandWorks(candidate, ["--version"]))) return null;
  verifiedBbPath = candidate;
  return candidate;
}

export function scriptPathEnv(
  bbPath: string | null,
  inheritedPath: string | undefined,
): string {
  const basePath = inheritedPath ?? "";
  if (bbPath === null || !isAbsolute(bbPath)) {
    return basePath;
  }
  const bbDir = dirname(bbPath);
  return basePath.length > 0 ? `${bbDir}${delimiter}${basePath}` : bbDir;
}

export function isWakeAgentSuppressed(output: string): boolean {
  const lines = output
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines[lines.length - 1];
  if (last === undefined) return false;
  try {
    const parsed: unknown = JSON.parse(last);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      "wakeAgent" in parsed &&
      (parsed as { wakeAgent: unknown }).wakeAgent === false
    );
  } catch {
    return false;
  }
}

export interface ScriptRunResult {
  exitCode: number | null;
  output: string;
  stderr: string;
  timedOut: boolean;
  interrupted: boolean;
}

export interface ScriptRunScope {
  readonly signal: AbortSignal;
  track(
    automationId: string,
    scriptFile: string | undefined,
    run: Promise<void>,
  ): Promise<void>;
  runsUsing(automationId: string, scriptFile: string): Promise<void>[];
  stop(): Promise<void>;
}

export function createScriptRunScope(): ScriptRunScope {
  const controller = new AbortController();
  const running = new Map<
    Promise<void>,
    { automationId: string; scriptFile: string | undefined }
  >();
  return {
    signal: controller.signal,
    track(automationId, scriptFile, run) {
      running.set(run, { automationId, scriptFile });
      const untrack = (): void => {
        running.delete(run);
      };
      run.then(untrack, untrack);
      return run;
    },
    runsUsing(automationId, scriptFile) {
      const users: Promise<void>[] = [];
      for (const [run, file] of running) {
        if (
          file.automationId === automationId &&
          file.scriptFile === scriptFile
        ) {
          users.push(run);
        }
      }
      return users;
    },
    async stop() {
      controller.abort();
      let waitTimer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled(running.keys()),
        new Promise<void>((resolve) => {
          waitTimer = setTimeout(resolve, SCRIPT_STOP_WAIT_MS);
        }),
      ]);
      clearTimeout(waitTimer);
    },
  };
}

interface ScriptRunOutcome {
  status: "succeeded" | "failed" | "skipped";
  output: string | null;
  exitCode: number | null;
  error: string | null;
  skipReason: string | null;
}

function firstStderrLine(stderr: string): string | null {
  let start = 0;
  while (start < stderr.length) {
    const newline = stderr.indexOf("\n", start);
    const lineEnd = newline === -1 ? stderr.length : newline;
    const trimmedEnd =
      lineEnd > start && stderr[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;
    if (trimmedEnd > start) {
      const trimmed = stripVTControlCharacters(stderr.slice(start, trimmedEnd))
        .replace(/\p{Cc}/gu, " ")
        .trim();
      if (trimmed.length > 0) {
        return trimmed.length > SCRIPT_FAILURE_DETAIL_MAX_CHARS
          ? `${sliceUtf16Head(trimmed, SCRIPT_FAILURE_DETAIL_MAX_CHARS - 1)}…`
          : trimmed;
      }
    }
    if (newline === -1) break;
    start = newline + 1;
  }
  return null;
}

export function mapScriptResultToRun(
  result: ScriptRunResult,
): ScriptRunOutcome {
  if (result.interrupted) {
    return {
      status: "skipped",
      output: null,
      exitCode: null,
      error: null,
      skipReason: SCRIPT_INTERRUPTED_REASON,
    };
  }
  if (result.timedOut) {
    return {
      status: "failed",
      output: result.output.length > 0 ? result.output : null,
      exitCode: null,
      error: "Script timed out",
      skipReason: null,
    };
  }
  if (result.exitCode !== 0) {
    const detail = firstStderrLine(result.stderr);
    return {
      status: "failed",
      output: result.output.length > 0 ? result.output : null,
      exitCode: result.exitCode,
      error: `Script exited with code ${result.exitCode}${
        detail === null ? "" : `: ${detail}`
      }`,
      skipReason: null,
    };
  }
  if (result.output.trim().length === 0) {
    return {
      status: "skipped",
      output: null,
      exitCode: 0,
      error: null,
      skipReason: "empty output",
    };
  }
  if (isWakeAgentSuppressed(result.output)) {
    return {
      status: "skipped",
      output: null,
      exitCode: 0,
      error: null,
      skipReason: "wakeAgent false",
    };
  }
  return {
    status: "succeeded",
    output: result.output,
    exitCode: 0,
    error: null,
    skipReason: null,
  };
}

function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (process.platform !== "win32" && child.pid !== undefined) {
      process.kill(-child.pid, signal);
      return;
    }
    child.kill(signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
    try {
      child.kill(signal);
    } catch {}
  }
}

function executeWithProcessGroup(args: {
  command: string;
  scriptPath: string;
  cwd: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}): Promise<ScriptRunResult> {
  if (args.signal.aborted) {
    return Promise.resolve({
      exitCode: null,
      output: "",
      stderr: "",
      timedOut: false,
      interrupted: true,
    });
  }
  return new Promise((resolve) => {
    let timedOut = false;
    let interrupted = false;
    let outputLimitExceeded = false;
    let outputBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let forceKill: NodeJS.Timeout | undefined;
    let timeout: NodeJS.Timeout;
    const child = spawn(args.command, [args.scriptPath], {
      cwd: args.cwd,
      detached: process.platform !== "win32",
      env: args.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const terminateGroup = (): void => {
      signalProcessGroup(child, "SIGTERM");
      if (forceKill) return;
      forceKill = setTimeout(() => {
        signalProcessGroup(child, "SIGKILL");
      }, SCRIPT_TERMINATE_GRACE_MS);
      forceKill.unref();
    };
    const capture = (target: Buffer[], chunk: Buffer | string): void => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = SCRIPT_OUTPUT_MAX_BYTES - outputBytes;
      if (remaining > 0) {
        const captured = buffer.subarray(0, remaining);
        target.push(captured);
        outputBytes += captured.byteLength;
      }
      if (buffer.byteLength > remaining && !outputLimitExceeded) {
        outputLimitExceeded = true;
        terminateGroup();
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => capture(stdoutChunks, chunk));
    child.stderr?.on("data", (chunk: Buffer) => capture(stderrChunks, chunk));
    child.once("error", (error) => {
      capture(stderrChunks, `${error.message}\n`);
      terminateGroup();
    });
    const interrupt = (): void => {
      interrupted = true;
      terminateGroup();
    };
    args.signal.addEventListener("abort", interrupt, { once: true });
    child.once("close", (code) => {
      args.signal.removeEventListener("abort", interrupt);
      clearTimeout(timeout);
      if (forceKill) clearTimeout(forceKill);
      signalProcessGroup(child, "SIGKILL");
      const suffix = outputLimitExceeded ? "\n[output truncated]\n" : "";
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      resolve({
        exitCode:
          timedOut || interrupted ? null : outputLimitExceeded ? 1 : code,
        output: `${Buffer.concat(stdoutChunks).toString("utf8")}${stderr}${suffix}`,
        stderr,
        timedOut,
        interrupted,
      });
    });
    timeout = setTimeout(() => {
      timedOut = true;
      terminateGroup();
    }, args.timeoutMs);
    timeout.unref();
  });
}

export async function executeStoredScript(args: {
  pluginDataDir: string;
  automationId: string;
  runId: string;
  projectId: string;
  scriptFile: string;
  interpreter?: AutomationScriptInterpreter;
  timeoutMs: number;
  env?: Record<string, string>;
  serverUrl: string;
  serverDataDir: string;
  workingDir: string;
  signal: AbortSignal;
}): Promise<ScriptRunResult> {
  const scriptPath = await resolveAutomationScriptPath({
    dataDir: args.pluginDataDir,
    automationId: args.automationId,
    scriptFile: args.scriptFile,
  });
  const interpreter =
    args.interpreter ?? resolveDefaultInterpreter(args.scriptFile);
  const bbPath = await resolveBbBinary();
  const warning = bbPath === null ? `${BB_NOT_INJECTED_WARNING}\n` : "";
  const scriptEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...(args.env ?? {}),
    PATH: scriptPathEnv(bbPath, process.env.PATH),
    BB_SERVER_URL: args.serverUrl,
    BB_DATA_DIR: args.serverDataDir,
    BB_PROJECT_ID: args.projectId,
    BB_AUTOMATION_ID: args.automationId,
    BB_AUTOMATION_RUN_ID: args.runId,
  };
  if (bbPath !== null) {
    scriptEnv.BB_CLI = bbPath;
  }
  await mkdir(scriptsRoot(args.pluginDataDir), { recursive: true });
  if (!(await isDirectory(args.workingDir))) {
    throw new Error(
      `Script working directory is not an existing directory: ${args.workingDir}`,
    );
  }
  const cwd = args.workingDir;
  const result = await executeWithProcessGroup({
    command: interpreter,
    scriptPath,
    cwd,
    timeoutMs: Math.min(args.timeoutMs, AUTOMATION_SCRIPT_TIMEOUT_MAX_MS),
    env: scriptEnv,
    signal: args.signal,
  });
  return { ...result, output: `${warning}${result.output}` };
}
