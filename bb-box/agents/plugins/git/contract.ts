import type { GitFile, GitState } from "@bb-box/agents-protocol";
import { contract, op, Type } from "@bb-box/agents-plugin";

/**
 * What a worktree or a repository resource carries so its kind can find it again. `base` is the
 * ref the work is compared against; a repository somebody already had may have none.
 */
export type GitData = {
  /**
   * The computer's id, which a rename leaves alone: what the work is found by. Absent only in
   * one written before ids were kept, which is found by its name once and written again.
   */
  machineId?: string;
  /** The computer's name, for showing: kept to the name it has now each time it is used. */
  machine: string;
  /** The working directory: the worktree's, or the repository's top level. */
  path: string;
  /** For a worktree: the top level of the clone it was added to. */
  repository?: string;
  branch?: string;
  base?: string;
  /** The setup command that has been run in it, so a repeated call does not run it again. */
  setup?: string;
};

export type { GitFile, GitState } from "@bb-box/agents-protocol";

/**
 * When the hourly sweep removes a worktree on its own. All off by default. It only ever removes
 * a worktree a thread made, whose thread is not at work, and only where nothing would be lost.
 */
export type WorktreeRules = {
  /** Its thread was deleted. */
  threadDeleted: boolean;
  /** Days after its thread was archived or settled. Null: never. */
  archivedDays: number | null;
  /** Its branch's pull request was merged. */
  prMerged: boolean;
  /** Days nothing happened in it or its thread. Null: never. */
  idleDays: number | null;
  /** The most to keep on one machine; the least recently used beyond that go. Null: no cap. */
  keepAtMost: number | null;
};

export const NO_RULES: WorktreeRules = {
  threadDeleted: false,
  archivedDays: null,
  prMerged: false,
  idleDays: null,
  keepAtMost: null,
};

/** What the server knows of a worktree a thread made, kept after the thread is gone. */
export type IndexedWorktree = {
  /** The computer's id, which a rename leaves alone: what the index keeps it by. */
  machineId: string;
  /** The computer's name, for showing: as it was when the worktree was last reached. */
  machine: string;
  path: string;
  repository: string | null;
  branch: string | null;
  base: string | null;
  /** The thread that made it. */
  threadId: string | null;
  /**
   * Who made it: its thread's creator, the only one who sees it on the Worktrees page or removes
   * it, and as whom the sweep reaches it. Null until its thread notes it again.
   */
  createdBy?: string | null;
  createdAt: number;
  /** When its thread was first found gone. */
  threadGoneAt?: number;
  /** Taken off its thread's list before the thread was deleted: kept, never swept. */
  kept?: boolean;
  /** Its branch's pull request, as its thread last saw it. */
  pr?: { url: string; number: number; state: "open" | "closed" | "merged" };
};

/** A worktree as the Worktrees page shows it: what the index knows and what its machine says. */
export type ListedWorktree = IndexedWorktree & {
  /** Its thread, where there is one: null when none made it or it was deleted. */
  thread: {
    id: string;
    /** Null for a private thread of somebody else's. */
    title: string | null;
    status: string;
    archivedAt: number | null;
    settledAt: number | null;
    updatedAt: number;
  } | null;
  /** The directory is gone. */
  missing: boolean;
  /** Files with changes that are not committed. */
  dirty: number;
  /** Commits its branch has that its base lacks. */
  ahead: number | null;
  /** Bytes on disk, where asked for. */
  size: number | null;
  /** The last commit or index change in it, or in its thread. */
  lastActivity: number | null;
  /** A process is working in it. */
  inUse: boolean;
};

export type WorktreeOutcome = {
  machineId: string;
  machine: string;
  path: string;
  branch: string | null;
  outcome: "removed" | "kept" | "failed";
  reason: string;
  /** Bytes freed, for one removed. */
  bytes?: number;
};

export type WorktreeReport = {
  at: number;
  /** `sweep` for the hourly one, `now` for one a person asked for. */
  by: "sweep" | "now";
  results: WorktreeOutcome[];
};

const StateShape = Type.Unsafe<GitState>(Type.Any());

/** Every operation on a resource names it the same way, as push and pull requests will. */
const OnResource = { threadId: Type.String(), resourceId: Type.String() };
/**
 * For what looks at a thread's work without having picked a resource: without `resourceId` it
 * is the worktree or repository the thread is standing in, else the one it made last.
 */
const OnWork = {
  threadId: Type.String(),
  resourceId: Type.Optional(Type.String()),
};

export const git = contract("git", {
  worktree: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({
      threadId: Type.String(),
      repository: Type.String({
        minLength: 1,
        description:
          "The repository: a path on the machine, or an address to clone from (https or ssh).",
      }),
      base: Type.Optional(
        Type.String({
          description:
            "The branch to start from. Default: the repository's default branch.",
        }),
      ),
      branch: Type.Optional(
        Type.String({
          description:
            "A name for the new branch. Default: named after the thread.",
        }),
      ),
      machine: Type.Optional(
        Type.String({
          description:
            "The machine, by name. Default: the one you are working on.",
        }),
      ),
      setup: Type.Optional(
        Type.String({
          description:
            "A command to run once in the new worktree, such as installing packages. It runs in the background: the call does not wait for it.",
        }),
      ),
    }),
    output: Type.Object({
      resourceId: Type.String(),
      machine: Type.String(),
      path: Type.String(),
      repository: Type.String(),
      branch: Type.String(),
      base: Type.String(),
      /** False when the worktree was already there and this call found it. */
      created: Type.Boolean(),
      message: Type.String(),
      /**
       * How the setup command ended, when this call saw it end: it was over at once, or the
       * machine cannot run a command in the background and the call waited for it.
       */
      setup: Type.Optional(
        Type.Object({ exitCode: Type.Number(), output: Type.String() }),
      ),
      /**
       * The background command the setup is running as, such as `b1`, when this call started
       * it and left it running. The thread is sent word when it ends.
       */
      setupJob: Type.Optional(Type.String()),
    }),
    description:
      "Make a git worktree on a new branch for a thread and have the thread work in it",
    doors: {
      agent: {
        name: "worktree",
        description:
          "Start work on a git repository: make sure it is cloned on the machine, add a worktree on a new branch for this thread, and work in it from now on. A setup command (the one given, or else the one memory holds for the place) is started in the background and not waited for: the result names the background command it runs as, and you get a message when it ends. Read code meanwhile, and wait for that message before running anything that needs what setup installs. Safe to call again: the same arguments give the same worktree, and setup is not run twice.",
      },
      http: { method: "POST", path: "/git/:threadId/worktree", status: 201 },
    },
  }),
  status: op({
    scope: "thread",
    // The repository on the thread's machine: its creator's alone, as everything that acts is.
    thread: "look",
    input: Type.Object({
      ...OnWork,
      /**
       * `false` for a look nobody asked for (a page that follows the repository looks every few
       * seconds): a machine that was stopped is left stopped and the look fails as unavailable,
       * and a look at one that runs is not a use of it, so it is still stopped when idle.
       */
      wake: Type.Optional(Type.Boolean()),
    }),
    output: Type.Object({
      /** The resource that was looked at, and where it is. */
      resourceId: Type.String(),
      machine: Type.String(),
      path: Type.String(),
      state: StateShape,
      files: Type.Array(Type.Unsafe<GitFile>(Type.Any())),
    }),
    description:
      "A worktree's or repository's state, and the files that differ from its base",
    doors: {
      http: { method: "GET", path: "/git/:threadId/:resourceId/status" },
    },
  }),
  diff: op({
    scope: "thread",
    // The repository on the thread's machine: its creator's alone, as everything that acts is.
    thread: "look",
    input: Type.Object({
      ...OnWork,
      path: Type.Optional(Type.String()),
      /**
       * `base` (the default): committed and uncommitted work together against where the branch
       * left its base. `head`: what is not committed, new files included. `staged`: what the
       * next commit would take.
       */
      against: Type.Optional(
        Type.Union([
          Type.Literal("base"),
          Type.Literal("head"),
          Type.Literal("staged"),
        ]),
      ),
    }),
    output: Type.Object({
      /** One unified patch, new files included. */
      patch: Type.String(),
      /** Whether the patch was cut for being too long. */
      truncated: Type.Boolean(),
    }),
    description:
      "Everything a worktree or repository changed against its base, as a patch",
    doors: { http: { method: "GET", path: "/git/:threadId/:resourceId/diff" } },
  }),
  /** A file as it was at a revision, for showing it whole beside what it became. */
  fileAt: op({
    scope: "thread",
    // The repository on the thread's machine: its creator's alone, as everything that acts is.
    thread: "look",
    input: Type.Object({
      ...OnWork,
      path: Type.String(),
      /**
       * A commit, branch or tag; or `base` (where the branch left its base), `head`, `staged`
       * (the index) or `worktree` (the file as it is on disk).
       */
      rev: Type.String(),
    }),
    /** `text` is null when the file is not there at that revision, or is binary. */
    output: Type.Object({
      text: Type.Union([Type.String(), Type.Null()]),
      exists: Type.Boolean(),
      binary: Type.Boolean(),
      truncated: Type.Boolean(),
    }),
    description: "A file of a worktree or repository as it was at a revision",
    doors: { http: { method: "GET", path: "/git/:threadId/:resourceId/file" } },
  }),
  commit: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({
      ...OnResource,
      message: Type.String({ minLength: 1, maxLength: 10_000 }),
    }),
    output: Type.Object({
      /** False when there was nothing to commit. */
      committed: Type.Boolean(),
      commit: Type.Union([Type.String(), Type.Null()]),
      message: Type.String(),
    }),
    description: "Stage everything in a worktree or repository and commit it",
    doors: {
      agent: {
        name: "commit",
        description:
          "Stage every change in a tracked worktree or repository and commit it. `resourceId` is its id on the list of resources.",
      },
      http: { method: "POST", path: "/git/:threadId/:resourceId/commit" },
    },
  }),
  /**
   * The worktrees the caller's threads made, with what each machine says of them now, looked at
   * through a thread of theirs, as them. Nobody else's: a thread's reader sees none of them. The
   * rules, and the last sweep's results (the caller's own), are told to the owner alone: they
   * are absent from anyone else's reply.
   */
  listWorktrees: op({
    scope: "store",
    audit: false,
    input: Type.Object({
      /** Measure each one's size too, which takes longer. */
      sizes: Type.Optional(Type.Boolean()),
    }),
    output: Type.Object({
      worktrees: Type.Array(Type.Unsafe<ListedWorktree>(Type.Any())),
      /** Machines that could not be asked, with why: their worktrees are listed as last known. */
      unreachable: Type.Array(
        Type.Object({
          machineId: Type.String(),
          machine: Type.String(),
          reason: Type.String(),
        }),
      ),
      rules: Type.Optional(Type.Unsafe<WorktreeRules>(Type.Any())),
      lastRun: Type.Optional(
        Type.Union([Type.Unsafe<WorktreeReport>(Type.Any()), Type.Null()]),
      ),
    }),
    description: "The worktrees your threads made, on every machine",
    doors: { http: { method: "GET", path: "/worktrees" } },
  }),
  /**
   * Remove worktrees the caller's threads made, each only where nothing in it would be lost, done
   * through a thread of theirs, as them. Anyone else's is not a known worktree.
   */
  removeWorktrees: op({
    scope: "store",
    kind: "write",
    input: Type.Object({
      worktrees: Type.Array(
        Type.Object({ machineId: Type.String(), path: Type.String() }),
        {
          maxItems: 500,
        },
      ),
    }),
    output: Type.Object({
      results: Type.Array(Type.Unsafe<WorktreeOutcome>(Type.Any())),
    }),
    description:
      "Remove worktrees from their machines, keeping any with uncommitted changes",
    doors: { http: { method: "POST", path: "/worktrees/remove" } },
  }),
  setWorktreeRules: op({
    scope: "store",
    kind: "write",
    allow: "owner",
    input: Type.Object({
      rules: Type.Object({
        threadDeleted: Type.Boolean(),
        archivedDays: Type.Union([
          Type.Integer({ minimum: 0, maximum: 3650 }),
          Type.Null(),
        ]),
        prMerged: Type.Boolean(),
        idleDays: Type.Union([
          Type.Integer({ minimum: 1, maximum: 3650 }),
          Type.Null(),
        ]),
        keepAtMost: Type.Union([
          Type.Integer({ minimum: 1, maximum: 10_000 }),
          Type.Null(),
        ]),
      }),
    }),
    output: Type.Unsafe<WorktreeRules>(Type.Any()),
    description: "When the hourly sweep removes worktrees on its own",
    doors: { http: { method: "PUT", path: "/worktrees/rules" } },
  }),
  /**
   * Apply the rules now, instead of at the next hourly sweep: to every thread's worktrees, each
   * done through a thread of whoever made it, as them. The results told are the caller's own.
   */
  sweepWorktrees: op({
    scope: "store",
    kind: "write",
    allow: "owner",
    input: Type.Object({}),
    output: Type.Unsafe<WorktreeReport>(Type.Any()),
    description: "Clean up worktrees by the server's rules now",
    doors: { http: { method: "POST", path: "/worktrees/sweep" } },
  }),
  /** A thread made a worktree, or still has it: the server's index is told. */
  noteWorktree: op({
    scope: "store",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      worktree: Type.Unsafe<IndexedWorktree>(Type.Any()),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
  }),
  /**
   * A worktree the thread made is gone (`worktree`, its computer's id and its path), or the
   * thread is (no `worktree`, with the worktrees still on its list in `tracked`, each by its
   * computer's id where it has one and its name): the others it made were taken off its list,
   * which is a person keeping them.
   */
  forgetWorktree: op({
    scope: "store",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      worktree: Type.Optional(
        Type.Object({ machineId: Type.String(), path: Type.String() }),
      ),
      tracked: Type.Optional(
        Type.Array(
          Type.Object({
            machineId: Type.Optional(Type.String()),
            machine: Type.String(),
            path: Type.String(),
          }),
        ),
      ),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
  }),
  // Push and pull requests are the GitHub plugin's (`github.push`, `github.openPullRequest`):
  // they are done as a person, with that person's connection.
});
