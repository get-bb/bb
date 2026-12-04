/**
 * Where the Do Code app is, and which process is its backend: kept apart from helpers.ts so that
 * the web app's frame test (do-code/apps/web/test/frame/join.test.ts) can use them too.
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Running } from "../../../platform/test/platform.ts";

export const doCodeApp = fileURLToPath(new URL("..", import.meta.url));

/**
 * The process id of the Do Code backend a platform started: the one process below the
 * platform's own that runs in the app's folder and has no children of its own. Read from /proc,
 * so Linux only.
 */
export const backendPid = (platform: Pick<Running, "child">): number => {
  const folder = realpathSync(doCodeApp);
  const childrenOf = (pid: number) =>
    readdirSync(`/proc/${pid}/task`).flatMap((task) =>
      readFileSync(`/proc/${pid}/task/${task}/children`, "utf8")
        .split(" ")
        .filter((child) => child !== "")
        .map(Number),
    );
  const below: number[] = [];
  const walk = (pid: number) => {
    for (const child of childrenOf(pid)) {
      below.push(child);
      walk(child);
    }
  };
  walk(platform.child.pid!);
  const found = below.filter((pid) => {
    try {
      return (
        realpathSync(`/proc/${pid}/cwd`) === folder &&
        childrenOf(pid).length === 0
      );
    } catch {
      return false;
    }
  });
  if (found.length !== 1)
    throw new Error(`Expected one backend process, found ${found.length}.`);
  return found[0]!;
};
