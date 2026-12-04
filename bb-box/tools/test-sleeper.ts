/** A real long-running child for removal tests. Observe and stop only the PID *this* test
 * launched; two concurrent worktrees have identical command lines but different files. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
export function testSleeper(seconds: number) {
  const folder = mkdtempSync(join(tmpdir(), "bb-owned-sleeper-"));
  const file = join(folder, "pid");
  const ownPid = () => {
    try {
      const pid = Number(readFileSync(file, "utf8").trim());
      if (
        Number.isInteger(pid) &&
        pid > 1 &&
        readFileSync(`/proc/${pid}/cmdline`, "utf8") === `sleep\0${seconds}\0`
      )
        return pid;
    } catch {
      /* The command has not started, or has already ended. */
    }
    return undefined;
  };
  return {
    command: `echo $$ > '${file.replaceAll("'", "'\\''")}'; exec sleep ${seconds}`,
    alive: () => ownPid() !== undefined,
    cleanUp() {
      const pid = ownPid();
      if (pid !== undefined) {
        try {
          process.kill(pid, "SIGKILL");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
        }
      }
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
