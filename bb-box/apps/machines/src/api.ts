/**
 * The Machines API (`app.bb.machines`): computers that run Machines' program, reached over its
 * link, and what an app's backend does on them for a member (README.md). Plain app-kit, no
 * Effect: other apps import this declaration to call it.
 *
 * One permission, `use`, held by every member and by an app calling as itself; each handler
 * decides from the caller what it may touch. Commands, files and jobs refuse a page's call
 * (`via: browser`): a page reaches them through its own app.
 */
import {
  workspaceItems,
  defineApi,
  mutation,
  query,
  s,
  topic,
} from "@bb-box/app-kit";

/** A computer, as anyone who may see it is told. */
const machine = s.object({
  id: s.string(),
  name: s.string(),
  /** The member it belongs to; absent for an app's own. */
  owner: s.optional(s.string()),
  /** The app it belongs to, for one an app enrolled as itself. */
  app: s.optional(s.string()),
  /** The computer bb box runs on, enrolled by Machines as it starts. */
  server: s.boolean(),
  /** Shared with every member. */
  shared: s.boolean(),
  /** The members it is shared with one by one: told only to whoever may change it. */
  sharedWith: s.array(s.string()),
  /**
   * What sharing it means, in words for a page to show beside the choice: commands from the
   * threads of whoever it is shared with run there as the user its program was started by. In a
   * person's words: no "daemon".
   */
  sharing: s.string(),
  readOnly: s.boolean(),
  /** What its program said it runs on (`linux`, `darwin`, `win32`) and its host name. */
  platform: s.oneOf(s.string(), s.null()),
  arch: s.oneOf(s.string(), s.null()),
  hostname: s.oneOf(s.string(), s.null()),
  /**
   * Its program beside the one Machines serves: `current`, `updating` (older, and keeps itself up
   * to date), `outdated` (older, and someone has to run the install line there again). Null until
   * it has connected once, or where Machines serves none.
   */
  daemon: s.oneOf(s.enum(["current", "updating", "outdated"]), s.null()),
  /** Its home folder, as its program said; null until it has connected once. */
  home: s.oneOf(s.string(), s.null()),
  /**
   * Where its program keeps the folders of jobs (`<its folder>/jobs`), as it said; null until it
   * has connected once, or where it did not say. A job's log is
   * `<jobsDir>/<sha256(app NUL scope), 32 digits>/<id>/output.log`.
   */
  jobsDir: s.oneOf(s.string(), s.null()),
  online: s.boolean(),
  /**
   * Why nothing runs there whatever its program does, in words that start with its name, for a
   * page to show and an app to pass on; null where it is not so. Only the server's own computer,
   * on a server started with `BB_MACHINES_SERVER_COMPUTER=0`: it is kept, offline, and every
   * command, file, job and terminal there is refused (`Unavailable`) with these words.
   */
  off: s.oneOf(s.string(), s.null()),
  /** What its program said it can do when it last connected. */
  capabilities: s.object({ jobs: s.boolean(), terminals: s.boolean() }),
  createdAt: s.integer(),
});

const ref = { machine: s.string({ minLength: 1, maxLength: 100 }) };
const env = s.optional(
  s.array(
    s.object({
      name: s.string({ minLength: 1, maxLength: 200 }),
      value: s.string(),
    }),
  ),
);
/** A computer asking to be paired, as the member about to confirm it is told. */
const pairing = s.object({
  code: s.string(),
  name: s.string(),
  platform: s.string(),
  hostname: s.string(),
  home: s.string(),
  readOnly: s.boolean(),
});
const code = s.string({ minLength: 1, maxLength: 20 });

/** A scope: (app, key), the app from the token. */
const scope = s.string({ minLength: 1, maxLength: 100 });
const jobId = s.string({ minLength: 1, maxLength: 64 });
const wait = s.integer({ minimum: 0, maximum: 25_000 });
const path = s.string({ minLength: 1, maxLength: 4096 });

/** How a job stands, and what it printed from `from`. */
const followed = s.object({
  state: s.enum(["running", "exited", "lost"]),
  exitCode: s.optional(s.integer()),
  timedOut: s.optional(s.boolean()),
  ranMs: s.optional(s.integer()),
  output: s.string(),
  /** Where the next follow starts, in bytes of the job's log. */
  next: s.integer(),
  kept: s.boolean(),
});
const ran = s.object({
  done: s.boolean(),
  exitCode: s.optional(s.integer()),
  timedOut: s.optional(s.boolean()),
  /** The end of what it printed, at most 1 MiB. */
  output: s.string(),
  /** How many bytes before `output` were left out. */
  omitted: s.integer(),
});
const stat = s.object({
  kind: s.enum(["file", "directory", "symlink"]),
  size: s.number(),
  mtimeMs: s.number(),
});
const none = s.object({});

const MACHINE_ERRORS = [
  "NotFound",
  "Denied",
  "Unavailable",
  "Invalid",
] as const;
const FILE_ERRORS = [
  ...MACHINE_ERRORS,
  "ReadOnly",
  "TooLarge",
  "NoFile",
  "NotADirectory",
  "IsADirectory",
  "PermissionDenied",
  "FileRefused",
  "FileFailed",
] as const;
const JOB_ERRORS = [
  ...MACHINE_ERRORS,
  "ReadOnly",
  "Disconnected",
  "Cancelled",
] as const;
const TERMINAL_ERRORS = [
  ...MACHINE_ERRORS,
  "ReadOnly",
  "Disconnected",
  "Unsupported",
] as const;
const terminalId = s.string({ minLength: 1, maxLength: 64 });
const exited = s.oneOf(
  s.object({
    code: s.oneOf(s.integer(), s.null()),
    signal: s.oneOf(s.string(), s.null()),
  }),
  s.null(),
);
/** A terminal, as its program describes it. */
const terminal = s.object({
  id: s.string(),
  cols: s.integer(),
  rows: s.integer(),
  cwd: s.oneOf(s.string(), s.null()),
  /** Bytes printed since it opened: where the next output starts. */
  next: s.integer(),
  exit: exited,
  startedAt: s.number(),
});
const size = {
  cols: s.integer({ minimum: 1, maximum: 1000 }),
  rows: s.integer({ minimum: 1, maximum: 1000 }),
};

/** Inputs carry at most 1 MiB of a file in base64, and a little more. */
const FILE_INPUT_BYTES = 2 * 1024 * 1024;

export const machinesApi = defineApi({
  name: "app.bb.machines",
  description:
    "The computers threads run commands on, the server’s own among them.",
  permissions: {
    use: { title: "Use computers", grantedTo: "member", apps: true },
  },
  operations: {
    "items.list": query({
      permission: "use",
      input: s.object({}),
      output: workspaceItems,
    }),
    /**
     * `settle`: where the server's own computer is starting (its program started at most 20 s ago
     * and not yet connected) and the caller sees it, answered once it is online, or at the end of
     * those 20 s. For an app about to decide that a person has no computer.
     */
    list: query({
      permission: "use",
      input: s.object({ settle: s.optional(s.boolean()) }),
      output: s.object({ machines: s.array(machine) }),
    }),
    get: query({
      permission: "use",
      input: s.object(ref),
      output: machine,
      errors: ["NotFound"],
    }),
    /**
     * A one-time token for a computer to enroll with: the program run there with it becomes this
     * machine, owned by the member who asked (or, asked by an app as itself, by that app). The
     * same `requestId` gives the same machine, with a new token.
     */
    enroll: mutation({
      permission: "use",
      input: s.object({
        name: s.optional(s.string({ minLength: 1, maxLength: 80 })),
        requestId: s.string({ minLength: 1, maxLength: 100 }),
      }),
      output: s.object({
        machine,
        token: s.string(),
        /** The address the program is given: `node daemon.cjs <server> --enroll <token>`. */
        server: s.string(),
      }),
      errors: ["Invalid"],
    }),
    /**
     * What a person runs on a computer of theirs to pair it: the line that fetches the program from
     * this Machines and starts it. The program then prints a code and the page to confirm it on.
     */
    install: query({
      permission: "use",
      input: none,
      output: s.object({ command: s.string(), server: s.string() }),
    }),
    /** The computer asking to be paired under `code`: for a member, about to confirm it. */
    "pairing.get": query({
      permission: "use",
      input: s.object({ code }),
      output: pairing,
      errors: ["NotFound", "Denied", "TooMany"],
    }),
    /**
     * Confirm a pairing code: the computer becomes the member's, shared with nobody unless
     * `shared` (with every member) says so. Its program collects its token at its next poll.
     * Only the member's own call from a page (her press), never an app's backend for her.
     */
    "pairing.confirm": mutation({
      permission: "use",
      input: s.object({
        code,
        name: s.optional(s.string({ minLength: 1, maxLength: 80 })),
        shared: s.optional(s.boolean()),
      }),
      output: machine,
      errors: ["NotFound", "Denied", "Invalid", "TooMany"],
    }),
    /**
     * Cancel a pairing code: the computer asking is not paired, its program is told so at its
     * next poll and stops, and the code no longer counts among its address's waiting ones. Only
     * the member's own call from a page (her press), as for `pairing.confirm`.
     */
    "pairing.refuse": mutation({
      permission: "use",
      input: s.object({ code }),
      output: none,
      errors: ["NotFound", "Denied", "TooMany"],
    }),
    /**
     * Rename, share with every member or not, or make read-only: the member it belongs to; one
     * that is an app's, that app's backend as itself (not a page, not a member it acts for).
     * Sharing lets the apps of whoever it is shared with run commands there as the user its
     * program runs as, which can read and change whatever that user can: on the server's own
     * computer, the user who started bb box, which can read everything bb box keeps.
     */
    update: mutation({
      permission: "use",
      input: s.object({
        ...ref,
        name: s.optional(s.string({ minLength: 1, maxLength: 80 })),
        shared: s.optional(s.boolean()),
        readOnly: s.optional(s.boolean()),
      }),
      output: machine,
      errors: ["NotFound", "Denied", "Invalid"],
    }),
    /**
     * Share it with one member, or stop: the member it belongs to (or its app's backend as
     * itself). Their apps may then
     * run commands there as the user its program runs as, which can read and change whatever that
     * user can.
     */
    share: mutation({
      permission: "use",
      input: s.object({
        ...ref,
        member: s.string({ minLength: 1, maxLength: 100 }),
        shared: s.boolean(),
      }),
      output: machine,
      errors: ["NotFound", "Denied", "Invalid"],
    }),
    /** Tell its program to update itself now: whoever may change it. `told`: whether it could be. */
    "daemon.update": mutation({
      permission: "use",
      input: s.object(ref),
      output: s.object({ told: s.boolean() }),
      errors: ["NotFound", "Denied"],
    }),
    /**
     * Forget it and close its program's link for good: its member; the workspace's owner, where
     * it is a member's and shared with her; an app's, that app's backend as itself.
     */
    delete: mutation({
      permission: "use",
      input: s.object(ref),
      output: none,
      errors: ["NotFound", "Denied"],
    }),

    /** A command as one call, by the caller's own `run` id; kept in memory only. */
    "exec.start": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        run: s.string({ minLength: 1, maxLength: 100 }),
        command: s.string({ minLength: 1 }),
        cwd: s.optional(path),
        env,
        timeoutMs: s.optional(s.integer({ minimum: 1, maximum: 600_000 })),
        waitMs: wait,
      }),
      output: ran,
      errors: [...MACHINE_ERRORS, "ReadOnly", "Cancelled", "Lost"],
      maxInputBytes: FILE_INPUT_BYTES,
    }),
    "exec.follow": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        run: s.string({ minLength: 1, maxLength: 100 }),
        waitMs: wait,
      }),
      output: ran,
      errors: [...MACHINE_ERRORS, "ReadOnly", "Cancelled", "Lost"],
    }),
    "exec.cancel": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        run: s.string({ minLength: 1, maxLength: 100 }),
      }),
      output: none,
      errors: MACHINE_ERRORS,
    }),

    /**
     * A command that outlives the call, kept by the program in a folder of the scope's. The same
     * (scope, id) never runs twice: it is followed. A `jobs.stop` that arrives first makes the
     * start `Cancelled`. Refused (`Unavailable`), and not written down, while the computer is
     * offline; refused (`Invalid`) where another member's job has the id. A job is the member's
     * it was started for: to another it is a job there is nothing of. `early`: answer as soon
     * as there is output, within the wait.
     */
    "jobs.start": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        scope,
        id: jobId,
        command: s.string({ minLength: 1 }),
        cwd: s.optional(path),
        env,
        lifeMs: s.integer({ minimum: 1000, maximum: 7 * 24 * 60 * 60_000 }),
        waitMs: wait,
        early: s.optional(s.boolean()),
        removeUnder: s.optional(
          s.object({ bytes: s.integer(), lines: s.integer() }),
        ),
      }),
      output: followed,
      errors: JOB_ERRORS,
      maxInputBytes: FILE_INPUT_BYTES,
    }),
    "jobs.follow": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        scope,
        id: jobId,
        from: s.integer({ minimum: 0 }),
        waitMs: wait,
        early: s.optional(s.boolean()),
        removeUnder: s.optional(
          s.object({ bytes: s.integer(), lines: s.integer() }),
        ),
      }),
      output: followed,
      errors: JOB_ERRORS,
    }),
    "jobs.stop": mutation({
      permission: "use",
      input: s.object({ ...ref, scope, id: jobId }),
      output: none,
      errors: JOB_ERRORS,
    }),
    "jobs.check": query({
      permission: "use",
      input: s.object({ ...ref, scope, ids: s.array(jobId) }),
      output: s.object({
        jobs: s.array(
          s.object({
            id: s.string(),
            state: s.enum(["running", "exited", "lost"]),
            exitCode: s.optional(s.integer()),
            timedOut: s.optional(s.boolean()),
            ranMs: s.optional(s.integer()),
            size: s.integer(),
          }),
        ),
      }),
      errors: JOB_ERRORS,
    }),
    /**
     * Be told when these jobs end, on the topic `jobs` under the calling app's id, rather than
     * looking. `watching` is false where the machine's program cannot say. A watch outlives either
     * side starting again: Machines asks the program again each time it connects.
     */
    "jobs.watch": mutation({
      permission: "use",
      input: s.object({ ...ref, scope, ids: s.array(jobId) }),
      output: s.object({ watching: s.boolean() }),
      errors: JOB_ERRORS,
    }),
    /**
     * Remove ended jobs' folders. One still running is refused in words: stop it first. A
     * change, so refused on a read-only computer.
     */
    "jobs.remove": mutation({
      permission: "use",
      input: s.object({ ...ref, scope, ids: s.array(jobId) }),
      output: none,
      errors: JOB_ERRORS,
    }),

    /**
     * Terminals, kept apart by scope as jobs are, and by member: a member's terminals are hers
     * alone. `data` is base64 both ways. A read waits up to `waitMs` for output after `from`,
     * and answers at most 128 KB. Read-only refuses opening and typing, not the rest.
     */
    "terminals.open": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        scope,
        id: terminalId,
        ...size,
        cwd: s.optional(path),
        env,
      }),
      output: terminal,
      errors: TERMINAL_ERRORS,
    }),
    "terminals.write": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        scope,
        id: terminalId,
        data: s.string({ maxLength: 128 * 1024 }),
      }),
      output: none,
      errors: TERMINAL_ERRORS,
    }),
    "terminals.resize": mutation({
      permission: "use",
      input: s.object({ ...ref, scope, id: terminalId, ...size }),
      output: none,
      errors: TERMINAL_ERRORS,
    }),
    "terminals.close": mutation({
      permission: "use",
      input: s.object({ ...ref, scope, id: terminalId }),
      output: none,
      errors: TERMINAL_ERRORS,
    }),
    "terminals.read": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        scope,
        id: terminalId,
        from: s.integer({ minimum: 0 }),
        waitMs: s.integer({ minimum: 0, maximum: 20_000 }),
      }),
      output: s.object({
        offset: s.integer(),
        data: s.string(),
        next: s.integer(),
        exit: exited,
        cols: s.integer(),
        rows: s.integer(),
      }),
      errors: TERMINAL_ERRORS,
    }),
    "terminals.list": query({
      permission: "use",
      input: s.object({ ...ref, scope }),
      output: s.object({ terminals: s.array(terminal) }),
      errors: TERMINAL_ERRORS,
    }),
    /** End every terminal of the scope there. */
    "terminals.release": mutation({
      permission: "use",
      input: s.object({ ...ref, scope }),
      output: none,
      errors: TERMINAL_ERRORS,
    }),

    "files.stat": query({
      permission: "use",
      input: s.object({ ...ref, path }),
      output: s.object({ stat: s.oneOf(stat, s.null()) }),
      errors: FILE_ERRORS,
    }),
    "files.realpath": query({
      permission: "use",
      input: s.object({ ...ref, path }),
      output: s.object({ path: s.string() }),
      errors: FILE_ERRORS,
    }),
    /** A folder's entries in name order, at most 2000 a page, from after `after`. */
    "files.list": query({
      permission: "use",
      input: s.object({ ...ref, path, after: s.optional(s.string()) }),
      output: s.object({
        entries: s.array(
          s.object({
            name: s.string(),
            kind: s.enum(["file", "directory", "symlink"]),
            size: s.number(),
            mtimeMs: s.number(),
          }),
        ),
        next: s.optional(s.string()),
      }),
      errors: FILE_ERRORS,
    }),
    "files.mkdir": mutation({
      permission: "use",
      input: s.object({ ...ref, path, recursive: s.boolean() }),
      output: none,
      errors: FILE_ERRORS,
    }),
    "files.remove": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        path,
        recursive: s.boolean(),
        force: s.boolean(),
      }),
      output: none,
      errors: FILE_ERRORS,
    }),
    "files.rename": mutation({
      permission: "use",
      input: s.object({ ...ref, path, to: path }),
      output: none,
      errors: FILE_ERRORS,
    }),
    /** A file of at most 1 MiB, in base64; a larger one is `TooLarge`: open it instead. */
    "files.read": query({
      permission: "use",
      input: s.object({ ...ref, path }),
      output: s.object({ data: s.string(), size: s.integer() }),
      errors: FILE_ERRORS,
    }),
    /** One snapshot of a file of up to 25 MB, kept 60 s, read in chunks. */
    "files.open": mutation({
      permission: "use",
      input: s.object({ ...ref, path }),
      output: s.object({ handle: s.string(), size: s.integer() }),
      errors: FILE_ERRORS,
    }),
    "files.chunk": query({
      permission: "use",
      input: s.object({
        ...ref,
        handle: s.string(),
        offset: s.integer({ minimum: 0 }),
        length: s.integer({ minimum: 1, maximum: 1024 * 1024 }),
      }),
      output: s.object({ data: s.string() }),
      errors: FILE_ERRORS,
    }),
    /** A whole file of at most 1 MiB, in base64. Its folder must be there. */
    "files.write": mutation({
      permission: "use",
      input: s.object({ ...ref, path, data: s.string() }),
      output: none,
      errors: FILE_ERRORS,
      maxInputBytes: FILE_INPUT_BYTES,
    }),
    /** A larger file: staged, sent in parts of 1 MiB (idempotent by `seq`), written as one. */
    "files.stage": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        path,
        size: s.integer({ minimum: 0, maximum: 25 * 1024 * 1024 }),
      }),
      output: s.object({ handle: s.string() }),
      errors: FILE_ERRORS,
    }),
    "files.part": mutation({
      permission: "use",
      input: s.object({
        ...ref,
        handle: s.string(),
        seq: s.integer({ minimum: 0 }),
        data: s.string(),
      }),
      output: none,
      errors: FILE_ERRORS,
      maxInputBytes: FILE_INPUT_BYTES,
    }),
    "files.commit": mutation({
      permission: "use",
      input: s.object({ ...ref, handle: s.string() }),
      output: none,
      errors: FILE_ERRORS,
    }),
  },
  topics: {
    /**
     * A watched job ended (`jobs.watch`): a word to look, not a log. Keyed by the app that
     * watched it, and followed only by that app's backend, as itself.
     */
    /**
     * A word to look again at one computer: told to each member who may see it, on her own key
     * (her member id, which she alone follows), when what a page shows of it changes (`changed`:
     * named, shared, made read-only, its program, online or offline), and `removed` when it is
     * removed or she may no longer see it. An app's own computer is told to nobody.
     */
    computers: topic({
      permission: "use",
      keyed: true,
      keys: "own",
      events: {
        changed: s.object({ machine: s.string() }),
        removed: s.object({ machine: s.string() }),
      },
    }),
    jobs: topic({
      permission: "use",
      keyed: true,
      keys: "ask",
      events: {
        ended: s.object({
          machine: s.string(),
          scope: s.string(),
          job: s.string(),
          state: s.string(),
          exitCode: s.optional(s.integer()),
          timedOut: s.optional(s.boolean()),
          ranMs: s.optional(s.number()),
        }),
      },
    }),
  },
});
export type MachinesApi = typeof machinesApi;

/** Bounds every handler checks, beside the schemas. */
export const LIMITS = {
  /** A file's bytes in one answer or one input. */
  fileBytes: 1024 * 1024,
  /** What `files.open` holds, and `files.stage` takes. */
  snapshotBytes: 25 * 1024 * 1024,
  /** Command and job output in one answer: its end. */
  outputBytes: 1024 * 1024,
  envEntries: 100,
  envBytes: 64 * 1024,
  listPage: 2000,
  idsAtOnce: 100,
} as const;
