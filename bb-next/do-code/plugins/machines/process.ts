import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Boot, ProvisionedConnector } from "./connector.ts";
import { LINKED_SANDBOX } from "./providers.ts";

const STOP_WAIT_MS = 3_000;

export type ProcessConnectorOptions = {
  /** Where the sandboxes' directories are made. */
  root: string;
  /** The daemon to run, as a file. Left out, it is the one the deployment hands out. */
  daemonPath?: string;
  /** Whether the deployment's owner named this connector: it is offered only then. */
  named: boolean;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A sandbox this process started: its daemon while that lives, and the directory it is in. */
type Started = { pid: number | undefined; home: string };

/**
 * The sandboxes this process started and has not stopped, by the connector's root. It is kept
 * here and not in a connector because a deployment has one connector in each of its realms,
 * and all of them have the same sandboxes.
 */
const started = new Map<string, Map<string, Started>>();

/** Every process there is: its parent and its process group. Empty where `ps` cannot be run. */
function processTable(): Map<number, { parent: number; group: number }> {
  const table = new Map<number, { parent: number; group: number }>();
  try {
    const listed = execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of listed.split("\n")) {
      const [pid, parent, group] = line.trim().split(/\s+/).map(Number);
      if (Number.isInteger(pid) && Number.isInteger(parent) && Number.isInteger(group)) {
        table.set(pid!, { parent: parent!, group: group! });
      }
    }
  } catch {
    // No `ps` here: only the daemon's own group is known.
  }
  return table;
}

/**
 * Whether a process was started with `home` as its home, as everything in a sandbox is.
 * Undefined where a process's environment cannot be read: not ours, gone, or no /proc.
 */
function homedIn(pid: number, home: string): boolean | undefined {
  try {
    return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`HOME=${home}`);
  } catch {
    return undefined;
  }
}

/** What is signalled to end a sandbox: whole process groups, and processes that are in none of them. */
type Processes = { groups: Set<number>; pids: Set<number> };

/**
 * The processes of a sandbox. The daemon's own group is not all of them: it runs every command
 * in a group of that command's own, so what it started is found by descent from it, and what
 * outlived the command that started it by the home it was given (where the system lets a
 * process's environment be read).
 */
function processesOf(pid: number | undefined, home: string): Processes {
  const table = processTable();
  const members = new Set<number>();
  if (pid !== undefined) {
    members.add(pid);
    const children = new Map<number, number[]>();
    for (const [child, { parent }] of table) {
      children.set(parent, [...(children.get(parent) ?? []), child]);
    }
    const queue = [pid];
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      for (const child of children.get(at) ?? []) {
        if (members.has(child)) continue;
        members.add(child);
        queue.push(child);
      }
    }
  }
  for (const candidate of table.keys()) {
    if (!members.has(candidate) && homedIn(candidate, home) === true) members.add(candidate);
  }
  members.delete(process.pid);
  // Never the group this server is in, whatever is found in it.
  const own = table.get(process.pid)?.group;
  const found: Processes = { groups: new Set(), pids: new Set() };
  for (const member of members) {
    // The daemon is started as the leader of its group, whether or not `ps` could say so.
    const group = table.get(member)?.group ?? (member === pid ? pid : undefined);
    if (group !== undefined && group > 1 && group !== own) found.groups.add(group);
    else found.pids.add(member);
  }
  return found;
}

function signal(to: Processes, name: NodeJS.Signals): void {
  for (const target of [...[...to.groups].map((group) => -group), ...to.pids]) {
    try {
      process.kill(target, name);
    } catch {
      // Already gone.
    }
  }
}

const remaining = (of: Processes): boolean =>
  [...of.groups].some((group) => alive(-group)) || [...of.pids].some(alive);

/** Wait until every one of them is gone, for at most `ms`. Resolves with whether they are. */
async function gone(of: Processes, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (remaining(of)) {
    if (Date.now() >= until) return false;
    await sleep(25);
  }
  return true;
}

/**
 * End a sandbox's daemon and everything it started: asked to stop, then killed if still there
 * after a short grace. Resolves when they are gone. The directory stays.
 */
async function halt(root: string, externalId: string, daemon: number | undefined): Promise<void> {
  const home = join(root, externalId);
  let found = processesOf(daemon, home);
  if (found.groups.size + found.pids.size > 0) {
    signal(found, "SIGTERM");
    if (!(await gone(found, STOP_WAIT_MS))) {
      // With whatever was started in the meantime.
      const now = processesOf(daemon !== undefined && alive(daemon) ? daemon : undefined, home);
      found = {
        groups: new Set([...found.groups, ...now.groups]),
        pids: new Set([...found.pids, ...now.pids]),
      };
      signal(found, "SIGKILL");
      await gone(found, STOP_WAIT_MS);
    }
  }
  const mine = started.get(root);
  mine?.delete(externalId);
  if (mine?.size === 0) started.delete(root);
  rmSync(join(root, `${externalId}.pid`), { force: true });
}

/**
 * Stop every sandbox this process started under `root`: for a deployment that is closing, whose
 * daemons would otherwise outlive it with nothing to dial.
 */
export async function stopProcessSandboxes(root: string): Promise<void> {
  await Promise.all(
    [...(started.get(root) ?? [])].map(([externalId, { pid }]) => halt(root, externalId, pid)),
  );
}

let watchingExit = false;
/**
 * A process that ends without closing its deployment (a crash, a second signal) still takes its
 * sandboxes with it. There is no waiting on the way out, so they are killed outright.
 */
function killAtExit(): void {
  if (watchingExit) return;
  watchingExit = true;
  process.on("exit", () => {
    for (const sandboxes of started.values()) {
      for (const { pid, home } of sandboxes.values()) signal(processesOf(pid, home), "SIGKILL");
    }
  });
}

/**
 * A sandbox that is a directory on this server and a daemon run in it as a child process. It
 * is the whole link path with no provider: the daemon dials in and enrolls exactly as it would
 * from a container somewhere. It isolates nothing. The daemon's home is the directory, and
 * that is all that keeps it there.
 */
export function processConnector(options: ProcessConnectorOptions): ProvisionedConnector {
  const { root } = options;
  const dirOf = (externalId: string) => join(root, externalId);
  const pidFile = (externalId: string) => join(root, `${externalId}.pid`);
  const check = (externalId: string) => {
    if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(externalId)) throw new Error("No such sandbox");
  };

  /** The daemon as a file to run: the one named, else the deployment's own, written out once. */
  const daemon = async (): Promise<string> => {
    if (options.daemonPath !== undefined) return options.daemonPath;
    const path = join(root, "daemon.cjs");
    let built: { DAEMON_BUNDLE: string };
    try {
      // @ts-ignore The file is generated by the daemon's build, which a checkout may not have run.
      built = await import("@do-code/server/daemon-bundle");
    } catch {
      throw new Error(
        "The daemon has not been built. Run `pnpm --filter @do-code/daemon build`, or set DOCODE_DAEMON_PATH.",
      );
    }
    mkdirSync(root, { recursive: true });
    writeFileSync(path, built.DAEMON_BUNDLE, { mode: 0o755 });
    return path;
  };

  const pidOf = (externalId: string): number | undefined => {
    try {
      const pid = Number(readFileSync(pidFile(externalId), "utf8").trim());
      return Number.isInteger(pid) && pid > 1 && alive(pid) ? pid : undefined;
    } catch {
      return undefined;
    }
  };

  const run = async (externalId: string, boot: Boot) => {
    const home = dirOf(externalId);
    const script = await daemon();
    const log = openSync(join(root, `${externalId}.log`), "a");
    try {
      const child = spawn(process.execPath, [script], {
        cwd: home,
        // Nothing of the server's own environment: its keys are not the sandbox's to read.
        env: {
          PATH: process.env.PATH ?? "",
          ...(process.env.LANG === undefined ? {} : { LANG: process.env.LANG }),
          ...boot.env,
          HOME: home,
        },
        // Its own process group, so that what it started is stopped with it.
        detached: true,
        stdio: ["ignore", log, log],
      });
      if (child.pid === undefined) throw new Error("The daemon could not be started");
      writeFileSync(pidFile(externalId), String(child.pid));
      const entry: Started = { pid: child.pid, home };
      if (!started.has(root)) started.set(root, new Map());
      started.get(root)!.set(externalId, entry);
      killAtExit();
      // Its number may be another process's once it has ended. What it started is still
      // looked for when the sandbox is stopped.
      child.on("exit", () => (entry.pid = undefined));
      child.unref();
    } finally {
      closeSync(log);
    }
  };

  /** The daemon this process started for it, else the one whose number was left in a file. */
  const stopSandbox = (externalId: string) => {
    const mine = started.get(root)?.get(externalId);
    if (mine !== undefined) return halt(root, externalId, mine.pid);
    // A number in a file may be another process's by now, where that can be told.
    const left = pidOf(externalId);
    const theirs = left !== undefined && homedIn(left, dirOf(externalId)) === false;
    return halt(root, externalId, theirs ? undefined : left);
  };

  let made = 0;
  return {
    id: "process",
    label: "Sandbox on this server",
    description:
      "A directory on the computer the server runs on, with a daemon of its own. It has whatever is installed there. It isolates nothing: what runs in it can reach the rest of the server.",
    traits: LINKED_SANDBOX,
    // Offered only where its owner asks for it: it isolates nothing.
    lacks: () =>
      options.named
        ? undefined
        : "is offered only when DOCODE_SANDBOX or DOCODE_SANDBOX_KINDS names it",
    async create(spec) {
      const slug = spec.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      const externalId = `${slug || "sandbox"}-${Date.now().toString(36)}${(made++).toString(36)}`;
      mkdirSync(dirOf(externalId), { recursive: true });
      try {
        await run(externalId, spec.boot);
      } catch (error) {
        rmSync(dirOf(externalId), { recursive: true, force: true });
        throw error;
      }
      return { externalId };
    },
    async start(externalId, boot) {
      check(externalId);
      if (!existsSync(dirOf(externalId))) throw new Error("This sandbox's directory is gone");
      // One left running holds the token before this one, which no longer admits it.
      await stopSandbox(externalId);
      await run(externalId, boot);
    },
    async stop(externalId) {
      check(externalId);
      await stopSandbox(externalId);
    },
    async destroy(externalId) {
      check(externalId);
      await stopSandbox(externalId);
      rmSync(dirOf(externalId), { recursive: true, force: true });
      rmSync(join(root, `${externalId}.log`), { force: true });
    },
    async status(externalId) {
      check(externalId);
      if (!existsSync(dirOf(externalId))) return "missing";
      return pidOf(externalId) === undefined ? "stopped" : "running";
    },
  };
}
