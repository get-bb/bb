import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { tmpdir } from "node:os";
import { initRepo, makeTempDir } from "@bb/test-helpers";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { fetchRemoteBranches } from "../src/branch-options.js";
import { runGit } from "../src/workspace-git.js";

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function writeScript(repo: string, name: string, body: string) {
  const script = path.join(repo, name);
  await fs.writeFile(script, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return script;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("background Git authentication", () => {
  it("preserves a working GIT_SSH wrapper, including paths with spaces", async () => {
    const repo = await initRepo(await makeTempDir("bb-git-fetch-"));
    const wrapper = await writeScript(
      repo,
      "ssh wrapper.sh",
      `if [ "$1" = "-G" ]; then exit 0; fi\nexec git-upload-pack ${quote(repo)}`,
    );
    vi.stubEnv("GIT_SSH_COMMAND", undefined);
    vi.stubEnv("GIT_SSH", wrapper);
    await runGit(["remote", "add", "origin", "ssh://git.invalid/repo.git"], {
      cwd: repo,
    });

    await expect(
      fetchRemoteBranches(repo, { interactive: false }),
    ).resolves.toEqual({ status: "fetched" });
    await expect(
      runGit(["rev-parse", "origin/main"], { cwd: repo }),
    ).resolves.toMatchObject({ exitCode: 0 });
  });

  it.each(["GIT_ASKPASS", "core.askPass", "SSH_ASKPASS"])(
    "suppresses %s on HTTP authentication while preserving explicit refresh prompts",
    async (setting) => {
      const repo = await initRepo(await makeTempDir("bb-git-fetch-"), {
        commit: false,
      });
      const log = path.join(repo, "prompts.log");
      const askpass = await writeScript(
        repo,
        "askpass.sh",
        `printf '%s\\n' "$*" >> ${quote(log)}\nprintf '%s\\n' fixture`,
      );
      await fs.writeFile(log, "");
      vi.stubEnv("GIT_ASKPASS", undefined);
      vi.stubEnv("SSH_ASKPASS", undefined);
      if (setting === "core.askPass") {
        await runGit(["config", "core.askPass", askpass], { cwd: repo });
      } else {
        vi.stubEnv(setting, askpass);
      }
      await runGit(["config", "credential.helper", ""], { cwd: repo });
      let requests = 0;
      const server = http.createServer((_request, response) => {
        requests += 1;
        response.writeHead(401, {
          "WWW-Authenticate": 'Basic realm="fixture"',
        });
        response.end();
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      try {
        const address = server.address();
        if (!address || typeof address === "string") {
          throw new Error("Expected an HTTP listener address");
        }
        await runGit(
          [
            "remote",
            "add",
            "origin",
            `http://127.0.0.1:${address.port}/repo.git`,
          ],
          { cwd: repo },
        );
        await expect(
          fetchRemoteBranches(repo, { interactive: false }),
        ).resolves.toEqual({ status: "failed" });
        expect(requests).toBeGreaterThan(0);
        expect(await fs.readFile(log, "utf8")).toBe("");

        await expect(
          fetchRemoteBranches(repo, { interactive: true }),
        ).resolves.toEqual({ status: "failed" });
        expect(await fs.readFile(log, "utf8")).toContain("Username for");
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "kills background transport descendants when a refresh times out",
    async () => {
      const repo = await initRepo(await makeTempDir("bb-git-fetch-"));
      const marker = path.join(repo, "late-side-effect");
      const wrapper = await writeScript(
        repo,
        "slow-ssh.sh",
        `if [ "$1" = "-G" ]; then exit 0; fi\n(sleep 0.5; touch ${quote(marker)}) &\nwait`,
      );
      await runGit(["config", "core.sshCommand", quote(wrapper)], {
        cwd: repo,
      });
      await runGit(["remote", "add", "origin", "ssh://git.invalid/repo.git"], {
        cwd: repo,
      });
      await expect(
        fetchRemoteBranches(repo, { interactive: false, timeoutMs: 200 }),
      ).resolves.toEqual({ status: "failed" });
      await new Promise((resolve) => setTimeout(resolve, 600));
      await expect(fs.access(marker)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
});

describe("remote branch refresh", () => {
  let templateRoot: string;
  let remoteUrl: string;
  let commit: string;

  beforeAll(async () => {
    templateRoot = await fs.mkdtemp(
      path.join(tmpdir(), "bb-git-fetch-template-"),
    );
    const repo = path.join(templateRoot, "repo");
    const remote = path.join(templateRoot, "remote");
    await fs.mkdir(repo);
    await fs.mkdir(remote);
    await initRepo(repo);
    await fs.appendFile(
      path.join(repo, ".git", "config"),
      "[maintenance]\n\tauto = false\n",
    );
    await runGit(["init", "--bare", "-q"], { cwd: remote });
    await runGit(["push", "-q", remote, "main", "main:fresh"], { cwd: repo });
    commit = (await runGit(["rev-parse", "main"], { cwd: repo })).stdout.trim();
    remoteUrl = remote.replaceAll("\\", "/");
  });

  afterAll(async () => {
    if (templateRoot)
      await fs.rm(templateRoot, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      });
  });

  async function repoWithRemotes(names: string[]) {
    const root = await makeTempDir("bb-git-fetch-remotes-");
    const repo = path.join(root, "repo");
    await fs.cp(path.join(templateRoot, "repo"), repo, { recursive: true });
    for (const name of names) {
      await fs.appendFile(
        path.join(repo, ".git", "config"),
        `[remote "${name}"]\n\turl = ${remoteUrl}\n\tfetch = +refs/heads/*:refs/remotes/${name}/*\n`,
      );
      const trackingRefs = path.join(repo, ".git", "refs", "remotes", name);
      await fs.mkdir(trackingRefs, { recursive: true });
      for (const branch of ["main", "stale"]) {
        await fs.writeFile(path.join(trackingRefs, branch), `${commit}\n`);
      }
    }
    return repo;
  }

  async function remoteBranches(repo: string): Promise<string[]> {
    const result = await runGit(
      ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/remotes"],
      { cwd: repo },
    );
    return result.stdout
      .split("\n")
      .filter((ref) => ref.length > 0 && !ref.endsWith("/HEAD"))
      .sort();
  }

  it.each([true, false])(
    "fetches and prunes only origin when other remotes exist (interactive: %s)",
    async (interactive) => {
      const repo = await repoWithRemotes(["alpha", "origin", "zeta"]);

      const result = await fetchRemoteBranches(repo, { interactive });

      expect(result.status).toBe("fetched");
      expect(await remoteBranches(repo)).toEqual([
        "alpha/main",
        "alpha/stale",
        "origin/fresh",
        "origin/main",
        "zeta/main",
        "zeta/stale",
      ]);
    },
  );

  it("fetches the only remote when it is not named origin", async () => {
    const repo = await repoWithRemotes(["upstream"]);

    const result = await fetchRemoteBranches(repo, { interactive: false });

    expect(result.status).toBe("fetched");
    expect(await remoteBranches(repo)).toEqual([
      "upstream/fresh",
      "upstream/main",
    ]);
  });

  it("skips repositories with several remotes and none named origin", async () => {
    const repo = await repoWithRemotes(["alpha", "zeta"]);

    const result = await fetchRemoteBranches(repo, { interactive: false });

    expect(result.status).toBe("skipped");
    expect(await remoteBranches(repo)).toEqual([
      "alpha/main",
      "alpha/stale",
      "zeta/main",
      "zeta/stale",
    ]);
  });
});
