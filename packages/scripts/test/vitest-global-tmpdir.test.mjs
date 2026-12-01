import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import setupTmpdirSandbox from "../../../vitest.global-tmpdir.ts";

const ACTIVE = Symbol.for("@bb/vitest-tmpdir-sandbox");

function detachLiveSandbox() {
  const liveSandbox = globalThis[ACTIVE];
  const liveTmpdir = process.env.TMPDIR;
  const liveGitConfig = process.env.GIT_CONFIG_GLOBAL;
  delete globalThis[ACTIVE];
  return () => {
    if (liveSandbox === undefined) delete globalThis[ACTIVE];
    else globalThis[ACTIVE] = liveSandbox;
    if (liveTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = liveTmpdir;
    if (liveGitConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = liveGitConfig;
  };
}

describe("vitest tmpdir sandbox", () => {
  let restoreLiveSandbox = null;

  afterEach(() => {
    restoreLiveSandbox?.();
    restoreLiveSandbox = null;
  });

  it("shares one sandbox across projects and deletes it after the last teardown", async () => {
    restoreLiveSandbox = detachLiveSandbox();
    const outerTmpdir = process.env.TMPDIR;

    const teardownFirst = setupTmpdirSandbox();
    const root = process.env.TMPDIR;
    expect(root).toBeDefined();
    expect(root).not.toBe(outerTmpdir);
    expect(existsSync(root)).toBe(true);

    const teardownSecond = setupTmpdirSandbox();
    expect(process.env.TMPDIR).toBe(root);

    writeFileSync(path.join(root, "leaked.txt"), "leak");

    await teardownFirst();
    expect(process.env.TMPDIR).toBe(root);
    expect(existsSync(root)).toBe(true);

    await teardownSecond();
    expect(existsSync(root)).toBe(false);
    expect(process.env.TMPDIR).toBe(outerTmpdir);
  });

  it("keeps a developer's global git signing config out of sandboxed git", async () => {
    restoreLiveSandbox = detachLiveSandbox();
    const developerConfig = path.join(
      process.env.TMPDIR,
      "developer-gitconfig",
    );
    writeFileSync(
      developerConfig,
      "[commit]\n\tgpgsign = true\n[tag]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n",
    );
    process.env.GIT_CONFIG_GLOBAL = developerConfig;

    const teardown = setupTmpdirSandbox();
    const repo = path.join(process.env.TMPDIR, "repo");
    mkdirSync(repo);
    const git = (...args) =>
      execFileSync("git", args, {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, GIT_EDITOR: "false" },
      }).trim();
    git("init", "-q");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "first",
    );
    git("tag", "v1.0.0");
    expect(git("cat-file", "-t", "v1.0.0")).toBe("commit");

    await teardown();
    expect(process.env.GIT_CONFIG_GLOBAL).toBe(developerConfig);
  });

  it.skipIf(process.platform === "win32")(
    "kills processes still running from the sandbox at the last teardown",
    async () => {
      restoreLiveSandbox = detachLiveSandbox();
      const teardown = setupTmpdirSandbox();
      const root = process.env.TMPDIR;
      const child = spawn(
        process.execPath,
        [
          "-e",
          "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000);",
          path.join(root, "leaked-daemon"),
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      );
      const exited = new Promise((resolve) => child.once("exit", resolve));
      await new Promise((resolve) => child.stdout.once("data", resolve));

      await teardown();

      await exited;
      expect(child.signalCode).toBe("SIGKILL");
    },
  );
});
