import type { GitFile, GitState } from "./contract.ts";

/** Quote one argument for a POSIX shell, whatever is in it. */
export const q = (value: string): string =>
  `'${value.replaceAll("'", `'\\''`)}'`;

/** A path on a machine, made absolute against `base`. Machines are POSIX: no node `path` here. */
export function resolvePath(base: string, path: string): string {
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : `${base}/${path}`).split(
    "/",
  )) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

export const dirname = (path: string): string => resolvePath(path, "..");
export const basename = (path: string): string =>
  path.split("/").filter(Boolean).at(-1) ?? "";

/** Whether `repository` is somewhere to clone from, as opposed to a path on the machine. */
export const isAddress = (repository: string): boolean =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(repository) ||
  /^[\w.-]+@[\w.-]+:/.test(repository);

/** What a clone of `address` is called: its last segment without `.git`. */
export function nameOfAddress(address: string): string {
  const last =
    address
      .replace(/[/:]+$/, "")
      .split(/[/:]/)
      .at(-1) ?? "";
  return slug(last.replace(/\.git$/, ""), 60) || "repository";
}

export function slug(text: string, max: number): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, max)
    .replace(/[-.]+$/, "");
}

/** The tree with nothing in it: what a repository without a commit is compared against. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/**
 * Shell that works out what to compare against, and sets `$mb` to it: where the branch left its
 * base, or the last commit when there is no base. A repository nobody gave a base is compared
 * with its remote's default branch when it has one.
 */
const findBase = (base: string | undefined): string =>
  [
    `base=${q(base ?? "")}`,
    `[ -n "$base" ] || base=$(git symbolic-ref --short -q refs/remotes/origin/HEAD)`,
    `mb=""; counts=""`,
    `if [ -n "$base" ] && git rev-parse -q --verify "$base^{commit}" >/dev/null; then`,
    `  mb=$(git merge-base "$base" HEAD); counts=$(git rev-list --left-right --count "$base...HEAD")`,
    `else base=""; fi`,
    `[ -n "$mb" ] || mb=$(git rev-parse -q --verify HEAD || echo ${EMPTY_TREE})`,
  ].join("\n");

/**
 * Shell that stages everything into a copy of the index, so new files show in a diff against
 * the base without the real index being touched. Sets `$idx`; `dropIndex` removes it.
 */
const copyIndex = [
  `idx=$(mktemp)`,
  // No index yet (nothing was ever staged): git makes one where the copy would have been.
  `cp "$(git rev-parse --git-path index)" "$idx" || rm -f "$idx"`,
  `export GIT_INDEX_FILE="$idx"`,
  `git add -A >/dev/null`,
].join("\n");
const dropIndex = `rm -f "$idx"`;
/**
 * The prefixes are fixed so that a person's `diff.mnemonicPrefix` or `diff.noprefix` (Omarchy
 * turns on the first for every user) does not change what the patch looks like.
 */
const against = `git -c core.quotepath=off diff --cached --no-renames --no-color --src-prefix=a/ --dst-prefix=b/`;

/** One script that prints everything `parseInspection` reads. `files` adds the list of files. */
export function inspectScript(
  base: string | undefined,
  files: boolean,
): string {
  return [
    `{`,
    `git rev-parse --is-inside-work-tree >/dev/null || { echo "missing=1"; exit 0; }`,
    findBase(base),
    // The repository's name is worked out from these two. The remote's address is cut down to
    // its last part here, on the machine: an address can hold a token, and none of it but the
    // name is printed. A worktree keeps its repository in its clone's directory.
    `echo "origin=$(git remote get-url "$(git remote | grep -x origin || git remote | head -n 1)" | sed -e 's#[/:]*$##' -e 's#\\.git$##' -e 's#.*[/:]##')"`,
    // `owner/name`, for an address that names a host: the last two parts, printed only where
    // the address has that shape, so that nothing else of it is.
    `echo "remote=$(git remote get-url "$(git remote | grep -x origin || git remote | head -n 1)" | sed -nE -e 's#[/:]*$##' -e 's#\\.git$##' -e 's#^([a-zA-Z][a-zA-Z0-9+.-]*://|[^/]*@)[^/]*[/:]([^/]+/)*([^/:@]+/[^/:@]+)$#\\3#p')"`,
    `echo "common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)"`,
    `echo "branch=$(git symbolic-ref --short -q HEAD)"`,
    `echo "head=$(git rev-parse --short -q --verify HEAD)"`,
    `echo "base=$base"`,
    `echo "counts=$counts"`,
    `echo "dirty=$(git status --porcelain | wc -l)"`,
    ...(files
      ? [
          copyIndex,
          `echo "--numstat"; ${against} --numstat "$mb"`,
          `echo "--status"; ${against} --name-status "$mb"`,
          dropIndex,
        ]
      : [
          // The count alone is asked for after every round of tools, so it is taken without
          // staging anything: files that differ from the base, and files git has not seen.
          `echo "changed=$({ git diff --no-renames --name-only "$mb"; git ls-files --others --exclude-standard; } | sort -u | wc -l)"`,
        ]),
    `} 2>/dev/null`,
  ].join("\n");
}

/** The patch against the base, cut after `limit` bytes (one more is printed, to tell it was cut). */
export function diffScript(
  base: string | undefined,
  path: string | undefined,
  limit: number,
  versus: "base" | "head" | "staged" = "base",
) {
  const only = path === undefined ? "" : `-- ${q(path)}`;
  const head = `$(git rev-parse -q --verify HEAD || echo ${EMPTY_TREE})`;
  if (versus === "staged") {
    // The real index, as it stands: what the next commit would take.
    return `{\ngit rev-parse --is-inside-work-tree >/dev/null || exit 0\n${against} ${head} ${only} | head -c ${limit + 1}\n} 2>/dev/null`;
  }
  if (versus === "head") {
    return [
      `{`,
      `git rev-parse --is-inside-work-tree >/dev/null || exit 0`,
      copyIndex,
      `${against} ${head} ${only} | head -c ${limit + 1}`,
      dropIndex,
      `} 2>/dev/null`,
    ].join("\n");
  }
  return [
    `{`,
    `git rev-parse --is-inside-work-tree >/dev/null || exit 0`,
    findBase(base),
    copyIndex,
    `${against} "$mb" ${path === undefined ? "" : `-- ${q(path)}`} | head -c ${limit + 1}`,
    dropIndex,
    `} 2>/dev/null`,
  ].join("\n");
}

/**
 * Prints `exists=`, `binary=` and then, after a `--content` line, a file as it was at `rev`,
 * cut after `limit` bytes. `rev` is a commit, or one of base, head, staged and worktree.
 */
export function fileAtScript(
  base: string | undefined,
  path: string,
  rev: string,
  limit: number,
) {
  const show =
    rev === "worktree"
      ? `cat -- ${q(path)}`
      : rev === "staged"
        ? `git show ${q(`:${path}`)}`
        : rev === "base"
          ? `git show "$mb":${q(path)}`
          : `git show ${q(`${rev === "head" ? "HEAD" : rev}:${path}`)}`;
  return [
    `{`,
    `git rev-parse --is-inside-work-tree >/dev/null || { echo "exists=0"; exit 0; }`,
    findBase(base),
    `tmp=$(mktemp)`,
    `if ${show} > "$tmp"; then echo "exists=1"; else echo "exists=0"; rm -f "$tmp"; exit 0; fi`,
    // As git tells them apart: text has no NUL in its first part.
    `if [ -s "$tmp" ] && ! head -c 8000 "$tmp" | grep -qI .; then echo "binary=1"; else echo "binary=0"; fi`,
    `echo "size=$(wc -c < "$tmp")"`,
    `echo "--content"; head -c ${limit} "$tmp"; rm -f "$tmp"`,
    `} 2>/dev/null`,
  ].join("\n");
}

const STATUS: Record<string, GitFile["status"]> = { A: "added", D: "deleted" };

/** A name as a person reads it: no control characters, and not without end. */
const named = (text: string): string | null =>
  text
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 100)
    .trim() || null;

/**
 * A repository's name, from what `inspectScript` printed of it: the last part of the address
 * it was cloned from, else the directory it is kept in. `common` is git's own directory:
 * `<checkout>/.git` for a clone and for every worktree of it, or the bare repository itself.
 */
export function repositoryName(
  origin: string | null,
  common: string | null,
): string | null {
  const cloned = origin === null ? null : named(origin);
  if (cloned !== null) return cloned;
  if (common === null || !common.startsWith("/")) return null;
  const own = basename(common);
  if (own !== ".git") {
    // A bare repository: `thing.git`. One kept under a dot (`.bare`) is named by what holds it.
    const bare = own.replace(/\.git$/, "");
    if (bare !== "" && !bare.startsWith(".")) return named(bare);
  }
  return named(basename(dirname(common)));
}

export function parseInspection(output: string): {
  state: GitState;
  files: GitFile[];
} {
  const fields = new Map<string, string>();
  const numstat: string[] = [];
  const statuses = new Map<string, GitFile["status"]>();
  let section: "fields" | "numstat" | "status" = "fields";
  for (const line of output.split("\n")) {
    if (line === "--numstat") section = "numstat";
    else if (line === "--status") section = "status";
    else if (line === "") continue;
    else if (section === "numstat") numstat.push(line);
    else if (section === "status") {
      const [letter = "", ...path] = line.split("\t");
      statuses.set(path.join("\t"), STATUS[letter[0] ?? ""] ?? "modified");
    } else {
      const at = line.indexOf("=");
      if (at > 0) fields.set(line.slice(0, at), line.slice(at + 1).trim());
    }
  }
  const files = numstat.map((line): GitFile => {
    const [added = "-", removed = "-", ...rest] = line.split("\t");
    const path = rest.join("\t");
    return {
      path,
      status: statuses.get(path) ?? "modified",
      letter: ({ added: "A", modified: "M", deleted: "D" } as const)[
        statuses.get(path) ?? "modified"
      ],
      added: added === "-" ? null : Number(added),
      removed: removed === "-" ? null : Number(removed),
    };
  });
  const text = (name: string) => fields.get(name) || null;
  // `rev-list --left-right --count base...HEAD` counts the base's side first.
  const [behind = 0, ahead = 0] = (fields.get("counts") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);
  const state: GitState = {
    missing: fields.has("missing"),
    repository: fields.has("missing")
      ? null
      : repositoryName(text("origin"), text("common")),
    remote:
      fields.has("missing") || text("remote") === null
        ? null
        : named(text("remote")!),
    branch: text("branch"),
    base: text("base"),
    head: text("head"),
    ahead,
    behind,
    changed: fields.has("changed")
      ? Number(fields.get("changed"))
      : files.length,
    dirty: Number(fields.get("dirty") ?? 0) > 0,
  };
  return { state, files };
}

/** How taking one worktree off its machine went. Nothing is lost on `kept` or `failed`. */
export type Removal = {
  outcome: "removed" | "kept" | "failed";
  /** Why it was kept or failed; empty when it was removed. */
  reason: string;
  /** Whether its branch is still there: it is, unless it had no commit the base lacks. */
  branchKept: boolean;
  /** What it took on disk, for one removed where that was asked for. */
  bytes?: number;
};

/**
 * Shell that takes a worktree off its machine only where nothing in it would be lost: never
 * with `--force`, never a repository's main checkout, never one with changes that are not
 * committed (files git ignores, such as `node_modules`, are not changes), and never one whose
 * detached HEAD has commits no ref holds, and never one a process is working in. Its branch is deleted only when it has no commit the
 * base lacks. It prints what `parseRemoval` reads, and always exits 0.
 */
export function removeScript(
  worktree: {
    path: string;
    repository?: string | null;
    branch?: string | null;
    base?: string | null;
  },
  measure = false,
): string {
  const { path } = worktree;
  const repository = worktree.repository ?? undefined;
  const branch = worktree.branch ?? undefined;
  const base = worktree.base ?? undefined;
  const say = (outcome: Removal["outcome"], reason: string) =>
    `{ echo "outcome=${outcome}"; echo ${q(`reason=${reason}`)}; exit 0; }`;
  // The repository's folder of worktrees (`~/worktrees/<repo>`) goes with its last one: rmdir
  // takes only a folder that is empty, and only one inside a folder called worktrees.
  const tidy = `[ "$(basename "$(dirname "$(dirname "$p")")")" = worktrees ] && rmdir "$(dirname "$p")" 2>/dev/null`;
  return [
    `p=${q(path)}`,
    `if [ ! -e "$p" ]; then`,
    repository === undefined
      ? `  :`
      : `  git -C ${q(repository)} worktree prune 2>/dev/null`,
    `  ${tidy}`,
    `  echo "outcome=removed"; exit 0`,
    `fi`,
    // A process working in it (a terminal, a server, a command still running) means it is in
    // use. Looked at from outside it: this shell is not in it yet.
    `busy=""`,
    `if [ -r /proc/self/cwd ]; then`,
    `  for d in /proc/[0-9]*; do c=$(readlink "$d/cwd" 2>/dev/null) || continue; case "$c/" in "$p"/*) busy=1; break;; esac; done`,
    `elif command -v lsof >/dev/null 2>&1; then`,
    `  lsof -a -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | while IFS= read -r c; do case "$c/" in "$p"/*) echo busy; break;; esac; done | grep -q busy && busy=1`,
    `fi`,
    `[ -z "$busy" ] || ${say("kept", "in use")}`,
    `cd "$p" 2>/dev/null || ${say("failed", "cannot enter it")}`,
    `git rev-parse --is-inside-work-tree >/dev/null 2>&1 || ${say("kept", "not a git worktree")}`,
    `[ "$(git rev-parse --show-toplevel 2>/dev/null)" = "$(pwd -P)" ] || ${say("kept", "not the top of a worktree")}`,
    `common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)`,
    `own=$(git rev-parse --path-format=absolute --git-dir 2>/dev/null)`,
    `[ -n "$common" ] && [ "$common" != "$own" ] || ${say("kept", "a main checkout")}`,
    `changes=$(git status --porcelain 2>/dev/null) || ${say("failed", "git status failed")}`,
    `[ -z "$changes" ] || ${say("kept", "uncommitted changes")}`,
    `if ! git symbolic-ref -q HEAD >/dev/null; then`,
    `  head=$(git rev-parse -q --verify HEAD)`,
    `  if [ -n "$head" ] && [ -z "$(git for-each-ref --count=1 --contains "$head" refs/heads refs/remotes refs/tags)" ]; then ${say("kept", "commits on no branch")}; fi`,
    `fi`,
    measure ? `echo "kb=$(du -sk . 2>/dev/null | cut -f1)"` : ``,
    `cd "$common" || ${say("failed", "cannot reach its repository")}`,
    // No `--force`: git checks again that nothing is changed, and refuses a locked worktree.
    `out=$(git worktree remove "$p" 2>&1) || { echo "outcome=failed"; printf 'reason=%s\\n' "$(printf '%s' "$out" | tr '\\n' ' ' | cut -c1-300)"; exit 0; }`,
    `git worktree prune 2>/dev/null`,
    branch === undefined || base === undefined
      ? ``
      : `if [ "$(git rev-list --count ${q(`${base}..${branch}`)} 2>/dev/null)" = "0" ] && git branch -D ${q(branch)} >/dev/null 2>&1; then echo "branch=deleted"; fi`,
    tidy,
    `echo "outcome=removed"`,
  ].join("\n");
}

export function parseRemoval(output: string): Removal {
  const fields = new Map<string, string>();
  for (const line of output.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) fields.set(line.slice(0, at), line.slice(at + 1).trim());
  }
  const outcome = fields.get("outcome");
  return {
    outcome: outcome === "removed" || outcome === "kept" ? outcome : "failed",
    reason:
      outcome === undefined
        ? output.trim().slice(-300) || "no answer"
        : outcome === "removed"
          ? ""
          : (fields.get("reason") ?? ""),
    branchKept: fields.get("branch") !== "deleted",
    ...(outcome === "removed" && /^\d+$/.test(fields.get("kb") ?? "")
      ? { bytes: Number(fields.get("kb")) * 1024 }
      : {}),
  };
}

/** What `surveyScript` says of one worktree. */
export type Survey = {
  path: string;
  missing: boolean;
  repository: string | null;
  branch: string | null;
  dirty: number;
  ahead: number | null;
  size: number | null;
  /** Seconds since the epoch: its last commit, and the last change to its index. */
  lastActivity: number | null;
  inUse: boolean;
};

/**
 * Shell that looks at the worktrees given, on one machine. Read only. It prints a block per
 * worktree, which `parseSurvey` reads.
 */
export function surveyScript(
  given: readonly { path: string; base?: string | null }[],
  options: { sizes: boolean },
): string {
  const lines = given.map(
    ({ path, base }) => `printf '%s\\t%s\\n' ${q(path)} ${q(base ?? "")}`,
  );
  return [
    `cwds=""`,
    `if [ -r /proc/self/cwd ]; then cwds=$(for d in /proc/[0-9]*; do readlink "$d/cwd" 2>/dev/null; done)`,
    `elif command -v lsof >/dev/null 2>&1; then cwds=$(lsof -a -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'); fi`,
    `stamp() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }`,
    `look() {`,
    `  echo "@@$1"`,
    `  if printf '%s\n' "$cwds" | awk -v p="$1/" 'index($0 "/", p) == 1 { f = 1 } END { exit !f }'; then echo "busy=1"; fi`,
    `  cd "$1" 2>/dev/null && git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo "missing=1"; return; }`,
    `  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)`,
    `  case "$common" in */.git) echo "repository=\${common%/.git}" ;; *) echo "repository=$common" ;; esac`,
    `  echo "branch=$(git symbolic-ref --short -q HEAD)"`,
    `  echo "dirty=$(git status --porcelain 2>/dev/null | wc -l | tr -d ' ')"`,
    `  b=$2; [ -n "$b" ] || b=$(git symbolic-ref --short -q refs/remotes/origin/HEAD)`,
    `  [ -n "$b" ] && echo "ahead=$(git rev-list --count "$b..HEAD" 2>/dev/null)"`,
    `  echo "commit=$(git log -1 --format=%ct 2>/dev/null)"`,
    `  echo "index=$(stamp "$(git rev-parse --path-format=absolute --git-dir)/index")"`,
    options.sizes ? `  echo "kb=$(du -sk . 2>/dev/null | cut -f1)"` : ``,
    `}`,
    `{`,
    ...lines,
    `} | awk -F '\t' '!seen[$1]++' | while IFS=$(printf '\t') read -r p b; do (look "$p" "$b"); done`,
  ].join("\n");
}

export function parseSurvey(output: string): Survey[] {
  const found: Survey[] = [];
  let fields = new Map<string, string>();
  let path: string | null = null;
  const finish = () => {
    if (path === null) return;
    const number = (name: string) => {
      const text = fields.get(name) ?? "";
      return /^\d+$/.test(text) ? Number(text) : null;
    };
    const times = [number("commit"), number("index")].filter(
      (one): one is number => one !== null,
    );
    found.push({
      path,
      missing: fields.has("missing"),
      repository: fields.get("repository") || null,
      branch: fields.get("branch") || null,
      dirty: number("dirty") ?? 0,
      ahead: number("ahead"),
      size: number("kb") === null ? null : number("kb")! * 1024,
      lastActivity: times.length === 0 ? null : Math.max(...times),
      inUse: fields.has("busy"),
    });
  };
  for (const line of output.split("\n")) {
    if (line.startsWith("@@")) {
      finish();
      path = line.slice(2);
      fields = new Map();
      continue;
    }
    const at = line.indexOf("=");
    if (at > 0) fields.set(line.slice(0, at), line.slice(at + 1).trim());
  }
  finish();
  return found;
}
