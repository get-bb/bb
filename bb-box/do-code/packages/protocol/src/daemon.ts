/**
 * The wire protocol between a paired computer's daemon and the server.
 *
 * JSON text frames over one WebSocket the daemon dials out. Every request carries an `id`. The
 * daemon buffers results it could not send while the socket was down and flushes them on
 * reconnect; the host resolves the id if something is still waiting for it and drops the frame
 * otherwise. File bytes travel base64-encoded in chunks of a size every WebSocket takes.
 */

import type { Person } from "./people.ts";

/** Cap on each of stdout and stderr, so a result always fits in a frame. */
export const EXEC_STDIO_CAP = 256 * 1024;
/** Raw bytes per file chunk: about 342 KiB once base64-encoded. */
export const FILE_CHUNK_BYTES = 256 * 1024;
/** Largest file that can be read from or written to a paired computer. */
export const REMOTE_FILE_CAP = 25 * 1024 * 1024;
export const DEFAULT_EXEC_TIMEOUT_MS = 300_000;
export const MAX_EXEC_TIMEOUT_MS = 600_000;

/** Close code sent when the computer was removed; the daemon then forgets its credentials. */
export const REVOKED_CLOSE_CODE = 4001;
/** Close code when a newer connection from the same computer replaces this one. */
export const SUPERSEDED_CLOSE_CODE = 4002;

/**
 * Where the daemon on a person's own computer dials in, with its token as a bearer. Asked for
 * without a socket, with the same token, it says whether that computer's daemon is connected
 * here: `{ online }`.
 */
export const CONNECT_PATH = "/api/computers/connect";

/** Keep-alive pair, answered by the runtime without waking the computer's actor. */
export const PING_FRAME = '{"t":"ping"}';
export const PONG_FRAME = '{"t":"pong"}';

// Host to daemon.

export type ExecFrame = {
  t: "exec";
  id: string;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
};
export type ReadFrame = {
  t: "read";
  id: string;
  path: string;
  maxBytes?: number;
};

/**
 * The longest edge and the most pixels of a picture a model is shown. Anthropic scales anything
 * larger down to this before the model sees it, and other providers to about as much, so
 * sending more costs memory and bytes and shows the model nothing more.
 */
export const IMAGE_MAX_EDGE = 1568;
export const IMAGE_MAX_PIXELS = 1_150_000;
/** The most bytes of a picture the daemon sends in one `image_result`: under a frame once base64-encoded. */
export const IMAGE_RESULT_BYTES = 640 * 1024;
/** How small a picture read for a model is to be made: what `image` asks of the daemon. */
export type ImageLimits = {
  /** Pixels on the longest edge. */
  maxEdge: number;
  maxPixels: number;
  /** Bytes of the picture itself, not of its base64. */
  maxBytes: number;
};
/**
 * Read a picture for a model to look at, made as small as it can be without the model seeing
 * less: scaled down to `ImageLimits`, turned the way its camera said, and in whichever of its own
 * bytes or a re-encoding is smaller. The daemon answers `image_result`.
 */
export type ImageFrame = { t: "image"; id: string; path: string } & ImageLimits;
/** A picture as the daemon prepared it, with what it was before. */
export type PreparedImage = {
  /** Base64. */
  data: string;
  mimeType: string;
  width: number;
  height: number;
  from: { mimeType: string; width: number; height: number; bytes: number };
};
export type WriteBeginFrame = {
  t: "write_begin";
  id: string;
  path: string;
  size: number;
};
export type WriteChunkFrame = {
  t: "write_chunk";
  id: string;
  seq: number;
  data: string;
};
export type WriteEndFrame = { t: "write_end"; id: string };
/**
 * A file-system operation the daemon performs itself, without a shell. `stat`, `list` and
 * `realpath` only look; `mkdir`, `remove` and `rename` change things.
 */
export type FsFrame = {
  t: "fs";
  id: string;
  op: "stat" | "list" | "realpath" | "mkdir" | "remove" | "rename";
  path: string;
  /** Destination of a rename. */
  to?: string;
  recursive?: boolean;
  force?: boolean;
};
/**
 * Something to do with a job: a command the daemon keeps going by itself, in a folder named
 * `job` under `scope`, with what it prints going to a log there. `start` starts one and follows
 * it; `follow` reads what one printed from `from` bytes on, waiting up to `waitMs` for it to
 * end; `stop` stops one; `check` says how each of `jobs` stands; `remove` removes their folders;
 * `watch` asks to be told when each of `jobs` ends, with a `job_end` frame (only a daemon that
 * said `jobEnds` in its hello understands it).
 */
export type JobFrame = {
  t: "job";
  id: string;
  op: "start" | "follow" | "stop" | "check" | "remove" | "watch";
  scope: string;
  job?: string;
  jobs?: string[];
  command?: string;
  cwd?: string;
  env?: Record<string, string>;
  /** How long the command may run before it is stopped. */
  lifeMs?: number;
  from?: number;
  waitMs?: number;
  /** Remove the folder of a job that ended while followed and printed no more than this. */
  removeUnder?: { bytes: number; lines: number };
};
/**
 * Sent when the server has reason to think the daemon is behind: it said so when it connected,
 * or something was asked of it that it cannot do. A daemon that keeps itself up to date then
 * asks for the newest one at once, without waiting for its next look. One that does not, or
 * that is from before this frame, lets it pass.
 */
export type UpdateFrame = { t: "update" };
/** Sent, best effort, before a revocation close so the daemon can say why. */
export type RevokedFrame = { t: "revoked" };
/**
 * Sent first on every connection: which start of the host this is. Commands and terminals are
 * the host's only while it runs (it keeps no record of them across a restart), so a daemon told
 * of another start than the one they were begun under ends them. Jobs are kept, as ever.
 */
export type BootFrame = { t: "host"; boot: string };
/**
 * Stop everything started here: commands, terminals and jobs (each job's log ends with `why`,
 * and its end is written down), then answer `ok`. The host is going away and leaves nothing
 * running on this computer.
 */
export type StopAllFrame = { t: "stop_all"; id: string; why: string };

/** How much of what a terminal printed the daemon keeps, to replay to whoever attaches late. */
export const TERMINAL_SCROLLBACK_BYTES = 256 * 1024;
/** The most a single read of a terminal answers with: under a frame once base64-encoded. */
export const TERMINAL_READ_BYTES = 128 * 1024;
/** The longest a read of a terminal waits for something to be printed. */
export const MAX_TERMINAL_WAIT_MS = 30_000;
/** The most terminals one scope may have open on a machine. */
export const MAX_TERMINALS = 16;
/**
 * Something to do with a terminal: a shell on a real tty the daemon keeps, named `term` within
 * `scope` (the thread). `open` starts one; `write` types `data` (base64) into it; `resize`
 * tells it its window; `close` ends it and forgets it; `read` answers what it printed from
 * byte `from` on, waiting up to `waitMs` for more or for it to end; `list` names the scope's
 * terminals; `release` ends every one of them.
 */
export type TermFrame = {
  t: "term";
  id: string;
  op: "open" | "write" | "resize" | "close" | "read" | "list" | "release";
  scope: string;
  term?: string;
  cols?: number;
  rows?: number;
  cwd?: string;
  shell?: string;
  env?: Record<string, string>;
  data?: string;
  from?: number;
  waitMs?: number;
};
/** A terminal as the daemon describes it. */
export type TerminalInfo = {
  id: string;
  cols: number;
  rows: number;
  cwd: string | null;
  /** Bytes printed since it opened: where the next output will start. */
  next: number;
  /** How it ended, once it has. */
  exit: { code: number | null; signal: string | null } | null;
  startedAt: number;
};
/**
 * What a `read` answers. `offset` is where `data` (base64) starts, which is past `from` when
 * the scroll-back no longer reaches that far back; `next` is where to read from afterwards.
 */
export type TerminalRead = {
  offset: number;
  data: string;
  next: number;
  exit: TerminalInfo["exit"];
  cols: number;
  rows: number;
};

/** The most a request through the tunnel may send, and the most its answer may be. */
export const TUNNEL_BODY_CAP = 64 * 1024 * 1024;
/** How long a request through the tunnel may take from first to last byte. */
export const TUNNEL_TIMEOUT_MS = 300_000;
/**
 * An HTTP request to `127.0.0.1:<port>` on the machine. With `body`, `http_body` frames follow
 * until one is `last`. The daemon answers `http_head`, then `http_chunk` frames until one is
 * `last`; `http_cancel` tells it nobody is listening any more.
 */
export type HttpFrame = {
  t: "http";
  id: string;
  port: number;
  method: string;
  /** Path and query, starting with `/`. */
  path: string;
  headers: [string, string][];
  body: boolean;
};
export type HttpBodyFrame = {
  t: "http_body";
  id: string;
  data: string;
  last: boolean;
};
export type HttpCancelFrame = { t: "http_cancel"; id: string };
/** Stop a command an `exec` started, or keep one that has not arrived yet from starting. */
export type ExecCancelFrame = { t: "exec_cancel"; id: string };

/** The largest message a WebSocket through the tunnel carries, either way. */
export const TUNNEL_MESSAGE_CAP = 8 * 1024 * 1024;
/**
 * Open a WebSocket to `127.0.0.1:<port>` on the machine. The daemon answers `ws_open` with the
 * subprotocol the server there chose, or `err`. After that `ws_data` frames go both ways, one
 * for each message, until either side sends `ws_close`.
 */
export type WsFrame = {
  t: "ws";
  id: string;
  port: number;
  /** Path and query, starting with `/`. */
  path: string;
  headers: [string, string][];
  protocols: string[];
};
/** One message: the text itself, or the bytes in base64 when `binary`. */
export type WsDataFrame = {
  t: "ws_data";
  id: string;
  data: string;
  binary: boolean;
};
export type WsCloseFrame = {
  t: "ws_close";
  id: string;
  code?: number;
  reason?: string;
};
export type WsOpenFrame = { t: "ws_open"; id: string; protocol: string };

export type HostFrame =
  | ExecFrame
  | ExecCancelFrame
  | TermFrame
  | HttpFrame
  | WsFrame
  | WsDataFrame
  | WsCloseFrame
  | HttpBodyFrame
  | HttpCancelFrame
  | ReadFrame
  | ImageFrame
  | WriteBeginFrame
  | WriteChunkFrame
  | WriteEndFrame
  | FsFrame
  | JobFrame
  | UpdateFrame
  | RevokedFrame
  | BootFrame
  | StopAllFrame;

// Daemon to host.

/** Sent once after connecting: what this computer is, and what its owner allows. */
export type HelloFrame = {
  t: "hello";
  platform: string;
  hostname: string;
  home: string;
  /** The processor it runs on, as Node names it. Absent on a daemon from before it said. */
  arch?: string;
  /** What the machine can do. Absent on a daemon from before it said. */
  capabilities?: {
    realPrograms: boolean;
    pty: boolean;
    ports: boolean;
    screen: boolean;
    browser: boolean;
  };
  /** True when the daemon was started read-only: it refuses commands and writes. */
  readOnly: boolean;
  version: string;
  /** True when the daemon understands `job` frames. Absent on one from before there were jobs. */
  jobs?: boolean;
  /**
   * True when the daemon keeps itself up to date. False when its owner switched that off, and
   * absent on one from before daemons could: either way it is replaced only by hand.
   */
  updates?: boolean;
  /** True when the daemon understands `term` frames and can open a terminal here. */
  terminals?: boolean;
  /** True when the daemon understands `http` frames: its ports can be reached through it. */
  http?: boolean;
  /** True when the daemon understands `ws` frames: a WebSocket can be opened to its ports. */
  ws?: boolean;
  /** True when the daemon understands `image` frames and can make a picture smaller. */
  images?: boolean;
  /**
   * True when the daemon understands a job `watch`, and sends `job_end` when a watched job ends.
   * Absent on one from before: the server then looks at its jobs now and then instead.
   */
  jobEnds?: boolean;
};
export type ExecResultFrame = {
  t: "exec_result";
  id: string;
  stdout: string;
  stderr: string;
  exitCode: number;
};
export type FileChunkFrame = {
  t: "file_chunk";
  id: string;
  seq: number;
  data: string;
  last: boolean;
};
export type OkFrame = { t: "ok"; id: string };
export type RemoteFileStat = {
  kind: "file" | "directory" | "symlink";
  size: number;
  mtimeMs: number;
};
/** The answer to an `fs` frame: a stat (null when absent), a listing, a path, or nothing. */
export type FsResultFrame = {
  t: "fs_result";
  id: string;
  value:
    | RemoteFileStat
    | null
    | (RemoteFileStat & { name: string })[]
    | string
    | true;
};
/** The answer to a `job` frame: how the job stands and what it printed, or nothing. */
export type JobResultFrame = { t: "job_result"; id: string; value: unknown };
/**
 * A job that was watched has ended (or is lost): how it stands now. Sent once for each watch,
 * and kept in the outbox while the socket is down. It has no `id`: nobody waits for it.
 */
export type JobEndFrame = {
  t: "job_end";
  scope: string;
  job: string;
  value: unknown;
};
/** How often a daemon looks at the jobs it watches. */
export const JOB_WATCH_EVERY_MS = 2_000;
/** The most jobs a daemon watches at once. */
export const MAX_JOB_WATCHES = 1_000;
export type TermResultFrame = { t: "term_result"; id: string; value: unknown };
/**
 * The answer to an `image` frame: the picture, or null where the file is not one the daemon
 * can prepare (another format, too large to decode, or still too large once made smaller), and
 * is to be read as it is.
 */
export type ImageResultFrame = {
  t: "image_result";
  id: string;
  value: PreparedImage | null;
};
export type HttpHeadFrame = {
  t: "http_head";
  id: string;
  status: number;
  headers: [string, string][];
};
export type HttpChunkFrame = {
  t: "http_chunk";
  id: string;
  data: string;
  last: boolean;
};
export type DaemonErrorCode =
  | "not_found"
  | "not_directory"
  | "is_directory"
  | "permission_denied"
  | "invalid"
  | "too_large"
  | "io"
  | "bad_request"
  | "read_only";
export type ErrFrame = {
  t: "err";
  id: string;
  code: DaemonErrorCode;
  message: string;
};

export type DaemonFrame =
  | HelloFrame
  | ExecResultFrame
  | FileChunkFrame
  | OkFrame
  | FsResultFrame
  | JobResultFrame
  | JobEndFrame
  | TermResultFrame
  | ImageResultFrame
  | HttpHeadFrame
  | HttpChunkFrame
  | WsOpenFrame
  | WsDataFrame
  | WsCloseFrame
  | ErrFrame;

const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isBoolean = (value: unknown): value is boolean =>
  typeof value === "boolean";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const optional =
  <T>(check: (value: unknown) => value is T) =>
  (value: unknown): boolean =>
    value === undefined || check(value);
const isStat = (value: unknown): boolean =>
  isRecord(value) &&
  (value.kind === "file" ||
    value.kind === "directory" ||
    value.kind === "symlink") &&
  isNumber(value.size) &&
  isNumber(value.mtimeMs);
const ERROR_CODES: ReadonlySet<string> = new Set<DaemonErrorCode>([
  "not_found",
  "not_directory",
  "is_directory",
  "permission_denied",
  "invalid",
  "too_large",
  "io",
  "bad_request",
  "read_only",
]);
/** What each frame a daemon sends must hold, besides `t`: a check for each field. */
const DAEMON_FRAMES: Record<
  DaemonFrame["t"],
  Record<string, (value: unknown) => boolean>
> = {
  hello: {
    platform: isString,
    hostname: isString,
    home: isString,
    arch: optional(isString),
    capabilities: (value) =>
      value === undefined ||
      (isRecord(value) &&
        ["realPrograms", "pty", "ports", "screen", "browser"].every((key) =>
          isBoolean(value[key]),
        )),
    readOnly: optional(isBoolean),
    version: isString,
    jobs: optional(isBoolean),
    updates: optional(isBoolean),
    terminals: optional(isBoolean),
    http: optional(isBoolean),
    ws: optional(isBoolean),
    images: optional(isBoolean),
    jobEnds: optional(isBoolean),
  },
  exec_result: {
    id: isString,
    stdout: isString,
    stderr: isString,
    exitCode: isNumber,
  },
  file_chunk: {
    id: isString,
    seq: (value) => Number.isInteger(value) && (value as number) >= 0,
    data: isString,
    last: isBoolean,
  },
  ok: { id: isString },
  fs_result: {
    id: isString,
    value: (value) =>
      value === null ||
      value === true ||
      isString(value) ||
      isStat(value) ||
      (Array.isArray(value) &&
        value.every((one) => isStat(one) && isString(one.name))),
  },
  job_result: { id: isString, value: (value) => value !== undefined },
  job_end: { scope: isString, job: isString, value: isRecord },
  term_result: { id: isString, value: (value) => value !== undefined },
  image_result: {
    id: isString,
    value: (value) =>
      value === null ||
      (isRecord(value) &&
        isString(value.data) &&
        isString(value.mimeType) &&
        isNumber(value.width) &&
        isNumber(value.height) &&
        isRecord(value.from)),
  },
  http_head: {
    id: isString,
    status: isNumber,
    headers: (value) =>
      Array.isArray(value) &&
      value.every(
        (pair) =>
          Array.isArray(pair) && pair.length === 2 && pair.every(isString),
      ),
  },
  http_chunk: { id: isString, data: isString, last: isBoolean },
  ws_open: { id: isString, protocol: isString },
  ws_data: { id: isString, data: isString, binary: isBoolean },
  ws_close: {
    id: isString,
    code: optional(isNumber),
    reason: optional(isString),
  },
  err: {
    id: isString,
    code: (value) => isString(value) && ERROR_CODES.has(value),
    message: isString,
  },
};

/**
 * One frame from a daemon, if it is one: JSON of a kind the protocol has, with each of its
 * fields of the type the protocol says. Anything else is null, and is not to be acted on.
 */
export function decodeDaemonFrame(raw: unknown): DaemonFrame | null {
  const frame = parseFrame<{ t: string } & Record<string, unknown>>(raw);
  if (frame === null || Array.isArray(frame)) return null;
  const fields = Object.hasOwn(DAEMON_FRAMES, frame.t)
    ? DAEMON_FRAMES[frame.t as DaemonFrame["t"]]
    : undefined;
  if (fields === undefined) return null;
  for (const [name, check] of Object.entries(fields)) {
    if (!check(frame[name])) return null;
  }
  return frame as unknown as DaemonFrame;
}

/** Headers that belong to one hop of a connection, and so are never passed through a tunnel. */
export const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

export function parseFrame<T extends { t: string }>(raw: unknown): T | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { t?: unknown }).t === "string"
    ) {
      return parsed as T;
    }
  } catch {
    // Not a frame.
  }
  return null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Split bytes into base64 chunk payloads of `FILE_CHUNK_BYTES` each; an empty file is one empty chunk. */
export function chunkBytes(bytes: Uint8Array): string[] {
  if (bytes.length === 0) return [""];
  const chunks: string[] = [];
  for (let index = 0; index < bytes.length; index += FILE_CHUNK_BYTES) {
    chunks.push(bytesToBase64(bytes.subarray(index, index + FILE_CHUNK_BYTES)));
  }
  return chunks;
}

/** The kind of a computer somebody paired, as opposed to a machine the app made at a provider. */
export const PAIRED_COMPUTER = "paired";

/**
 * A computer as the app lists it to someone who can see it: one somebody paired, or a machine
 * of the server's, which the app made and which everyone's agents work on.
 */
export type ComputerSummary = {
  id: string;
  /** The name agents refer to it by. */
  name: string;
  /** `paired`, or the kind of machine it is: the `id` of one of the deployment's `ComputerKind`s. */
  kind: string;
  platform: string;
  hostname: string;
  /** Who paired or added it. A paired computer's daemon runs as them on that machine. */
  pairedBy: Person;
  /**
   * Who can use it. `open`: every agent, as long as it is one. `chosen`: the
   * agents it was connected to, one by one. A paired computer is always `chosen`.
   */
  access: "open" | "chosen";
  /** Whether it can serve more than one agent. A kind that keeps its files with one agent cannot. */
  shareable: boolean;
  /** The agents that can work on it, whichever way they came to. */
  agentIds: string[];
  /** The folder each agent has to itself on a machine, once it has worked there. */
  folders: { agentId: string; path: string }[];
  /** Whether the signed-in user may remove it: whoever paired or added it, or the owner. */
  canManage: boolean;
  createdAt: number;
  online: boolean;
  readOnly: boolean;
  lastSeenAt: number | null;
  /**
   * For a paired computer whose daemon has said what it is: `current` when it is the daemon
   * this deployment serves, `updating` when it is not and keeps itself up to date, `outdated`
   * when it is not and will not: someone has to run the install command there again.
   */
  daemon?: "current" | "updating" | "outdated";
};

/** An agent asking to work on a computer it is not connected to, until someone answers. */
export type ComputerRequest = {
  id: string;
  computer: { id: string; name: string; pairedBy: Person; readOnly: boolean };
  agentId: string;
  /** The chat it asked from, where the answer is sent. */
  chatId: string | null;
  /** What the agent said it wants the computer for. */
  reason: string;
  /** Whether the signed-in user is one of the people the computer belongs to, who can answer. */
  canAnswer: boolean;
  createdAt: number;
};

/** What adding a machine says about it. */
export type AddComputerRequest = {
  /** The kind of machine: one the deployment offers, that can be shared. */
  kind: string;
  /** What agents call it. One is made up when this is left out. */
  name?: string;
};

/** What confirming a pairing code says about the computer behind it. */
export type ConfirmPairingRequest = {
  code: string;
  /** The agents to connect it to straight away. More can be connected later. */
  agentIds?: string[];
};
