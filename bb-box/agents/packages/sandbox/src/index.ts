import type { ImageLimits, PreparedImage } from "@bb-box/agents-protocol";
import type { SandboxJobs } from "./jobs.ts";

export { SandboxEnv } from "./env.ts";
export { JOB_LOG_CAP_BYTES } from "@bb-box/agents-protocol";
export {
  type JobFollowed,
  type JobFollowOptions,
  type JobStart,
  type JobState,
  JobConnectionLost,
  JobsUnsupported,
  type SandboxJobs,
  shellJobs,
} from "./jobs.ts";
export { lazySandbox, type LazySandboxOptions } from "./lazy.ts";
export { shellFs } from "./shell-fs.ts";

export type FileKind = "file" | "directory" | "symlink";

export type FileStat = {
  readonly kind: FileKind;
  readonly size: number;
  readonly mtimeMs: number;
};

export type DirectoryEntry = FileStat & { readonly name: string };

export type SandboxErrorCode =
  | "not_found"
  | "not_directory"
  | "is_directory"
  | "permission_denied"
  | "invalid"
  | "unknown";

/** A file operation that failed for a reason the caller can act on. */
export class SandboxError extends Error {
  constructor(
    readonly code: SandboxErrorCode,
    message: string,
    readonly path?: string,
  ) {
    super(message);
  }
}

/**
 * File operations of a sandbox. Paths are absolute. Operations reject with `SandboxError`; anything
 * else is treated as an unknown failure.
 */
export interface SandboxFs {
  /** The entry at `path` without following a final symlink, or undefined when there is none. */
  stat(path: string): Promise<FileStat | undefined>;
  list(path: string): Promise<DirectoryEntry[]>;
  readFile(path: string): Promise<Uint8Array>;
  /** Create or replace a file. The parent directory must exist. */
  writeFile(path: string, data: Uint8Array): Promise<void>;
  mkdir(path: string, options: { recursive: boolean }): Promise<void>;
  remove(
    path: string,
    options: { recursive: boolean; force: boolean },
  ): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** The path with every symlink resolved. */
  realpath(path: string): Promise<string>;
  /**
   * The picture at `path` made as small as it can be for a model to look at, on the machine
   * itself: scaled to `limits` and re-encoded. Undefined where it is not a picture the machine
   * can prepare, and absent where the machine prepares none: it is then read as it is.
   */
  readImage?(
    path: string,
    limits: ImageLimits,
  ): Promise<PreparedImage | undefined>;
}

export type ExecOptions = {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Receives combined stdout and stderr as it arrives; providers that cannot stream call it once. */
  readonly onOutput?: (text: string) => void;
};

export type ExecOutcome = {
  readonly exitCode: number;
  /** Combined stdout and stderr. */
  readonly output: string;
  readonly timedOut?: boolean;
};

/**
 * An agent's computer, reduced to what every provider can do: run a shell command and work with
 * files. A paired computer has the same shape.
 */
/** A terminal as the computer describes it. */
export type SandboxTerminal = {
  readonly id: string;
  readonly cols: number;
  readonly rows: number;
  readonly cwd: string | null;
  /** Bytes printed since it opened: where the next output starts. */
  readonly next: number;
  readonly exit: {
    readonly code: number | null;
    readonly signal: string | null;
  } | null;
  readonly startedAt: number;
};

/**
 * A scope's terminals on a computer. `data` is base64 both ways; a read waits up to `waitMs`
 * for output after `from`. One that is not there fails with a `SandboxError` "not_found".
 */
export interface SandboxTerminals {
  open(
    id: string,
    options: {
      cols: number;
      rows: number;
      cwd?: string;
      env?: Readonly<Record<string, string>>;
    },
  ): Promise<SandboxTerminal>;
  write(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  close(id: string): Promise<void>;
  read(
    id: string,
    from: number,
    waitMs: number,
  ): Promise<{
    offset: number;
    data: string;
    next: number;
    exit: SandboxTerminal["exit"];
    cols: number;
    rows: number;
  }>;
  list(): Promise<SandboxTerminal[]>;
  /** End every terminal of the scope. */
  release(): Promise<void>;
}

export interface Sandbox {
  /** Equal ids see the same files at the same paths. */
  readonly id: string;
  /** The durable workspace directory, and the default working directory. */
  readonly home: string;
  /** What this sandbox can do, so the agent is not told about tools that cannot work. */
  readonly capabilities: {
    readonly realBinaries: boolean;
    readonly network: boolean;
  };
  readonly fs: SandboxFs;
  exec(command: string, options?: ExecOptions): Promise<ExecOutcome>;
  /**
   * Commands that outlive the call that started them, kept apart by `scope` for whoever shares
   * the computer. Absent where the computer has no way of its own: a Linux machine with a shell
   * is given one by `shellJobs`.
   */
  jobs?(scope: string): SandboxJobs;
  /**
   * Terminals, kept apart by `scope` as jobs are, on a computer reached some way other than a
   * daemon's link of Agents' own (bb box's Machines app). Absent elsewhere: a linked computer's
   * terminals are its link's.
   */
  terminals?(scope: string): SandboxTerminals;
  /** Make everything written so far durable. A no-op where writes already are. */
  flush(): Promise<void>;
  /**
   * Delete the machine and everything on it, for good. Absent where the sandbox keeps nothing
   * outside the agent's own storage. Succeeds when there was nothing to delete.
   */
  destroy?(): Promise<void>;
}
