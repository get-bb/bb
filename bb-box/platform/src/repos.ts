/**
 * The git repositories of apps (docs/installing-apps.md, step 2, piece 11): one bare repository
 * for each app that was pushed, at `<data>/git/<id>.git`, private to the platform's user. Plain
 * functions over the machine's own `git`, shared by the door (git.ts) and the installer
 * (installs.ts, which installs the tip of `main` again and deletes a repository with the data).
 *
 * Every `git` run here gets an environment of its own making: none of the platform's `GIT_*`
 * variables (a platform started from a git hook would hand on that repository's), no system or
 * personal configuration (a person's `core.hooksPath` would replace the platform's hooks), and
 * `HOME` the folder of repositories, which holds no configuration.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

/** The oldest git whose hooks are given the pushed objects before they are accepted. */
export const leastGit = "2.11";

/** The folder of repositories. */
export const reposDir = (dataDir: string) => join(dataDir, "git");

/** One app's repository. `id` must be an id an app may have. */
export const repoDir = (dataDir: string, id: string) =>
  join(reposDir(dataDir), `${id}.git`);

/** The environment every `git` run by the platform gets, with `more`. */
export const gitEnv = (
  dataDir: string,
  more: Record<string, string> = {},
): NodeJS.ProcessEnv => ({
  PATH: process.env["PATH"] ?? "/usr/bin:/bin",
  HOME: reposDir(dataDir),
  LANG: "C",
  LC_ALL: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  ...more,
});

/**
 * The machine's git, if it has one the door can use: its version, and that `git http-backend`
 * is there. Undefined when there is none, or one older than `leastGit`.
 */
export const usableGit = (): string | undefined => {
  const version = spawnSync("git", ["--version"], {
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
  });
  const found = /git version (\d+)\.(\d+)/.exec(version.stdout ?? "");
  if (version.status !== 0 || found === null) return undefined;
  const [major, minor] = [Number(found[1]), Number(found[2])];
  const [leastMajor, leastMinor] = leastGit.split(".").map(Number) as [
    number,
    number,
  ];
  if (major < leastMajor || (major === leastMajor && minor < leastMinor))
    return undefined;
  const execPath = spawnSync("git", ["--exec-path"], {
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
  }).stdout?.trim();
  if (
    execPath === undefined ||
    execPath === "" ||
    !existsSync(join(execPath, "git-http-backend"))
  )
    return undefined;
  return `${major}.${minor}`;
};

/** Runs git in a repository and answers what it printed, or undefined if it failed. */
export const gitIn = (
  dataDir: string,
  repo: string,
  args: ReadonlyArray<string>,
  more: Record<string, string> = {},
) => {
  const ran = spawnSync("git", ["--git-dir", repo, ...args], {
    encoding: "utf8",
    env: gitEnv(dataDir, more),
  });
  return ran.status === 0 ? ran.stdout : undefined;
};

/** The commit `main` points at, or undefined (no repository, or no `main` yet). */
export const mainTip = (dataDir: string, id: string) => {
  const repo = repoDir(dataDir, id);
  if (!existsSync(repo)) return undefined;
  const tip = gitIn(dataDir, repo, [
    "rev-parse",
    "--verify",
    "--quiet",
    "refs/heads/main^{commit}",
  ])?.trim();
  return tip === undefined || tip === "" ? undefined : tip;
};

/** Whether the repository holds any branch or tag. */
export const hasRefs = (dataDir: string, repo: string) =>
  (gitIn(dataDir, repo, ["for-each-ref", "--count=1"])?.trim() ?? "") !== "";

/** Makes an app's repository: bare, with `main` its first branch. */
export const makeRepo = (dataDir: string, id: string) => {
  const repo = repoDir(dataDir, id);
  const made = spawnSync("git", ["init", "--quiet", "--bare", repo], {
    encoding: "utf8",
    env: gitEnv(dataDir),
  });
  if (made.status !== 0)
    throw new Error(`git init failed: ${made.stderr.trim()}`);
  // `git init --initial-branch` is newer than the git this needs.
  gitIn(dataDir, repo, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  return repo;
};

/** Deletes an app's repository, if it has one. */
export const deleteRepo = (dataDir: string, id: string) =>
  rmSync(repoDir(dataDir, id), { recursive: true, force: true });

/**
 * A commit's files, as a `.tgz` read as git writes it (`git archive`), for the installer: the
 * same archive an upload of the same files would be. `objects` is where a push's objects are
 * until it is accepted (the variables git gives its pre-receive hook). If git fails, the stream
 * ends with an error that says what it printed.
 */
export async function* commitArchive(
  dataDir: string,
  repo: string,
  commit: string,
  objects: Record<string, string> = {},
): AsyncGenerator<Uint8Array> {
  const child = spawn(
    "git",
    ["--git-dir", repo, "archive", "--format=tar.gz", commit],
    { env: gitEnv(dataDir, objects), stdio: ["ignore", "pipe", "pipe"] },
  );
  let said = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text: string) => {
    if (said.length < 4000) said += text;
  });
  const ended = new Promise<number | null>((resolve) =>
    child.once("close", (code) => resolve(code)),
  );
  child.once("error", (error) => {
    said += error.message;
  });
  try {
    for await (const chunk of child.stdout) yield chunk as Uint8Array;
    const code = await ended;
    if (code !== 0)
      throw new Error(
        `git could not read commit ${commit.slice(0, 7)}: ${said.trim() || `it exited with ${code}`}`,
      );
  } finally {
    if (child.exitCode === null) child.kill();
  }
}
