import fs from "node:fs/promises";
import path from "node:path";
import {
  experimental_runVcsProcess as runVcsProcess,
  experimental_sanitizeInheritedChildProcessEnv as sanitizeInheritedChildProcessEnv,
  experimental_spawnPortableOutputProcess as spawnPortableOutputProcess,
  type ExperimentalVcsProcessPriority,
} from "@get-bb/plugin-sdk/host";
import {
  experimental_killPortableProcess as killPortableProcess,
  experimental_spawnPortableProcess as spawnPortableProcess,
} from "@get-bb/plugin-sdk/provider-bridge";
import {
  workspaceResolutionFailureCodeSchema,
  type DefaultBranchRelation,
  type WorkspaceResolutionFailure,
} from "./git-types.js";
import { withProcessLocalQueuedLocks } from "./process-local-lock.js";

const DEFAULT_BUFFER_BYTES = 16 * 1024 * 1024;

export class WorkspaceError extends Error {
  readonly code: string;
  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.code = code;
    this.name = "WorkspaceError";
  }
}

export const WORKSPACE_STATUS_GIT_TIMEOUT_MS = 15_000;

export function isMissingHeadRevisionError(stderr: string): boolean {
  return (
    stderr.includes("ambiguous argument 'HEAD'") ||
    stderr.includes("bad revision 'HEAD'") ||
    stderr.includes("unknown revision or path not in the working tree") ||
    stderr.includes("Needed a single revision")
  );
}

export function workspaceResolutionFailureFromError(
  error: unknown,
  workspacePath: string,
): WorkspaceResolutionFailure {
  const code =
    error instanceof Error && "code" in error && typeof error.code === "string"
      ? error.code
      : null;
  if (code === "EACCES" || code === "EPERM") {
    return {
      code: "permission_denied",
      message: error instanceof Error ? error.message : String(error),
      workspacePath,
    };
  }
  const known = workspaceResolutionFailureCodeSchema.safeParse(code);
  return {
    code: known.success ? known.data : "unknown",
    message:
      error instanceof Error && error.message.trim().length > 0
        ? error.message
        : "Unknown folder resolution failure",
    workspacePath,
  };
}

export interface GitProcessOptions {
  shellPath?: string;
  priority?: ExperimentalVcsProcessPriority;
  signal?: AbortSignal;
}

export interface RunGitOptions extends GitProcessOptions {
  cwd: string;
  timeoutMs?: number;
  allowFailure?: boolean;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  maxBufferBytes?: number;
  allowTruncatedStdout?: boolean;
  onStderr?: (chunk: string) => void;
  onStdout?: (chunk: Buffer) => boolean;
  input?: string;
}

interface ResolveGitProcessEnvArgs {
  env: NodeJS.ProcessEnv | undefined;
  shellPath: string | undefined;
}

export interface GitTimeoutOptions extends GitProcessOptions {
  timeoutMs?: number;
}

export interface ResolvedBranchRef {
  ref: string;
  source: "local" | "origin" | "as-given";
}

export interface DefaultBranchRefs {
  defaultBranch: string | undefined;
  defaultBranchRelation: DefaultBranchRelation | undefined;
  originDefaultBranch: string | undefined;
  baseBranch: ResolvedBranchRef | undefined;
}

export interface GitCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface PorcelainEntry {
  path: string;
  status: string;
  indexStatus: string;
  worktreeStatus: string;
}

export function trimOutput(value: string): string {
  return value.trim().replace(/\n+$/u, "");
}

type GitConfigEntry = readonly [key: string, value: string];

const MACHINE_READ_GIT_CONFIG: readonly GitConfigEntry[] = [
  ["color.ui", "never"],
  ["color.diff", "never"],
  ["color.branch", "never"],
  ["color.status", "never"],
  ["diff.noprefix", "false"],
  ["diff.mnemonicPrefix", "false"],
  ["diff.srcPrefix", "a/"],
  ["diff.dstPrefix", "b/"],
  ["diff.suppressBlankEmpty", "false"],
  ["diff.relative", "false"],
  ["diff.submodule", "short"],
  ["log.showSignature", "false"],
];

const GIT_CONFIG_ENV_KEY = /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/u;

function readGitConfigEnv(env: NodeJS.ProcessEnv): GitConfigEntry[] {
  const count = Number(env.GIT_CONFIG_COUNT ?? "0");
  if (!Number.isSafeInteger(count) || count < 0) return [];
  const entries: GitConfigEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    const key = env[`GIT_CONFIG_KEY_${index}`];
    if (key === undefined) continue;
    entries.push([key, env[`GIT_CONFIG_VALUE_${index}`] ?? ""]);
  }
  return entries;
}

function withoutGitConfigEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !GIT_CONFIG_ENV_KEY.test(key)),
  );
}

export function resolveGitProcessEnv(
  args: ResolveGitProcessEnvArgs,
): NodeJS.ProcessEnv {
  const inherited = sanitizeInheritedChildProcessEnv({
    env: process.env,
    ...(args.shellPath !== undefined ? { shellPath: args.shellPath } : {}),
  });
  const requested = args.env ?? {};
  const config = [
    ...readGitConfigEnv(inherited),
    ...MACHINE_READ_GIT_CONFIG,
    ...readGitConfigEnv(requested),
  ];
  const env: NodeJS.ProcessEnv = {
    ...withoutGitConfigEnv(inherited),
    LANGUAGE: "C",
    ...withoutGitConfigEnv(requested),
    GIT_CONFIG_COUNT: String(config.length),
  };
  config.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}

function createGitCommandTimedOutError(
  args: string[],
  timeoutMs: number,
  cause?: unknown,
): WorkspaceError {
  return new WorkspaceError(
    "git_command_timeout",
    `git ${args.join(" ")} timed out after ${timeoutMs}ms`,
    { cause },
  );
}

function createGitCommandCancelledError(
  args: string[],
  cause?: unknown,
): WorkspaceError {
  return new WorkspaceError(
    "provision_cancelled",
    `git ${args.join(" ")} was cancelled`,
    { cause },
  );
}

export function createGitCommandFailedError(
  args: string[],
  stderr: string,
  cause?: unknown,
): WorkspaceError {
  const detail = stderr ? `: ${stderr}` : "";
  return new WorkspaceError(
    "git_command_failed",
    `git ${args.join(" ")} failed${detail}`,
    { cause },
  );
}

const WINDOWS_STARTUP_CRASH_ATTEMPTS = 3;
const WINDOWS_STARTUP_CRASH_RETRY_DELAY_MS = 150;
const STATUS_DLL_INIT_FAILED = 0xc0000142;
const FORCE_KILL_AFTER_MS = 1_000;
const USES_PROCESS_GROUPS = process.platform !== "win32";

interface GitRun {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  overflow: "stdout" | "stderr" | null;
  stopped: boolean;
  timedOut: boolean;
  spawnError: Error | undefined;
}

function maxBufferError(stream: "stdout" | "stderr"): Error {
  return Object.assign(new Error(`${stream} maxBuffer length exceeded`), {
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
  });
}

function spawnGit(args: string[], options: RunGitOptions): Promise<GitRun> {
  return new Promise((resolve) => {
    const maxBuffer = options.maxBufferBytes ?? DEFAULT_BUFFER_BYTES;
    const request = {
      command: "git",
      args,
      cwd: options.cwd,
      detached: USES_PROCESS_GROUPS,
      env: resolveGitProcessEnv({
        env: options.env,
        shellPath: options.shellPath,
      }),
    };
    const child =
      options.input === undefined
        ? spawnPortableOutputProcess(request)
        : spawnPortableProcess({ ...request, stdio: ["pipe", "pipe", "pipe"] });
    const { stdout, stderr } = child;
    if (stdout === null || stderr === null) {
      throw new Error("git did not attach piped output");
    }
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let overflow: GitRun["overflow"] = null;
    let stopped = false;
    let timedOut = false;
    let stopping = false;
    let settled = false;
    let forceKill: ReturnType<typeof setTimeout> | undefined;

    const signalGit = (signal: NodeJS.Signals): void => {
      if (USES_PROCESS_GROUPS && child.pid !== undefined) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {}
      }
      killPortableProcess(child, signal);
    };
    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      signalGit("SIGTERM");
      forceKill = setTimeout(() => signalGit("SIGKILL"), FORCE_KILL_AFTER_MS);
    };
    const onAbort = (): void => stop();
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            stop();
          }, options.timeoutMs);
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (
      exitCode: number | null,
      signal: NodeJS.Signals | null,
      spawnError: Error | undefined,
    ): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(forceKill);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        exitCode,
        signal,
        overflow,
        stopped,
        timedOut,
        spawnError,
      });
    };

    stdout.on("data", (chunk: Buffer) => {
      if (stopping) return;
      if (options.onStdout !== undefined) {
        if (options.onStdout(chunk)) {
          stopped = true;
          stop();
        }
        return;
      }
      if (stdoutBytes + chunk.length > maxBuffer) {
        stdoutChunks.push(chunk.subarray(0, maxBuffer - stdoutBytes));
        stdoutBytes = maxBuffer;
        overflow = "stdout";
        stop();
        return;
      }
      stdoutBytes += chunk.length;
      stdoutChunks.push(chunk);
    });
    const stderrDecoder = new TextDecoder();
    stderr.on("data", (chunk: Buffer) => {
      if (options.onStderr !== undefined) {
        const text = stderrDecoder.decode(chunk, { stream: true });
        if (text) options.onStderr(text);
      }
      if (overflow !== null) return;
      if (stderrBytes + chunk.length > maxBuffer) {
        overflow = "stderr";
        stop();
        return;
      }
      stderrBytes += chunk.length;
      stderrChunks.push(chunk);
    });
    stderr.on("end", () => {
      const text = stderrDecoder.decode();
      if (text) options.onStderr?.(text);
    });
    if (options.input !== undefined) {
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(options.input);
    }
    child.on("error", (error) => finish(null, null, error));
    child.on("close", (code, signal) => finish(code, signal, undefined));
  });
}

function isWindowsStartupCrash(run: GitRun): boolean {
  return (
    run.exitCode === STATUS_DLL_INIT_FAILED &&
    run.signal === null &&
    run.stdout === "" &&
    run.stderr === ""
  );
}

export async function runGit(
  args: string[],
  options: RunGitOptions,
): Promise<GitCommandResult> {
  if (options.signal?.aborted) {
    throw createGitCommandCancelledError(args, options.signal.reason);
  }
  for (let attempt = 1; ; attempt += 1) {
    const run = await runVcsProcess(
      "git",
      args,
      () => spawnGit(args, options),
      {
        priority: options.priority,
        signal: options.signal,
      },
    ).catch((error: unknown) => {
      if (options.signal?.aborted) {
        throw createGitCommandCancelledError(args, error);
      }
      throw error;
    });
    if (run.stopped) {
      return { stdout: run.stdout, stderr: run.stderr, exitCode: 0 };
    }
    if (options.signal?.aborted) {
      throw createGitCommandCancelledError(args, options.signal.reason);
    }
    if (run.timedOut && options.timeoutMs !== undefined) {
      throw createGitCommandTimedOutError(args, options.timeoutMs);
    }
    if (run.overflow === "stdout" && options.allowTruncatedStdout === true) {
      return { stdout: run.stdout, stderr: run.stderr, exitCode: 0 };
    }
    if (
      attempt < WINDOWS_STARTUP_CRASH_ATTEMPTS &&
      run.overflow === null &&
      isWindowsStartupCrash(run)
    ) {
      await new Promise((resolve) =>
        setTimeout(resolve, WINDOWS_STARTUP_CRASH_RETRY_DELAY_MS * attempt),
      );
      continue;
    }
    const failure =
      run.spawnError ??
      (run.overflow === null ? undefined : maxBufferError(run.overflow));
    if (failure === undefined && run.exitCode === 0) {
      return { stdout: run.stdout, stderr: run.stderr, exitCode: 0 };
    }
    if (options.allowFailure) {
      return {
        stdout: run.stdout,
        stderr: run.stderr,
        exitCode: failure === undefined ? (run.exitCode ?? 1) : 1,
      };
    }
    const cause =
      failure ??
      Object.assign(
        new Error(
          run.signal === null
            ? `Git exited with code ${run.exitCode}`
            : `Git terminated by signal ${run.signal}`,
        ),
        { exitCode: run.exitCode, signal: run.signal },
      );
    throw createGitCommandFailedError(args, trimOutput(run.stderr), cause);
  }
}

type GitRepoKind = "work-tree" | "bare" | "none";

export interface GitRepo {
  path: string;
  kind: "work-tree" | "bare";
  gitDir: string;
  commonDir: string;
  isLinkedWorktree: boolean;
}

interface GitRefRecord {
  oid: string;
  symref: string;
}

interface PorcelainV2Status {
  entries: PorcelainEntry[];
  headOid: string | null;
  headBranch: string | null;
}

function porcelainV2StatusLetter(letter: string | undefined): string {
  return letter === undefined || letter === "." ? " " : letter;
}

export function parsePorcelainV2StatusZ(output: string): PorcelainV2Status {
  const records = output.split("\0");
  const entries: PorcelainEntry[] = [];
  let headOid: string | null = null;
  let headBranch: string | null = null;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    if (record.startsWith("# branch.oid ")) {
      const oid = record.slice("# branch.oid ".length);
      headOid = oid === "(initial)" ? null : oid;
      continue;
    }
    if (record.startsWith("# branch.head ")) {
      const head = record.slice("# branch.head ".length);
      headBranch = head === "(detached)" ? null : head;
      continue;
    }
    if (record.startsWith("#")) continue;
    if (record.startsWith("? ")) {
      entries.push({
        path: record.slice(2),
        status: "??",
        indexStatus: "?",
        worktreeStatus: "?",
      });
      continue;
    }
    const kind = record[0];
    const fieldCount =
      kind === "1" ? 8 : kind === "2" ? 9 : kind === "u" ? 10 : null;
    if (fieldCount === null) continue;
    const fields = record.split(" ");
    const indexStatus = porcelainV2StatusLetter(fields[1]?.[0]);
    const worktreeStatus = porcelainV2StatusLetter(fields[1]?.[1]);
    const status = `${indexStatus}${worktreeStatus}`;
    entries.push({
      path: fields.slice(fieldCount).join(" "),
      status: status.trim() || status,
      indexStatus,
      worktreeStatus,
    });
    if (kind === "2") index += 1;
  }
  return { entries, headOid, headBranch };
}

export function resolvePreferredLocalDefaultBranch(
  localBranches: readonly string[],
  originDefaultBranchName: string | undefined,
): string | undefined {
  if (
    originDefaultBranchName &&
    localBranches.includes(originDefaultBranchName)
  ) {
    return originDefaultBranchName;
  }
  if (localBranches.includes("main")) {
    return "main";
  }
  if (localBranches.includes("master")) {
    return "master";
  }
  return localBranches[0];
}

export function parseOriginHeadBranchName(output: string): string | undefined {
  const remoteHead = trimOutput(output);
  if (remoteHead.startsWith("refs/remotes/origin/")) {
    return remoteHead.replace("refs/remotes/origin/", "");
  }
  return undefined;
}

export type GitCheckoutState =
  | { kind: "branch"; branchName: string; headSha: string }
  | { kind: "unborn"; branchName: string }
  | { kind: "detached"; headSha: string }
  | { kind: "unknown"; reason: string };

export type GitOperationState =
  | { kind: "none" }
  | {
      kind: "rebase" | "merge" | "cherry-pick" | "revert";
      hasConflicts: boolean;
    };

const GIT_OPERATION_MARKERS: ReadonlyArray<{
  kind: "rebase" | "merge" | "cherry-pick" | "revert";
  markerNames: readonly string[];
}> = [
  { kind: "rebase", markerNames: ["rebase-merge", "rebase-apply"] },
  { kind: "merge", markerNames: ["MERGE_HEAD"] },
  { kind: "cherry-pick", markerNames: ["CHERRY_PICK_HEAD"] },
  { kind: "revert", markerNames: ["REVERT_HEAD"] },
];

const CONFLICT_PORCELAIN_STATUSES = new Set([
  "DD",
  "AU",
  "UD",
  "UA",
  "DU",
  "AA",
  "UU",
]);

function hasPorcelainConflict(statusOutput: string): boolean {
  return statusOutput.split("\n").some((line) => {
    const status = line.slice(0, 2);
    return status.includes("U") || CONFLICT_PORCELAIN_STATUSES.has(status);
  });
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

type GitQueryRunner = (
  args: string[],
  options: GitTimeoutOptions & {
    cwd: string;
    allowFailure?: boolean;
    signal?: AbortSignal;
  },
) => Promise<GitCommandResult>;

const ORIGIN_HEAD_REF = "refs/remotes/origin/HEAD";

const FALLBACK_DEFAULT_BRANCHES: readonly string[] = ["main", "master"];

export function branchRefCandidates(name: string): string[] {
  if (name.startsWith("refs/")) return [name];
  return [
    `refs/heads/${name}`,
    `refs/remotes/${name}`,
    `refs/remotes/origin/${name}`,
  ];
}

function chooseBranchRef(
  local: string | undefined,
  origin: string | undefined,
  relation: DefaultBranchRelation | undefined,
): ResolvedBranchRef | undefined {
  if (origin === undefined) {
    return local === undefined ? undefined : { ref: local, source: "local" };
  }
  if (
    local === undefined ||
    relation === "equal" ||
    relation === "local-behind"
  ) {
    return { ref: origin, source: "origin" };
  }
  return { ref: local, source: "local" };
}

export function createGitQueries(run: GitQueryRunner) {
  async function readGitRepo(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<GitRepo | null> {
    const result = await run(
      [
        "rev-parse",
        "--is-inside-work-tree",
        "--is-bare-repository",
        "--git-dir",
        "--absolute-git-dir",
        "--git-common-dir",
      ],
      { cwd, ...options, allowFailure: true },
    );
    if (result.exitCode !== 0) {
      return null;
    }
    const [insideWorkTree, bare, gitDir, absoluteGitDir, commonDir] =
      trimOutput(result.stdout).split("\n");
    const kind =
      insideWorkTree === "true" ? "work-tree" : bare === "true" ? "bare" : null;
    if (kind === null || !gitDir || !absoluteGitDir || !commonDir) {
      return null;
    }
    return {
      path: cwd,
      kind,
      gitDir: path.resolve(absoluteGitDir),
      commonDir: path.resolve(cwd, commonDir),
      isLinkedWorktree: gitDir.includes("/worktrees/"),
    };
  }

  async function detectGitRepoKind(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<GitRepoKind> {
    return (await readGitRepo(cwd, options))?.kind ?? "none";
  }

  async function detectGitRepo(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<boolean> {
    return (await detectGitRepoKind(cwd, options)) === "work-tree";
  }

  async function detectGitSource(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<boolean> {
    return (await detectGitRepoKind(cwd, options)) !== "none";
  }

  async function ensureGitRepo(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<GitRepo> {
    const repo = await readGitRepo(cwd, options);
    if (repo !== null) {
      return repo;
    }

    throw new WorkspaceError(
      "not_git_repo",
      `Path is not a git repository: ${cwd}`,
    );
  }

  async function getCurrentBranch(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string | undefined> {
    if (!(await detectGitRepo(cwd, options))) {
      return undefined;
    }

    const result = await run(["symbolic-ref", "--quiet", "--short", "HEAD"], {
      cwd,
      ...options,
      allowFailure: true,
    });
    if (result.exitCode !== 0) {
      return undefined;
    }

    const branchName = trimOutput(result.stdout);
    return branchName || undefined;
  }

  async function getAbsoluteGitDir(
    cwd: string,
    options: GitProcessOptions = {},
  ): Promise<string> {
    const result = await run(["rev-parse", "--absolute-git-dir"], {
      cwd,
      ...options,
    });
    const gitDir = result.stdout.trim();
    if (!gitDir) {
      throw new WorkspaceError(
        "git_command_failed",
        `git rev-parse --absolute-git-dir returned no path for ${cwd}`,
      );
    }
    return path.resolve(gitDir);
  }

  async function readHeadSha(
    cwd: string,
    options: GitTimeoutOptions,
  ): Promise<string | null> {
    const result = await run(["rev-parse", "--verify", "HEAD"], {
      cwd,
      ...options,
      allowFailure: true,
    });
    if (result.exitCode !== 0) {
      return null;
    }
    return trimOutput(result.stdout) || null;
  }

  async function getCheckoutRef(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<GitCheckoutState> {
    const repo = await readGitRepo(cwd, options);
    if (repo === null) {
      return { kind: "unknown", reason: "Path is not a git repository" };
    }
    return readCheckoutRef(repo, options);
  }

  async function readCheckoutRef(
    repo: GitRepo,
    options: GitTimeoutOptions = {},
  ): Promise<GitCheckoutState> {
    const cwd = repo.path;
    const [symbolicRef, headSha] = await Promise.all([
      run(["symbolic-ref", "--quiet", "--short", "HEAD"], {
        cwd,
        ...options,
        allowFailure: true,
      }),
      readHeadSha(cwd, options),
    ]);
    const branchName = trimOutput(symbolicRef.stdout);
    if (symbolicRef.exitCode === 0 && branchName) {
      return headSha === null
        ? { kind: "unborn", branchName }
        : { kind: "branch", branchName, headSha };
    }
    if (headSha !== null) {
      return { kind: "detached", headSha };
    }
    return {
      kind: "unknown",
      reason: "HEAD is not symbolic and no commit is checked out",
    };
  }

  async function readPorcelainStatus(
    cwd: string,
    options: GitProcessOptions,
  ): Promise<string> {
    const args = [
      "--no-optional-locks",
      "status",
      "--porcelain=v1",
      "--untracked-files=normal",
    ];
    if (options.signal?.aborted) {
      throw createGitCommandCancelledError(args, options.signal.reason);
    }

    const controller = new AbortController();
    const { signal } = controller;
    const cancel = () =>
      controller.abort(
        createGitCommandCancelledError(args, options.signal?.reason),
      );
    options.signal?.addEventListener("abort", cancel, { once: true });
    const timeoutMs = WORKSPACE_STATUS_GIT_TIMEOUT_MS;
    const timer = setTimeout(() => {
      controller.abort(createGitCommandTimedOutError(args, timeoutMs));
    }, timeoutMs);
    try {
      const interrupted = new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
      const status = withProcessLocalQueuedLocks({
        locks: [{ key: `git-status:${path.resolve(cwd)}` }],
        signal,
        work: () => run(args, { cwd, ...options, signal }),
      });
      return (await Promise.race([status, interrupted])).stdout;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", cancel);
    }
  }

  async function hasUncommittedChanges(
    cwd: string,
    options: GitProcessOptions = {},
  ): Promise<boolean> {
    return (await readPorcelainStatus(cwd, options)).trim().length > 0;
  }

  async function getWorkspaceGitOperation(
    repo: GitRepo,
    options: GitProcessOptions = {},
  ): Promise<GitOperationState> {
    for (const marker of GIT_OPERATION_MARKERS) {
      for (const markerName of marker.markerNames) {
        if (await pathExists(path.join(repo.gitDir, markerName))) {
          const status = await readPorcelainStatus(repo.path, options);
          return {
            kind: marker.kind,
            hasConflicts: hasPorcelainConflict(status),
          };
        }
      }
    }
    return { kind: "none" };
  }

  async function getGitCommonDir(
    cwd: string,
    options: GitProcessOptions & { signal?: AbortSignal } = {},
  ): Promise<string> {
    const result = await run(["rev-parse", "--git-common-dir"], {
      cwd,
      ...options,
    });
    const commonDir = result.stdout.trim();
    if (!commonDir) {
      throw new WorkspaceError(
        "git_command_failed",
        `git rev-parse --git-common-dir returned no path for ${cwd}`,
      );
    }
    return path.resolve(cwd, commonDir);
  }

  async function hasRef(
    cwd: string,
    ref: string,
    options: GitTimeoutOptions = {},
  ): Promise<boolean> {
    await ensureGitRepo(cwd, options);
    const result = await run(["show-ref", "--verify", "--quiet", ref], {
      cwd,
      ...options,
      allowFailure: true,
    });
    return result.exitCode === 0;
  }

  async function readOriginHeadBranchName(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string | undefined> {
    const originHead = await run(
      ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
      { cwd, ...options, allowFailure: true },
    );
    return parseOriginHeadBranchName(originHead.stdout);
  }

  async function readLocalBranches(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string[]> {
    const branches = await run(
      ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
      { cwd, ...options },
    );
    return branches.stdout
      .split("\n")
      .map((value) => value.trim())
      .filter(Boolean);
  }

  async function readPreferredLocalDefaultBranch(
    cwd: string,
    originHeadBranch: string | undefined,
    options: GitTimeoutOptions = {},
  ): Promise<string | undefined> {
    const candidates = [
      ...new Set(
        [originHeadBranch, "main", "master"].filter(
          (name): name is string => name !== undefined,
        ),
      ),
    ];
    const found = await run(
      [
        "for-each-ref",
        "--format=%(refname)",
        ...candidates.map((name) => `refs/heads/${name}`),
      ],
      { cwd, ...options },
    );
    const present = new Set(
      found.stdout.split("\n").map((value) => value.trim()),
    );
    const preferred = candidates.find((name) =>
      present.has(`refs/heads/${name}`),
    );
    if (preferred !== undefined) {
      return preferred;
    }
    const first = await run(
      ["for-each-ref", "--count=1", "--format=%(refname:short)", "refs/heads"],
      { cwd, ...options },
    );
    return trimOutput(first.stdout) || undefined;
  }

  async function readRefs(
    cwd: string,
    refNames: readonly string[],
    options: GitTimeoutOptions = {},
  ): Promise<Map<string, GitRefRecord>> {
    const result = await run(
      [
        "for-each-ref",
        "--format=%(refname)%00%(objectname)%00%(symref)",
        ...refNames,
      ],
      { cwd, ...options },
    );
    const wanted = new Set(refNames);
    const refs = new Map<string, GitRefRecord>();
    for (const line of result.stdout.split("\n")) {
      const [refName = "", oid = "", symref = ""] = line.split("\0");
      if (wanted.has(refName)) {
        refs.set(refName, { oid, symref });
      }
    }
    return refs;
  }

  async function resolveBranchRef(
    cwd: string,
    name: string,
    options: GitTimeoutOptions = {},
  ): Promise<ResolvedBranchRef> {
    const asGiven: ResolvedBranchRef = { ref: name, source: "as-given" };
    const candidates = branchRefCandidates(name);
    if (candidates.length === 1) return asGiven;
    const [localRef = "", remoteRef = "", originRef = ""] = candidates;
    const refs = await readRefs(cwd, candidates, options);
    if (refs.has(remoteRef)) return asGiven;
    const local = refs.get(localRef);
    const origin = refs.get(originRef);
    const relation =
      local === undefined || origin === undefined
        ? undefined
        : await compareBranchOids(cwd, local.oid, origin.oid, options);
    return (
      chooseBranchRef(
        local === undefined ? undefined : name,
        origin === undefined ? undefined : `origin/${name}`,
        relation,
      ) ?? asGiven
    );
  }

  async function compareBranchOids(
    cwd: string,
    localOid: string | undefined,
    originOid: string | undefined,
    options: GitTimeoutOptions,
  ): Promise<DefaultBranchRelation> {
    if (!localOid || !originOid) {
      return "unknown";
    }
    if (localOid === originOid) {
      return "equal";
    }

    const mergeBase = await run(["merge-base", localOid, originOid], {
      cwd,
      ...options,
      allowFailure: true,
    });
    if (mergeBase.exitCode === 1) {
      return "diverged";
    }
    if (mergeBase.exitCode !== 0) {
      return "unknown";
    }
    const base = trimOutput(mergeBase.stdout);
    if (base === localOid) {
      return "local-behind";
    }
    if (base === originOid) {
      return "local-ahead";
    }
    return "diverged";
  }

  async function readDefaultBranchRefs(
    repo: GitRepo,
    options: GitTimeoutOptions = {},
  ): Promise<DefaultBranchRefs> {
    const cwd = repo.path;
    const branchRefNames = (name: string) => [
      `refs/heads/${name}`,
      `refs/remotes/origin/${name}`,
    ];
    const refs = await readRefs(
      cwd,
      [ORIGIN_HEAD_REF, ...FALLBACK_DEFAULT_BRANCHES.flatMap(branchRefNames)],
      options,
    );
    const addRefs = async (name: string) => {
      const extra = branchRefNames(name).filter((ref) => !refs.has(ref));
      if (extra.length === 0) return;
      for (const [ref, record] of await readRefs(cwd, extra, options)) {
        refs.set(ref, record);
      }
    };

    const originHead = refs.get(ORIGIN_HEAD_REF);
    const originHeadBranch =
      originHead === undefined
        ? await readOriginHeadBranchName(cwd, options)
        : parseOriginHeadBranchName(originHead.symref);
    if (
      originHeadBranch !== undefined &&
      !FALLBACK_DEFAULT_BRANCHES.includes(originHeadBranch)
    ) {
      await addRefs(originHeadBranch);
    }

    let defaultBranch = [
      ...(originHeadBranch === undefined ? [] : [originHeadBranch]),
      ...FALLBACK_DEFAULT_BRANCHES,
    ].find((name) => refs.has(`refs/heads/${name}`));
    if (defaultBranch === undefined) {
      const first = await run(
        [
          "for-each-ref",
          "--count=1",
          "--format=%(refname:short)",
          "refs/heads",
        ],
        { cwd, ...options },
      );
      defaultBranch = trimOutput(first.stdout) || undefined;
      if (defaultBranch !== undefined) {
        await addRefs(defaultBranch);
      }
    }

    const originDefaultBranch = [originHeadBranch, defaultBranch].find(
      (name): name is string =>
        name !== undefined && refs.has(`refs/remotes/origin/${name}`),
    );
    const originDefaultRef =
      originDefaultBranch === undefined
        ? undefined
        : `origin/${originDefaultBranch}`;
    if (defaultBranch === undefined || originDefaultBranch === undefined) {
      return {
        defaultBranch,
        defaultBranchRelation: undefined,
        originDefaultBranch: originDefaultRef,
        baseBranch: chooseBranchRef(defaultBranch, originDefaultRef, undefined),
      };
    }

    const localRef = `refs/heads/${defaultBranch}`;
    const originRef = `refs/remotes/origin/${originDefaultBranch}`;
    const defaultBranchRelation = await compareBranchOids(
      cwd,
      refs.get(localRef)?.oid,
      refs.get(originRef)?.oid,
      options,
    );
    return {
      defaultBranch,
      defaultBranchRelation,
      originDefaultBranch: originDefaultRef,
      baseBranch: chooseBranchRef(
        defaultBranch,
        originDefaultRef,
        defaultBranchRelation,
      ),
    };
  }

  async function readRepoDefaultBranch(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string | undefined> {
    const originHeadBranch = await readOriginHeadBranchName(cwd, options);
    if (originHeadBranch !== undefined) {
      return originHeadBranch;
    }
    return readPreferredLocalDefaultBranch(cwd, undefined, options);
  }

  async function readDefaultBranch(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string | undefined> {
    await ensureGitRepo(cwd, options);
    return readRepoDefaultBranch(cwd, options);
  }
  return {
    readGitRepo,
    readCheckoutRef,
    readRefs,
    detectGitRepoKind,
    detectGitRepo,
    detectGitSource,
    ensureGitRepo,
    getAbsoluteGitDir,
    getCheckoutRef,
    getCurrentBranch,
    getGitCommonDir,
    getWorkspaceGitOperation,
    hasUncommittedChanges,
    hasRef,
    resolveBranchRef,
    readOriginHeadBranchName,
    readLocalBranches,
    readDefaultBranchRefs,
    readRepoDefaultBranch,
    readDefaultBranch,
  };
}

export const {
  readGitRepo,
  readCheckoutRef,
  readRefs,
  detectGitRepoKind,
  detectGitRepo,
  detectGitSource,
  ensureGitRepo,
  getAbsoluteGitDir,
  getCheckoutRef,
  getCurrentBranch,
  getGitCommonDir,
  getWorkspaceGitOperation,
  hasUncommittedChanges,
  hasRef,
  resolveBranchRef,
  readOriginHeadBranchName,
  readLocalBranches,
  readDefaultBranchRefs,
  readRepoDefaultBranch,
  readDefaultBranch,
} = createGitQueries(runGit);
