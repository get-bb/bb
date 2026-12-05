import { spawn } from "node:child_process";
import * as os from "node:os";

const MARK = "__BB_BOX_PATH__";
/** How long its owner's shell has to start and say. Some read a great deal on the way. */
const SHELL_TIMEOUT_MS = 5_000;
/** More than any PATH, and little enough for a shell that will not stop printing. */
const PRINTED_CAP = 1_000_000;

/** The PATH out of what a shell printed between two marks, whatever else it printed. */
export function pathBetweenMarks(printed: string): string | undefined {
  const found = new RegExp(`${MARK}(.*?)${MARK}`, "s")
    .exec(printed)?.[1]
    ?.trim();
  return found === undefined || found === "" ? undefined : found;
}

/** The shell an account's terminals start: the one the environment names, else the account's. */
function shellOf(env: NodeJS.ProcessEnv): string {
  if (env.SHELL !== undefined && env.SHELL !== "") return env.SHELL;
  try {
    return os.userInfo().shell || "/bin/sh";
  } catch {
    // An account with no entry of its own, as in some containers.
    return "/bin/sh";
  }
}

/**
 * The PATH its owner has in a terminal. A program started as a service, from a dock or at
 * sign-in is given a bare one, without Homebrew, a version manager or `~/.local/bin`, and what
 * an agent runs there inherits it: it would not find the programs its owner uses. Windows
 * gives every program the same PATH, so there is nothing to find out.
 *
 * Resolves with nothing where the shell does not say in time, and never rejects.
 */
export function loginPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  timeoutMs = SHELL_TIMEOUT_MS,
): Promise<string | undefined> {
  if (platform === "win32") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let printed = "";
    let said = false;
    const say = () => {
      if (said) return;
      said = true;
      clearTimeout(timer);
      resolve(pathBetweenMarks(printed));
    };
    // A login shell that is also interactive reads everything a terminal would. What it
    // prints on the way is why the PATH is between marks, and `printf` with the PATH as an
    // argument of its own is said the same way by every shell. It runs in a session of its
    // own, with no terminal: an interactive shell takes the terminal it finds, and would leave
    // a daemon started from one unable to hear its owner's Ctrl-C.
    const child = spawn(
      shellOf(env),
      ["-ilc", `printf '%s%s%s\\n' '${MARK}' "$PATH" '${MARK}'`],
      {
        env,
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const timer = setTimeout(() => {
      try {
        // The shell and whatever it started. An interactive shell does not heed a polite stop.
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
      say();
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (printed.length < PRINTED_CAP) printed += chunk;
    });
    child.on("error", say);
    child.on("close", say);
  });
}

/**
 * Two PATHs as one: the directories of the first in their order, then those only the second
 * has. Nothing either names is lost, and what the first finds, it still finds first.
 */
export function joinedPath(first: string, then: string | undefined): string {
  const seen = new Set<string>();
  const joined: string[] = [];
  for (const directory of [...first.split(":"), ...(then ?? "").split(":")]) {
    if (directory === "" || seen.has(directory)) continue;
    seen.add(directory);
    joined.push(directory);
  }
  return joined.join(":");
}
