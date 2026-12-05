// What a thread's machine answers about its terminals, files and repositories: the machines and
// git plugins' operations (`machines.terminal*`, `listDir`, `search`, `readFile`, `current`,
// `git.status`, `diff`, `fileAt`), as the gateway sends them to a page. The plugins' contracts
// name these types for their operations; the page's panels read them (@bb-box/agents-client).

/** A terminal of a thread's. */
export type Terminal = {
  terminalId: string;
  /** The machine it is on, by name. */
  machine: string;
  cols: number;
  rows: number;
  cwd: string | null;
  /** Bytes printed since it opened. */
  next: number;
  exit: { code: number | null; signal: string | null } | null;
  startedAt: number;
};

/**
 * A piece of what a terminal printed. `data` is base64 of the bytes from `offset`, which is
 * later than what was asked for when the scroll-back no longer reaches that far; `next` is
 * what to ask from afterwards. `exit` is set once it has ended and everything was read.
 */
export type TerminalOutput = {
  offset: number;
  data: string;
  next: number;
  exit: Terminal["exit"];
  cols: number;
  rows: number;
};

/** One entry of a directory (`machines.listDir`). */
export type DirEntry = {
  name: string;
  kind: "file" | "directory" | "symlink";
  size: number;
  mtimeMs: number;
};

/** `machines.listDir`'s answer. */
export type DirListing = { entries: DirEntry[]; truncated: boolean };

/** One thing `machines.search` found, by its path from where it searched. */
export type FoundEntry = { path: string; kind: "file" | "directory" };

/** `machines.search`'s answer. */
export type SearchResult = { entries: FoundEntry[]; truncated: boolean };

/** `machines.readFile`'s answer: the text, or why there is none. */
export type FileRead = {
  text: string | null;
  size?: number;
  binary?: boolean;
  tooLarge?: boolean;
};

/** `machines.current`'s answer: the machine a thread stands on, and its home. */
export type CurrentMachine = {
  machine: { name: string } | null;
  home: string | null;
};

/** What git says about a working directory, kept small enough to sit on the list. */
export type GitState = {
  /** The directory is gone, or is no longer a git repository. */
  missing: boolean;
  /**
   * The repository's name: the last part of where it was cloned from (`origin`, else its first
   * remote), else the name of the directory it is kept in, which for a worktree is its clone's
   * and not its own. Null where git could not be asked.
   */
  repository: string | null;
  /**
   * `owner/name` as the repository's remote names it, where the remote is somewhere on a
   * network: the last two parts of its address. Null for a repository with no remote, or one
   * cloned from a path.
   */
  remote?: string | null;
  branch: string | null;
  base: string | null;
  head: string | null;
  /** Commits on the branch that the base lacks, and the other way round. */
  ahead: number;
  behind: number;
  /** Files that differ from the base, committed or not, new files included. */
  changed: number;
  /** Whether there is work that is not committed. */
  dirty: boolean;
};

export type GitFile = {
  path: string;
  status: "added" | "modified" | "deleted";
  /** The same as a letter, as git prints it: A, M or D. */
  letter: "A" | "M" | "D";
  /** Lines added and removed. Null for a file git treats as binary. */
  added: number | null;
  removed: number | null;
};

/** `git.status`'s answer: the resource looked at, where it is, its state and changed files. */
export type GitStatus = {
  resourceId: string;
  machine: string;
  path: string;
  state: GitState;
  files: GitFile[];
};

/** `git.diff`'s answer: one unified patch, new files included, and whether it was cut. */
export type GitPatch = { patch: string; truncated: boolean };

/** `git.fileAt`'s answer. `text` is null when the file is not there at that revision, or is binary. */
export type GitFileAt = {
  text: string | null;
  exists: boolean;
  binary: boolean;
  truncated: boolean;
};
