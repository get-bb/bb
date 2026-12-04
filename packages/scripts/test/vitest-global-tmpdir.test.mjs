import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import setupTmpdirSandbox from "../../../vitest.global-tmpdir.ts";

const ACTIVE = Symbol.for("bb.plugin-sdk.vitest-temp-dir-sandbox");
const SANDBOX_ENV_KEYS = ["TMPDIR", "TEMP", "TMP", "GIT_CONFIG_GLOBAL"];

function detachLiveSandbox() {
  const liveSandbox = globalThis[ACTIVE];
  const liveEnv = SANDBOX_ENV_KEYS.map((key) => [key, process.env[key]]);
  delete globalThis[ACTIVE];
  return () => {
    if (liveSandbox === undefined) delete globalThis[ACTIVE];
    else globalThis[ACTIVE] = liveSandbox;
    for (const [key, value] of liveEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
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
    process.env.TEMP = outerTmpdir;
    delete process.env.TMP;
    const outerGitConfig = process.env.GIT_CONFIG_GLOBAL;

    const teardownFirst = setupTmpdirSandbox();
    const root = process.env.TMPDIR;
    expect(root).toBeDefined();
    expect(root).not.toBe(outerTmpdir);
    expect(existsSync(root)).toBe(true);
    expect(tmpdir()).toBe(root);
    expect(process.env.TEMP).toBe(root);
    expect(process.env.TMP).toBe(root);
    const sandboxGitConfig = process.env.GIT_CONFIG_GLOBAL;
    expect(sandboxGitConfig).not.toBe(outerGitConfig);
    expect(existsSync(sandboxGitConfig)).toBe(true);

    const teardownSecond = setupTmpdirSandbox();
    expect(process.env.TMPDIR).toBe(root);

    writeFileSync(path.join(root, "leaked.txt"), "leak");

    await teardownFirst();
    expect(process.env.TMPDIR).toBe(root);
    expect(process.env.GIT_CONFIG_GLOBAL).toBe(sandboxGitConfig);
    expect(existsSync(root)).toBe(true);

    await teardownSecond();
    expect(existsSync(root)).toBe(false);
    expect(process.env.TMPDIR).toBe(outerTmpdir);
    expect(process.env.TEMP).toBe(outerTmpdir);
    expect(process.env.TMP).toBeUndefined();
    expect(process.env.GIT_CONFIG_GLOBAL).toBe(outerGitConfig);
  });

  it.each(["commit", "tag"])(
    "allows a child git %s without inheriting the outer signing settings",
    async (operation) => {
      restoreLiveSandbox = detachLiveSandbox();
      const fixture = mkdtempSync(path.join(tmpdir(), "bb-git-signing-"));
      const config = path.join(fixture, "gitconfig");
      writeFileSync(
        config,
        '[commit]\n gpgsign = true\n[tag]\n gpgsign = true\n[gpg]\n program = "' +
          path.join(fixture, "missing-signer").replaceAll("\\", "/") +
          '"\n',
      );
      process.env.GIT_CONFIG_GLOBAL = config;
      const teardown = setupTmpdirSandbox();
      try {
        const cwd = process.env.TMPDIR;
        const git = (args) =>
          execFileSync("git", args, {
            cwd,
            env: { ...process.env, GIT_EDITOR: "false" },
            stdio: "pipe",
          });
        git(["init", "--quiet"]);
        git(["config", "user.name", "Sandbox Test"]);
        git(["config", "user.email", "sandbox@example.invalid"]);
        git([
          "-c",
          "commit.gpgsign=false",
          "commit",
          "--allow-empty",
          "-m",
          "fixture",
        ]);
        git(
          operation === "commit"
            ? ["commit", "--allow-empty", "-m", "unsigned"]
            : ["tag", "unsigned"],
        );
      } finally {
        await teardown();
        rmSync(fixture, { recursive: true, force: true });
      }
      expect(process.env.GIT_CONFIG_GLOBAL).toBe(config);
    },
  );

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
