import { mergeHostAndProviderEnvironment } from "../hosts/host-environment.js";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveGitCredentials, machineGitHealth } from "./git-credentials.js";

const exec = promisify(execFile);
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
});

function gh(email: string | null = null, login = "octocat") {
  return vi.fn(async (args: string[]) =>
    args[0] === "auth"
      ? "test-private-token\n"
      : JSON.stringify({ login, id: 123, email }),
  );
}

async function gitEnv() {
  const home = await mkdtemp(join(tmpdir(), "bb-git-env-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const entries = await resolveGitCredentials(gh());
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
    GIT_TERMINAL_PROMPT: "0",
  };
  for (const entry of entries) {
    if (typeof entry.value === "string") env[entry.name] = entry.value;
  }
  return { home, env };
}

function fill(
  env: NodeJS.ProcessEnv,
  input: string,
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["credential", "fill"], { env });
    let stdout = "";
    child.stdout.on("data", (value: Buffer) => {
      stdout += value.toString();
    });
    child.stderr.resume();
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout }));
    child.stdin.end(input);
  });
}

describe("machine Git environment", () => {
  it("lets agent-provider contributions override host credentials", async () => {
    const host = await resolveGitCredentials(gh());
    const provider = [
      {
        name: "GH_TOKEN",
        value: "provider-token",
        source: { plugin: "provider" },
        reason: "Override",
        recordValue: false,
      },
    ];
    const merged = mergeHostAndProviderEnvironment(host, provider);
    expect(merged.filter((entry) => entry.name === "GH_TOKEN")).toEqual(
      provider,
    );
    expect(merged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "GIT_CONFIG_COUNT" }),
      ]),
    );
  });

  it("derives login fallback identity and public or noreply email without overriding git config env vars", async () => {
    for (const [login, email] of [
      ["octocat", null],
      ["octo-cat", "public@example.com"],
      ["octocat_enterprise", null],
    ] as const) {
      const entries = await resolveGitCredentials(gh(email, login));
      const env = Object.fromEntries(
        entries.map((entry) => [entry.name, entry.value]),
      );
      expect(env).not.toHaveProperty("GIT_AUTHOR_NAME");
      expect(env).not.toHaveProperty("GIT_AUTHOR_EMAIL");
      expect(env).not.toHaveProperty("GIT_COMMITTER_NAME");
      expect(env).not.toHaveProperty("GIT_COMMITTER_EMAIL");
      expect(env.GIT_CONFIG_SYSTEM).toEqual({
        gitSystemConfig: {
          userName: login,
          userEmail: email ?? `123+${login}@users.noreply.github.com`,
        },
      });
      expect(
        JSON.stringify(entries.filter((entry) => entry.name !== "GH_TOKEN")),
      ).not.toContain("test-private-token");
    }
  });

  it("returns no credentials and safe health for gh failure or malformed identity", async () => {
    for (const run of [
      async () => {
        throw new Error("private-token-in-stderr");
      },
      async () => "invalid-json",
    ]) {
      expect(await resolveGitCredentials(run)).toEqual([]);
      expect(await machineGitHealth(run)).toEqual({
        status: "not configured",
        statusMessage: "gh is not logged in on the server",
      });
    }
  });

  it("expands GH_TOKEN when Git invokes the helper, and only for github.com HTTPS", async () => {
    const { env } = await gitEnv();
    env.GH_TOKEN = "rotated-token";
    const result = await fill(env, "protocol=https\nhost=github.com\n\n");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "username=x-access-token\npassword=rotated-token\n",
    );
    for (const input of [
      "protocol=https\nhost=github.com.attacker.example\n\n",
      "protocol=http\nhost=github.com\n\n",
    ]) {
      const rejected = await fill(env, input);
      expect(rejected.code).not.toBe(0);
      expect(rejected.stdout).not.toContain("rotated-token");
    }
  });

  it("keeps local credential helpers for other hosts and replaces them only for github.com HTTPS", async () => {
    const { env, home } = await gitEnv();
    const config = join(home, "gitconfig");
    const log = join(home, "helpers.log");
    for (const [key, name] of [
      ["credential.https://gitlab.example.helper", "local-gitlab"],
      ["credential.https://github.com.helper", "local-github"],
      ["credential.helper", "local-default"],
    ] as const) {
      await exec("git", [
        "config",
        "--file",
        config,
        "--add",
        key,
        `!f() { test "$1" = get || exit 0; echo ${name} >> "${log}"; printf 'username=${name}\\npassword=synthetic\\n'; }; f`,
      ]);
    }
    for (const [host, username] of [
      ["gitlab.example", "local-gitlab"],
      ["bitbucket.example", "local-default"],
    ]) {
      const result = await fill(env, `protocol=https\nhost=${host}\n\n`);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(`username=${username}\n`);
    }
    await writeFile(log, "");
    const github = await fill(env, "protocol=https\nhost=github.com\n\n");
    expect(github.code).toBe(0);
    expect(github.stdout).toContain(
      "username=x-access-token\npassword=test-private-token\n",
    );
    expect(await readFile(log, "utf8")).toBe("");
  });

  it("clones a local bare repo through a fake HTTPS helper that requests Git credentials", async () => {
    const { env, home } = await gitEnv();
    const source = join(home, "source");
    const bare = join(home, "private.git");
    const helpers = join(home, "helpers");
    await mkdir(helpers);
    await exec("git", ["init", source], { env });
    await exec("git", ["config", "user.name", "Seed"], { cwd: source, env });
    await exec("git", ["config", "user.email", "seed@example.com"], {
      cwd: source,
      env,
    });
    await writeFile(join(source, "gate.txt"), "private clone succeeded");
    await exec("git", ["add", "."], { cwd: source, env });
    await exec("git", ["commit", "-m", "seed"], { cwd: source, env });
    await exec("git", ["clone", "--bare", source, bare], { env });
    const helper = `#!/usr/bin/env node
const assert = require("node:assert");
const { execFileSync, spawnSync } = require("node:child_process");
const { readSync, writeSync } = require("node:fs");
assert.strictEqual(process.argv[3], "https://github.com/octocat/private.git");
const auth = execFileSync("git", ["credential", "fill"], { input: "protocol=https\\nhost=github.com\\n\\n", encoding: "utf8" });
assert.ok(auth.includes("username=x-access-token\\n"));
assert.ok(auth.includes("password=" + process.env.GH_TOKEN + "\\n"));
function readLine() {
  const byte = Buffer.alloc(1);
  let line = "";
  for (;;) {
    let count = 0;
    try {
      count = readSync(0, byte, 0, 1, null);
    } catch (error) {
      if (error.code !== "EOF") throw error;
    }
    if (count === 0) return line === "" ? null : line;
    if (byte[0] === 10) return line;
    line += String.fromCharCode(byte[0]);
  }
}
for (let line = readLine(); line !== null; line = readLine()) {
  if (line.trim() === "capabilities") {
    writeSync(1, "connect\\n\\n");
  } else if (line.startsWith("connect ")) {
    writeSync(1, "\\n");
    const result = spawnSync("git", ["upload-pack", process.env.FAKE_BARE], { stdio: "inherit" });
    process.exit(result.status ?? 1);
  }
}
`;
    await writeFile(join(helpers, "git-remote-https"), helper, { mode: 0o755 });
    const target = join(home, "cloned");
    await exec("git", ["clone", "git@github.com:octocat/private.git", target], {
      env: { ...env, GIT_EXEC_PATH: helpers, FAKE_BARE: bare },
    });
    expect(await readFile(join(target, "gate.txt"), "utf8")).toBe(
      "private clone succeeded",
    );
  });

  it("rewrites both SSH forms without storing any Git configuration", async () => {
    const { env, home } = await gitEnv();
    await exec("git", ["init", home], { env });
    for (const remote of [
      "git@github.com:octocat/private.git",
      "ssh://git@github.com/octocat/private.git",
    ]) {
      const result = await exec("git", ["ls-remote", "--get-url", remote], {
        env,
        cwd: home,
      });
      expect(result.stdout.trim()).toBe(
        "https://github.com/octocat/private.git",
      );
    }
    const result = await exec("git", ["config", "--local", "--list"], {
      env,
      cwd: home,
    });
    expect(result.stdout).not.toContain("credential");
    expect(result.stdout).not.toContain("test-private-token");
  });
});

describe("server Git credential refresh", () => {
  afterEach(() => vi.useRealTimers());

  it("shares concurrent and repeated lookups, isolates returned entries, and serves expired credentials while refreshing rotated ones in the background", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const run = gh();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => resolveGitCredentials(run)),
    );
    expect(run).toHaveBeenCalledTimes(2);
    results[0]!.find((entry) => entry.name === "GH_TOKEN")!.value = "mutated";
    results[0]!.push({
      name: "EXTRA",
      value: "mutated",
      source: { core: "machine-git" },
      reason: "mutation",
      recordValue: false,
    });
    run.mockImplementation(async (args) =>
      args[0] === "auth"
        ? "rotated-token"
        : JSON.stringify({ login: "new-user", id: 456, email: null }),
    );
    vi.advanceTimersByTime(59_999);
    const cached = await resolveGitCredentials(run);
    expect(cached.find((entry) => entry.name === "GH_TOKEN")?.value).toBe(
      "test-private-token",
    );
    expect(cached.some((entry) => entry.name === "EXTRA")).toBe(false);
    expect(run).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    const expired = await resolveGitCredentials(run);
    expect(expired.find((entry) => entry.name === "GH_TOKEN")?.value).toBe(
      "test-private-token",
    );
    await vi.waitFor(async () => {
      const refreshed = await resolveGitCredentials(run);
      expect(refreshed.find((entry) => entry.name === "GH_TOKEN")?.value).toBe(
        "rotated-token",
      );
      expect(
        refreshed.find((entry) => entry.name === "GIT_CONFIG_SYSTEM")?.value,
      ).toEqual({
        gitSystemConfig: {
          userName: "new-user",
          userEmail: "456+new-user@users.noreply.github.com",
        },
      });
    });
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("retries unavailable credentials in the background after five seconds and lets health checks observe logout and login immediately", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const run = gh();
    run.mockRejectedValue(new Error("unavailable"));
    expect(await resolveGitCredentials(run)).toEqual([]);
    expect(await resolveGitCredentials(run)).toEqual([]);
    expect(run).toHaveBeenCalledTimes(1);
    run.mockImplementation(gh());
    vi.advanceTimersByTime(5_000);
    expect(await resolveGitCredentials(run)).toEqual([]);
    await vi.waitFor(async () =>
      expect(await resolveGitCredentials(run)).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "GH_TOKEN" })]),
      ),
    );
    run.mockRejectedValue(new Error("logged out"));
    expect((await machineGitHealth(run)).status).toBe("not configured");
    expect(await resolveGitCredentials(run)).toEqual([]);
    run.mockImplementation(gh());
    expect((await machineGitHealth(run)).status).toBe("ready");
    expect(await resolveGitCredentials(run)).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "GH_TOKEN" })]),
    );
  });

  it("keeps a slow lookup shared and starts its cache lifetime when it completes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let complete!: (token: string) => void;
    const token = new Promise<string>((resolve) => {
      complete = resolve;
    });
    const run = vi.fn(async (args: string[]) =>
      args[0] === "auth"
        ? token
        : JSON.stringify({ login: "octocat", id: 123, email: null }),
    );
    const first = resolveGitCredentials(run);
    vi.advanceTimersByTime(60_000);
    const second = resolveGitCredentials(run);
    complete("delayed-token");
    const entries = await first;
    expect(await second).toEqual(entries);
    vi.advanceTimersByTime(59_999);
    expect(await resolveGitCredentials(run)).toEqual(entries);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
