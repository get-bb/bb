import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeDaemonIO } from "../src/node-io.ts";

const open = (shell?: string) => {
  const home = mkdtempSync(join(tmpdir(), "docode-commands-"));
  const io = nodeDaemonIO({
    home,
    dir: join(home, ".bb-box/daemon/here"),
    audit: () => {},
    ...(shell === undefined ? {} : { shell }),
  });
  return { home, io, jobs: io.jobs!("agent") };
};
const exec = (
  io: ReturnType<typeof open>["io"],
  command: string,
  cwd?: string,
) =>
  io.exec(command, {
    timeoutMs: 10_000,
    env: {},
    ...(cwd === undefined ? {} : { cwd }),
  });

/** A command that kills every process whose arguments hold its own text, then says it lived. */
const selfKill = () =>
  `pkill -f "docode-self-kill-${crypto.randomUUID()}"; echo "survived $?"`;

describe("a command the daemon runs", () => {
  it("is not in its shell's arguments, so `pkill -f` in it does not kill that shell", async () => {
    for (const shell of [undefined, "sh"]) {
      const { io } = open(shell);
      expect(await exec(io, selfKill())).toEqual({
        stdout: "survived 1\n",
        stderr: "",
        exitCode: 0,
      });
    }
  });

  it("runs as `bash -c` ran it: its directory, variables, exit code and messages", async () => {
    const { io, home } = open();
    expect(
      await io.exec('echo "$0 $# $GREETING $PWD"; echo err >&2; exit 3', {
        timeoutMs: 10_000,
        env: { GREETING: "hi" },
      }),
    ).toEqual({ stdout: `bash 0 hi ${home}\n`, stderr: "err\n", exitCode: 3 });
    const broken = await exec(io, "echo a\nif");
    expect(broken.stdout).toBe("a\n");
    expect(broken.stderr).toContain("line 3: syntax error");
    expect(broken.exitCode).toBe(2);
  });

  it("says that its working directory does not exist, rather than that the shell does not", async () => {
    const { io, home } = open();
    expect(await exec(io, "echo hi", "deleted-worktree")).toEqual({
      stdout: "",
      stderr: `The working directory ${home}/deleted-worktree does not exist.`,
      exitCode: 1,
    });
  });
});

describe("a job the daemon runs", () => {
  it("is not in its shell's arguments, so `pkill -f` in it does not kill that shell", async () => {
    const { jobs } = open();
    const done = await jobs.start(
      { id: "a", command: `${selfKill()}\necho "it's done"`, lifeMs: 60_000 },
      { waitMs: 10_000 },
    );
    expect(done).toMatchObject({
      state: "exited",
      exitCode: 0,
      output: "survived 1\nit's done\n",
    });
  });

  it("says that its working directory does not exist, rather than that the shell does not", async () => {
    const { jobs, home } = open();
    const done = await jobs.start(
      { id: "a", command: "echo hi", cwd: "deleted-worktree", lifeMs: 60_000 },
      { waitMs: 10_000 },
    );
    expect(done).toMatchObject({
      state: "exited",
      exitCode: 127,
      output: `The working directory ${home}/deleted-worktree does not exist.\n`,
    });
  });

  it("has ended once its stop answers, so it can be removed straight after", async () => {
    const { jobs } = open();
    for (let round = 0; round < 10; round++) {
      const id = `stopped-${round}`;
      expect(
        await jobs.start(
          { id, command: "echo up; sleep 60", lifeMs: 60_000 },
          { waitMs: 0 },
        ),
      ).toMatchObject({ state: "running" });
      await jobs.stop(id);
      expect((await jobs.check([id]))[id]).toMatchObject({
        state: "exited",
        exitCode: 143,
      });
      await jobs.remove([id]);
    }
  });
});
