import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { execPortableFile, hostToolchain } from "@bb/process-utils";
import { toOptionalString } from "@bb/config/strings";
import { z } from "zod";
import type {
  AppUpdateBlockReason,
  SourceAppRevision,
  SourceUpdateCheck,
} from "@bb/config/app-update";
import { runCheckedCommand, type RunCommand } from "./run-command.js";

const SOURCE_BRANCH = "main";
const SOURCE_REMOTE = "origin";
const UPSTREAM_REF = `${SOURCE_REMOTE}/${SOURCE_BRANCH}`;
const FETCH_TIMEOUT_MS = 2 * 60 * 1000;
const INCOMING_SUBJECT_LIMIT = 20;
const BB_APP_PACKAGE_JSON_PATH = "packages/bb-app/package.json";

const packageJsonSchema = z
  .object({ version: z.string().min(1) })
  .passthrough();

interface SourceGitArgs {
  repoRoot: string;
  runner: RunCommand;
  signal?: AbortSignal;
}

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
    GIT_TERMINAL_PROMPT: "0",
  };
}

async function git(
  args: SourceGitArgs,
  gitArgs: string[],
  timeoutMs?: number,
): Promise<string> {
  args.signal?.throwIfAborted();
  const result = await runCheckedCommand(
    args.runner,
    `git ${gitArgs[0] ?? ""}`,
    {
      args: gitArgs,
      command: "git",
      cwd: args.repoRoot,
      env: gitEnv(),
      ...(args.signal === undefined ? {} : { signal: args.signal }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    },
  );
  return result.stdout.trim();
}

async function tryGit(
  args: SourceGitArgs,
  gitArgs: string[],
): Promise<string | null> {
  args.signal?.throwIfAborted();
  const result = await args.runner({
    args: gitArgs,
    command: "git",
    cwd: args.repoRoot,
    env: gitEnv(),
    ...(args.signal === undefined ? {} : { signal: args.signal }),
  });
  return result.code === 0 ? result.stdout.trim() : null;
}

async function readSourceFileAt(
  args: SourceGitArgs & { commit: string; path: string },
): Promise<string | null> {
  return tryGit(args, ["show", `${args.commit}:${args.path}`]);
}

async function readVersionAt(
  args: SourceGitArgs & { commit: string },
): Promise<string> {
  const raw = await readSourceFileAt({
    ...args,
    path: BB_APP_PACKAGE_JSON_PATH,
  });
  if (raw === null) return "unknown";
  try {
    const parsed = packageJsonSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.version : "unknown";
  } catch {
    return "unknown";
  }
}

export async function readSourceRevision(
  args: SourceGitArgs,
): Promise<SourceAppRevision> {
  const commit = await git(args, ["rev-parse", "HEAD"]);
  return {
    commit,
    kind: "source",
    version: await readVersionAt({ ...args, commit }),
  };
}

function blocked(reason: AppUpdateBlockReason, message: string) {
  return { message, reason };
}

async function readLocalBlock(
  args: SourceGitArgs,
): Promise<SourceUpdateCheck["blocked"]> {
  const branch = await tryGit(args, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "HEAD",
  ]);
  if (branch === null) {
    return blocked(
      "detached-head",
      `The checkout is on a detached HEAD. Check out ${SOURCE_BRANCH} to update from the app.`,
    );
  }
  if (branch !== SOURCE_BRANCH) {
    return blocked(
      "not-on-main",
      `The checkout is on ${branch}. Only ${SOURCE_BRANCH} can be updated from the app.`,
    );
  }
  const status = await git(args, [
    "status",
    "--porcelain",
    "--untracked-files=no",
  ]);
  if (status !== "") {
    return blocked(
      "uncommitted-changes",
      "The working tree has uncommitted changes. Commit or stash them to update from the app.",
    );
  }
  return null;
}

export async function inspectSourceCheckout(
  args: SourceGitArgs & { fetch: boolean; running: string },
): Promise<SourceUpdateCheck> {
  const current = await readSourceRevision(args);
  const localBlock = await readLocalBlock(args);
  if (args.fetch && localBlock?.reason !== "detached-head") {
    args.signal?.throwIfAborted();
    const fetchResult = await args.runner({
      args: ["fetch", "--quiet", SOURCE_REMOTE, SOURCE_BRANCH],
      command: "git",
      cwd: args.repoRoot,
      env: gitEnv(),
      ...(args.signal === undefined ? {} : { signal: args.signal }),
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    if (fetchResult.code !== 0) {
      return {
        blocked: blocked(
          "fetch-failed",
          `Could not fetch ${UPSTREAM_REF}: ${fetchResult.outputTail.at(-1) ?? "git fetch failed"}`,
        ),
        current,
        incoming: null,
      };
    }
  }

  const upstream = await tryGit(args, [
    "rev-parse",
    "--verify",
    "--quiet",
    UPSTREAM_REF,
  ]);
  if (upstream === null) {
    return { blocked: localBlock, current, incoming: null };
  }
  const ahead = Number(
    await git(args, ["rev-list", "--count", `${UPSTREAM_REF}..HEAD`]),
  );
  const behind = Number(
    await git(args, [
      "rev-list",
      "--count",
      `${args.running}..${UPSTREAM_REF}`,
    ]),
  );
  if (!Number.isInteger(behind) || behind === 0) {
    return { blocked: localBlock, current, incoming: null };
  }
  const incomingCommitTimes = (
    await git(args, ["log", "--format=%ct", `${args.running}..${UPSTREAM_REF}`])
  )
    .split("\n")
    .map(Number)
    .filter(Number.isInteger);
  const subjects = (
    await git(args, [
      "log",
      "--format=%s",
      `-n${String(INCOMING_SUBJECT_LIMIT)}`,
      `${args.running}..${UPSTREAM_REF}`,
    ])
  )
    .split("\n")
    .filter((line) => line.trim() !== "");
  return {
    blocked:
      localBlock ??
      (Number.isInteger(ahead) && ahead > 0
        ? blocked(
            "diverged",
            `Local ${SOURCE_BRANCH} has ${String(ahead)} commit${ahead === 1 ? "" : "s"} that ${UPSTREAM_REF} does not. Push or reset them to update from the app.`,
          )
        : null),
    current,
    incoming: {
      behindSince: new Date(
        Math.min(...incomingCommitTimes) * 1000,
      ).toISOString(),
      commit: upstream,
      commitCount: behind,
      subjects,
      version: await readVersionAt({ ...args, commit: upstream }),
    },
  };
}

export function resolveSourcePackageManager(repoRoot: string) {
  const env = hostToolchain.environment(process.env);
  delete env.NODE_ENV;
  if (process.platform === "win32") {
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === "NODE_ENV") delete env[key];
      if (key !== "npm_execpath" && key.toLowerCase() === "npm_execpath") {
        env.npm_execpath ??= env[key];
        delete env[key];
      }
    }
  }
  if (env.PATH) {
    env.PATH = env.PATH.split(delimiter)
      .map((entry) => {
        const dir =
          process.platform === "win32"
            ? entry.replace(/^"(.*)"$/u, "$1")
            : entry;
        return isAbsolute(dir) ? dir : resolve(repoRoot, dir);
      })
      .join(delimiter);
  }
  const execPath = toOptionalString(env.npm_execpath);
  const pnpm = execPath?.toLowerCase().includes("pnpm") ? execPath : "pnpm";
  const script = /\.[cm]?js$/iu.test(pnpm);
  const file = script
    ? resolve(repoRoot, pnpm)
    : hostToolchain.resolve(pnpm, { cwd: repoRoot, env });
  if (file === null) throw new Error(`Could not find ${pnpm} on PATH.`);
  if (execPath === pnpm) env.npm_execpath = file;
  return script
    ? { args: [file], command: process.execPath, env }
    : { args: [], command: file, env };
}

const manifestSchema = z.object({ packageManager: z.string().optional() });

async function readPackageManager(args: SourceGitArgs, commit: string) {
  const raw = await git(args, ["show", `${commit}:package.json`]);
  return manifestSchema.parse(JSON.parse(raw)).packageManager;
}

export async function checkSourcePackageManager(
  args: SourceGitArgs & { from: string; to: string },
): Promise<void> {
  const pin = await readPackageManager(args, args.to);
  if (
    pin === undefined ||
    pin === (await readPackageManager(args, args.from))
  ) {
    return;
  }

  const version =
    /^pnpm@(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\+sha\d+\.[a-f\d]+)?$/u.exec(
      pin,
    )?.[1];
  if (version === undefined) {
    throw new Error(
      "Cannot verify the new package manager. Update this checkout manually.",
    );
  }

  const cwd = await mkdtemp(join(tmpdir(), "bb-pnpm-check-"));
  try {
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ packageManager: pin }),
    );
    const manager = resolveSourcePackageManager(args.repoRoot);
    const { stdout } = await execPortableFile(
      manager.command,
      [...manager.args, "--version"],
      {
        cwd,
        env: manager.env,
        maxBuffer: 64 * 1024,
        timeout: 60_000,
        signal: args.signal,
      },
    );
    if (stdout.trim() !== version) {
      throw new Error("The launcher did not switch to the requested version.");
    }
  } catch (error) {
    throw new Error(
      `This update requires ${pin}. Install it and restart bb before retrying. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function fastForwardSource(
  args: SourceGitArgs & { to: string },
): Promise<void> {
  const block = await readLocalBlock(args);
  if (block !== null) {
    throw new Error(block.message);
  }
  const head = await git(args, ["rev-parse", "HEAD"]);
  if (
    (await tryGit(args, ["merge-base", "--is-ancestor", head, args.to])) ===
    null
  ) {
    throw new Error(
      `The checkout moved to ${head.slice(0, 12)}, which ${args.to.slice(0, 12)} does not contain.`,
    );
  }
  await git(args, ["merge", "--ff-only", "--quiet", args.to]);
}
