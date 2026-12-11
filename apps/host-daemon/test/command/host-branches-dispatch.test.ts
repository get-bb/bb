import fs from "node:fs/promises";
import path from "node:path";
import { makeTempDir } from "@bb/test-helpers";
import {
  DEFAULT_BRANCH_REF_CASES,
  createBranchRefFixture,
} from "bb-environment-provider-host/testing/branch-ref-cases";
import { describe, expect, it } from "vitest";
import { dispatchOnlineRpcCommand } from "../../src/command-dispatch.js";
import { createHarness, runGitCommand } from "./dispatch-helpers.js";

function gitShellPath(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

interface DelayedUploadPack {
  refreshStartedPath: string;
  releaseRefreshPath: string;
}

async function installDelayedUploadPack(
  repoPath: string,
  options: { releaseDelaySeconds?: number } = {},
): Promise<DelayedUploadPack> {
  const refreshStartedPath = path.join(repoPath, "refresh-started");
  const releaseRefreshPath = path.join(repoPath, "release-refresh");
  const uploadPackPath = path.join(repoPath, "delayed-upload-pack.sh");
  const quote = (filePath: string) => JSON.stringify(gitShellPath(filePath));
  const script = [
    "#!/bin/sh",
    `touch ${quote(refreshStartedPath)}`,
    "polls=0",
    `while [ ! -f ${quote(releaseRefreshPath)} ]; do`,
    `  if [ ! -d ${quote(repoPath)} ] || [ "$polls" -ge 3000 ]; then exit 1; fi`,
    "  polls=$((polls + 1))",
    "  sleep 0.01",
    "done",
    ...(options.releaseDelaySeconds === undefined
      ? []
      : [`sleep ${options.releaseDelaySeconds}`]),
    'exec git-upload-pack "$@"',
    "",
  ].join("\n");
  await fs.writeFile(uploadPackPath, script, {
    encoding: "utf8",
    mode: 0o755,
  });
  await runGitCommand(
    ["config", "remote.origin.uploadpack", gitShellPath(uploadPackPath)],
    { cwd: repoPath },
  );
  return { refreshStartedPath, releaseRefreshPath };
}

async function initBranchRepo(): Promise<string> {
  const repoPath = await makeTempDir("bb-host-branches-repo-");
  await runGitCommand(["init", "-b", "develop"], { cwd: repoPath });
  await runGitCommand(["config", "user.name", "BB Tests"], { cwd: repoPath });
  await runGitCommand(["config", "user.email", "bb@example.com"], {
    cwd: repoPath,
  });
  await fs.writeFile(path.join(repoPath, "README.md"), "hello\n", "utf8");
  await runGitCommand(["add", "."], { cwd: repoPath });
  await runGitCommand(["commit", "-m", "Initial commit"], { cwd: repoPath });
  await runGitCommand(["branch", "main"], { cwd: repoPath });
  await runGitCommand(["branch", "release/1.2"], { cwd: repoPath });
  return repoPath;
}

interface StaleOriginMainRepo {
  releaseRefreshPath: string;
  refreshStartedPath: string;
  repoPath: string;
}

async function initStaleOriginMainRepo(): Promise<StaleOriginMainRepo> {
  const repoPath = await initBranchRepo();
  const remotePath = await makeTempDir("bb-host-branches-stale-remote-");
  await runGitCommand(["init", "--bare"], { cwd: remotePath });
  await runGitCommand(["symbolic-ref", "HEAD", "refs/heads/main"], {
    cwd: remotePath,
  });
  await runGitCommand(["remote", "add", "origin", remotePath], {
    cwd: repoPath,
  });
  await runGitCommand(["push", "origin", "main"], { cwd: repoPath });
  await runGitCommand(["fetch", "origin"], { cwd: repoPath });
  await runGitCommand(["remote", "set-head", "origin", "main"], {
    cwd: repoPath,
  });

  const cloneParent = await makeTempDir("bb-host-branches-stale-clone-");
  const clonePath = path.join(cloneParent, "repo");
  await runGitCommand(["clone", remotePath, clonePath], { cwd: cloneParent });
  await runGitCommand(["config", "user.name", "BB Tests"], {
    cwd: clonePath,
  });
  await runGitCommand(["config", "user.email", "bb@example.com"], {
    cwd: clonePath,
  });
  await fs.writeFile(path.join(clonePath, "remote.txt"), "remote\n", "utf8");
  await runGitCommand(["add", "."], { cwd: clonePath });
  await runGitCommand(["commit", "-m", "Advance remote main"], {
    cwd: clonePath,
  });
  await runGitCommand(["push", "origin", "main"], { cwd: clonePath });

  const { refreshStartedPath, releaseRefreshPath } =
    await installDelayedUploadPack(repoPath, { releaseDelaySeconds: 0.2 });
  return { releaseRefreshPath, refreshStartedPath, repoPath };
}

interface SshRemoteRepo {
  repoPath: string;
  sshLogPath: string;
}

async function initSshRemoteRepo(): Promise<SshRemoteRepo> {
  const repoPath = await initBranchRepo();
  const sshLogPath = path.join(repoPath, "ssh-invocations.log");
  const sshScriptPath = path.join(repoPath, "recording-ssh.sh");
  await fs.writeFile(
    sshScriptPath,
    `#!/bin/sh\nprintf '%s\\n' "$@" >> ${JSON.stringify(gitShellPath(sshLogPath))}\nprintf 'GIT_TERMINAL_PROMPT=%s\\n' "\${GIT_TERMINAL_PROMPT-unset}" >> ${JSON.stringify(gitShellPath(sshLogPath))}\nprintf -- '--\\n' >> ${JSON.stringify(gitShellPath(sshLogPath))}\nexit 255\n`,
    { encoding: "utf8", mode: 0o755 },
  );
  await runGitCommand(
    ["remote", "add", "origin", "ssh://git.invalid/repo.git"],
    { cwd: repoPath },
  );
  await runGitCommand(
    ["config", "core.sshCommand", gitShellPath(sshScriptPath)],
    { cwd: repoPath },
  );
  return { repoPath, sshLogPath };
}

async function readUploadPackInvocations(
  sshLogPath: string,
): Promise<string[]> {
  const log = await fs.readFile(sshLogPath, "utf8").catch(() => "");
  return log
    .split("--\n")
    .slice(0, -1)
    .filter((entry) => entry.includes("git-upload-pack"));
}

async function waitForUploadPackInvocations(
  sshLogPath: string,
  count: number,
): Promise<string[]> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const invocations = await readUploadPackInvocations(sshLogPath);
    if (invocations.length >= count) return invocations;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Expected ${count} upload-pack invocations in ${sshLogPath}`);
}

async function expectResolvesWithin<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () =>
            reject(new Error(`Promise did not resolve within ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

async function expectRemainsPending(
  promise: Promise<unknown>,
  timeoutMs = 100,
): Promise<void> {
  const state = await Promise.race([
    promise.then(
      () => "settled" as const,
      () => "settled" as const,
    ),
    new Promise<"pending">((resolve) => {
      setTimeout(() => resolve("pending"), timeoutMs);
    }),
  ]);
  expect(state).toBe("pending");
}

async function waitForFile(filePath: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      await fs.access(filePath);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  throw new Error(`File did not appear within 2000ms: ${filePath}`);
}

describe("host.inspect_git_checkout dispatch", () => {
  it("reports the checkout without contacting the remote", async () => {
    const { repoPath, sshLogPath } = await initSshRemoteRepo();
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      { type: "host.inspect_git_checkout", path: repoPath },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result).toEqual({
      checkout: {
        kind: "branch",
        branchName: "develop",
        headSha: expect.stringMatching(/^[0-9a-f]{40}$/),
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await readUploadPackInvocations(sshLogPath)).toEqual([]);
  });

  it("reports a path outside any repository as unknown", async () => {
    const plainPath = await makeTempDir("bb-host-branches-plain-");
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      { type: "host.inspect_git_checkout", path: plainPath },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result).toEqual({
      checkout: { kind: "unknown", reason: "Path is not a git repository" },
    });
  });
});

describe("host.inspect_git_source dispatch", () => {
  it.each(DEFAULT_BRANCH_REF_CASES)(
    "resolves the default worktree base: $name",
    async (testCase) => {
      const fixture = await createBranchRefFixture(
        await makeTempDir("bb-host-branches-base-ref-"),
        testCase,
        { originHead: true },
      );
      const result = await dispatchOnlineRpcCommand(
        {
          type: "host.inspect_git_source",
          path: fixture.path,
          remoteRefresh: "background",
        },
        createHarness().dispatchOptions(),
        new AbortController().signal,
      );
      expect(result).toMatchObject({
        defaultWorktreeBaseBranch: testCase.expected.ref,
      });
    },
  );

  it("reports checkout and default-ref metadata without branch pages", async () => {
    const repoPath = await initBranchRepo();
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "host.inspect_git_source",
        path: repoPath,
        remoteRefresh: "blocking",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      checkout: { kind: "branch", branchName: "develop" },
      defaultBranch: "main",
      defaultBranchRelation: null,
      hasUncommittedChanges: false,
      operation: { kind: "none" },
      originDefaultBranch: null,
      defaultWorktreeBaseBranch: "main",
    });
  });

  it("returns cached metadata while refreshing remotes in the background", async () => {
    const { releaseRefreshPath, refreshStartedPath, repoPath } =
      await initStaleOriginMainRepo();
    const harness = createHarness();
    let refreshedResult: Awaited<ReturnType<typeof dispatchOnlineRpcCommand>>;

    try {
      const result = await expectResolvesWithin(
        dispatchOnlineRpcCommand(
          {
            type: "host.inspect_git_source",
            path: repoPath,
            remoteRefresh: "background",
          },
          harness.dispatchOptions(),
          new AbortController().signal,
        ),
        2_000,
      );
      expect(result).toMatchObject({
        defaultBranch: "main",
        defaultBranchRelation: "equal",
        originDefaultBranch: "origin/main",
        defaultWorktreeBaseBranch: "origin/main",
      });
      await waitForFile(refreshStartedPath);
    } finally {
      await fs.writeFile(releaseRefreshPath, "release\n", "utf8");
      refreshedResult = await dispatchOnlineRpcCommand(
        {
          type: "host.inspect_git_source",
          path: repoPath,
          remoteRefresh: "blocking",
        },
        harness.dispatchOptions(),
        new AbortController().signal,
      );
    }

    expect(refreshedResult).toMatchObject({
      defaultBranch: "main",
      defaultBranchRelation: "local-behind",
      originDefaultBranch: "origin/main",
      defaultWorktreeBaseBranch: "origin/main",
    });
  });

  it("waits for a blocking refresh before reading default-ref metadata", async () => {
    const { releaseRefreshPath, refreshStartedPath, repoPath } =
      await initStaleOriginMainRepo();
    const harness = createHarness();
    const resultPromise = dispatchOnlineRpcCommand(
      {
        type: "host.inspect_git_source",
        path: repoPath,
        remoteRefresh: "blocking",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );
    let result: Awaited<typeof resultPromise>;

    try {
      await waitForFile(refreshStartedPath);
      await expectRemainsPending(resultPromise);
    } finally {
      await fs.writeFile(releaseRefreshPath, "release\n", "utf8");
      result = await resultPromise;
    }

    expect(result).toMatchObject({
      defaultBranch: "main",
      defaultBranchRelation: "local-behind",
      originDefaultBranch: "origin/main",
      defaultWorktreeBaseBranch: "origin/main",
    });
  });

  it("keeps a background refresh from prompting for ssh credentials", async () => {
    const { repoPath, sshLogPath } = await initSshRemoteRepo();
    const harness = createHarness();

    await dispatchOnlineRpcCommand(
      {
        type: "host.inspect_git_source",
        path: repoPath,
        remoteRefresh: "background",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    const invocations = await waitForUploadPackInvocations(sshLogPath, 1);
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toContain("GIT_TERMINAL_PROMPT=0");
  });

  it("lets a blocking refresh prompt for ssh credentials", async () => {
    const { repoPath, sshLogPath } = await initSshRemoteRepo();
    const harness = createHarness();

    await dispatchOnlineRpcCommand(
      {
        type: "host.inspect_git_source",
        path: repoPath,
        remoteRefresh: "blocking",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    const invocations = await readUploadPackInvocations(sshLogPath);
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toContain("GIT_TERMINAL_PROMPT=unset");
  });

  it("retries interactively when a blocking refresh follows a failed background refresh", async () => {
    const { repoPath, sshLogPath } = await initSshRemoteRepo();
    const harness = createHarness();

    await dispatchOnlineRpcCommand(
      {
        type: "host.inspect_git_source",
        path: repoPath,
        remoteRefresh: "background",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );
    await waitForUploadPackInvocations(sshLogPath, 1);
    await dispatchOnlineRpcCommand(
      {
        type: "host.inspect_git_source",
        path: repoPath,
        remoteRefresh: "blocking",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    const invocations = await readUploadPackInvocations(sshLogPath);
    expect(invocations).toHaveLength(2);
    expect(invocations[0]).toContain("GIT_TERMINAL_PROMPT=0");
    expect(invocations[1]).toContain("GIT_TERMINAL_PROMPT=unset");
  });

  it("reports dirty primary checkouts", async () => {
    const repoPath = await initBranchRepo();
    await fs.writeFile(path.join(repoPath, "draft.txt"), "dirty\n", "utf8");
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "host.inspect_git_source",
        path: repoPath,
        remoteRefresh: "blocking",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result.hasUncommittedChanges).toBe(true);
    expect(result.operation).toEqual({ kind: "none" });
  });

  it("inspects a bare repository root that holds sibling worktrees", async () => {
    const origin = await initBranchRepo();
    const root = await makeTempDir("bb-host-branches-bare-root-");
    await runGitCommand(["clone", "--bare", origin, ".bare"], { cwd: root });
    await fs.writeFile(path.join(root, ".git"), "gitdir: ./.bare\n", "utf8");
    await runGitCommand(["worktree", "add", "main", "main"], { cwd: root });
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "host.inspect_git_source",
        path: root,
        remoteRefresh: "blocking",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result.checkout).toMatchObject({
      kind: "branch",
      branchName: "develop",
    });
    expect(result.defaultBranch).toBe("main");
    expect(result.hasUncommittedChanges).toBe(false);
    expect(result.operation).toEqual({ kind: "none" });
  });

  it("reports missing paths", async () => {
    const parentPath = await makeTempDir("bb-host-branches-missing-parent-");
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "host.inspect_git_source",
        path: path.join(parentPath, "missing"),
        remoteRefresh: "blocking",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result).toEqual({
      checkout: { kind: "unknown", reason: "Path is not a git repository" },
      defaultBranch: null,
      defaultBranchRelation: null,
      isWorktree: false,
      hasUncommittedChanges: false,
      operation: { kind: "none" },
      originDefaultBranch: null,
      defaultWorktreeBaseBranch: null,
    });
  });
});

describe("host.list_branch_options dispatch", () => {
  it("preserves complete local branch ordering", async () => {
    const repoPath = await initBranchRepo();
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "host.list_branch_options",
        path: repoPath,
        limit: 50,
        remoteRefresh: "background",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result.branches).toEqual(["main", "develop", "release/1.2"]);
    expect(result.branchesTruncated).toBe(false);
  });

  it("lists multiple branches from a non-origin remote in stable order", async () => {
    const repoPath = await initBranchRepo();
    const remotePath = await makeTempDir("bb-host-branch-options-upstream-");
    await runGitCommand(["init", "--bare"], { cwd: remotePath });
    await runGitCommand(["remote", "add", "upstream", remotePath], {
      cwd: repoPath,
    });
    await runGitCommand(["push", "upstream", "develop", "main"], {
      cwd: repoPath,
    });
    await runGitCommand(["fetch", "upstream"], { cwd: repoPath });
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "host.list_branch_options",
        path: repoPath,
        limit: 50,
        remoteRefresh: "background",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result.remoteBranches).toEqual([
      "upstream/develop",
      "upstream/main",
    ]);
    expect(result.remoteBranchesTruncated).toBe(false);
  });

  it("computes truncation after query filtering", async () => {
    const repoPath = await initBranchRepo();
    await runGitCommand(["branch", "release/2.0"], { cwd: repoPath });
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "host.list_branch_options",
        path: repoPath,
        query: "release",
        limit: 1,
        remoteRefresh: "background",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result.branches).toEqual(["release/1.2"]);
    expect(result.branchesTruncated).toBe(true);
    expect(result.remoteBranchesTruncated).toBe(false);
  });

  it("pins local and remote defaults before applying the page limit", async () => {
    const repoPath = await initBranchRepo();
    const remotePath = await makeTempDir("bb-host-branch-options-origin-");
    await runGitCommand(["init", "--bare"], { cwd: remotePath });
    await runGitCommand(["remote", "add", "origin", remotePath], {
      cwd: repoPath,
    });
    await runGitCommand(["branch", "bb/aardvark"], { cwd: repoPath });
    await runGitCommand(["push", "origin", "bb/aardvark", "main"], {
      cwd: repoPath,
    });
    await runGitCommand(["fetch", "origin"], { cwd: repoPath });
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "host.list_branch_options",
        path: repoPath,
        limit: 1,
        remoteRefresh: "background",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result.branches).toEqual(["main"]);
    expect(result.branchesTruncated).toBe(true);
    expect(result.remoteBranches).toEqual(["origin/main"]);
    expect(result.remoteBranchesTruncated).toBe(true);
  });

  it("returns cached refs during a background refresh and waits for it when blocking", async () => {
    const repoPath = await initBranchRepo();
    const remotePath = await makeTempDir("bb-host-branch-options-remote-");
    await runGitCommand(["init", "--bare"], { cwd: remotePath });
    await runGitCommand(["remote", "add", "origin", remotePath], {
      cwd: repoPath,
    });
    await runGitCommand(["push", "origin", "main"], { cwd: repoPath });
    await runGitCommand(["fetch", "origin"], { cwd: repoPath });

    const cloneParent = await makeTempDir("bb-host-branch-options-clone-");
    const clonePath = path.join(cloneParent, "repo");
    await runGitCommand(["clone", remotePath, clonePath], { cwd: cloneParent });
    await runGitCommand(["config", "user.name", "BB Tests"], {
      cwd: clonePath,
    });
    await runGitCommand(["config", "user.email", "bb@example.com"], {
      cwd: clonePath,
    });
    await runGitCommand(["switch", "-c", "feature/remote-only"], {
      cwd: clonePath,
    });
    await fs.writeFile(path.join(clonePath, "remote.txt"), "remote\n", "utf8");
    await runGitCommand(["add", "."], { cwd: clonePath });
    await runGitCommand(["commit", "-m", "Remote branch"], { cwd: clonePath });
    await runGitCommand(["push", "origin", "feature/remote-only"], {
      cwd: clonePath,
    });

    const { refreshStartedPath, releaseRefreshPath } =
      await installDelayedUploadPack(repoPath);
    const harness = createHarness();
    let refreshedPromise:
      | ReturnType<typeof dispatchOnlineRpcCommand<"host.list_branch_options">>
      | undefined;

    const resultPromise = dispatchOnlineRpcCommand(
      {
        type: "host.list_branch_options",
        path: repoPath,
        query: "remote-only",
        selectedBranch: "origin/feature/remote-only",
        limit: 50,
        remoteRefresh: "background",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    try {
      const result = await expectResolvesWithin(resultPromise, 2_000);
      expect(result).toEqual({
        branches: [],
        branchesTruncated: false,
        remoteBranches: [],
        remoteBranchesTruncated: false,
        selectedBranch: {
          kind: "missing",
          name: "origin/feature/remote-only",
        },
      });
      await waitForFile(refreshStartedPath);
      refreshedPromise = dispatchOnlineRpcCommand(
        {
          type: "host.list_branch_options",
          path: repoPath,
          query: "remote-only",
          limit: 50,
          remoteRefresh: "blocking",
        },
        harness.dispatchOptions(),
        new AbortController().signal,
      );
    } finally {
      await fs.writeFile(releaseRefreshPath, "release\n", "utf8");
    }

    const refreshed = await refreshedPromise;
    expect(refreshed?.remoteBranches).toContain("origin/feature/remote-only");
  });

  it("classifies selected refs before filtering and pagination", async () => {
    const repoPath = await initBranchRepo();
    const remotePath = await makeTempDir("bb-host-branch-options-upstream-");
    await runGitCommand(["init", "--bare"], { cwd: remotePath });
    await runGitCommand(["remote", "add", "upstream", remotePath], {
      cwd: repoPath,
    });
    await runGitCommand(["push", "upstream", "develop", "main"], {
      cwd: repoPath,
    });
    await runGitCommand(["fetch", "upstream"], { cwd: repoPath });
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "host.list_branch_options",
        path: repoPath,
        query: "release",
        selectedBranch: "upstream/main",
        limit: 1,
        remoteRefresh: "background",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result.branches).toEqual(["release/1.2"]);
    expect(result.remoteBranches).toEqual([]);
    expect(result.selectedBranch).toEqual({
      name: "upstream/main",
      kind: "remote",
    });
  });

  it("lists cached branches from bare project sources", async () => {
    const origin = await initBranchRepo();
    const root = await makeTempDir("bb-host-branch-options-bare-root-");
    await runGitCommand(["clone", "--bare", origin, ".bare"], { cwd: root });
    await fs.writeFile(path.join(root, ".git"), "gitdir: ./.bare\n", "utf8");
    const harness = createHarness();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "host.list_branch_options",
        path: root,
        limit: 50,
        remoteRefresh: "background",
      },
      harness.dispatchOptions(),
      new AbortController().signal,
    );

    expect(result.branches).toEqual(
      expect.arrayContaining(["main", "develop", "release/1.2"]),
    );
  });

  it("returns empty pages for non-git and missing paths", async () => {
    const dirPath = await makeTempDir("bb-host-branch-options-nongit-");
    const harness = createHarness();

    for (const sourcePath of [dirPath, path.join(dirPath, "missing")]) {
      const result = await dispatchOnlineRpcCommand(
        {
          type: "host.list_branch_options",
          path: sourcePath,
          selectedBranch: "main",
          limit: 50,
          remoteRefresh: "background",
        },
        harness.dispatchOptions(),
        new AbortController().signal,
      );

      expect(result).toEqual({
        branches: [],
        branchesTruncated: false,
        remoteBranches: [],
        remoteBranchesTruncated: false,
        selectedBranch: { kind: "missing", name: "main" },
      });
    }
  });
});

async function settleWithin(
  promise: Promise<unknown>,
  timeoutMs: number,
): Promise<unknown> {
  return expectResolvesWithin(
    promise.then(
      () => null,
      (error: unknown) => error,
    ),
    timeoutMs,
  );
}

async function installSlowStatusHook(repoPath: string) {
  const hookDir = await makeTempDir("bb-host-branches-fsmonitor-");
  const startedPath = path.join(hookDir, "started");
  const finishedPath = path.join(hookDir, "finished");
  const hookPath = path.join(hookDir, "fsmonitor.sh");
  const quote = (filePath: string) => JSON.stringify(gitShellPath(filePath));
  await fs.writeFile(
    hookPath,
    [
      "#!/bin/sh",
      `touch ${quote(startedPath)}`,
      "sleep 2",
      `touch ${quote(finishedPath)}`,
      "exit 1",
      "",
    ].join("\n"),
    { encoding: "utf8", mode: 0o755 },
  );
  await runGitCommand(["config", "core.fsmonitor", gitShellPath(hookPath)], {
    cwd: repoPath,
  });
  return { startedPath, finishedPath };
}

describe("cancelling branch and source inspection", () => {
  it("rejects a branch listing that is already cancelled", async () => {
    const repoPath = await initBranchRepo();

    await expect(
      dispatchOnlineRpcCommand(
        {
          type: "host.list_branch_options",
          path: repoPath,
          limit: 50,
          remoteRefresh: "background",
        },
        createHarness().dispatchOptions(),
        AbortSignal.abort(),
      ),
    ).rejects.toMatchObject({ code: "cancelled" });
  });

  it("rejects a source inspection that is already cancelled", async () => {
    const repoPath = await initBranchRepo();

    await expect(
      dispatchOnlineRpcCommand(
        {
          type: "host.inspect_git_source",
          path: repoPath,
          remoteRefresh: "background",
        },
        createHarness().dispatchOptions(),
        AbortSignal.abort(),
      ),
    ).rejects.toMatchObject({ code: "cancelled" });
  });

  it.skipIf(process.platform === "win32")(
    "stops a running git status when the inspection is cancelled",
    async () => {
      const repoPath = await initBranchRepo();
      const { startedPath, finishedPath } =
        await installSlowStatusHook(repoPath);
      const controller = new AbortController();
      const inspection = dispatchOnlineRpcCommand(
        {
          type: "host.inspect_git_source",
          path: repoPath,
          remoteRefresh: "background",
        },
        createHarness().dispatchOptions(),
        controller.signal,
      );

      await waitForFile(startedPath);
      controller.abort();

      expect(await settleWithin(inspection, 1_000)).toMatchObject({
        code: "cancelled",
      });
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      await expect(fs.access(finishedPath)).rejects.toThrow();
    },
  );

  it("stops only the cancelled caller's wait for a shared blocking refresh", async () => {
    const { releaseRefreshPath, refreshStartedPath, repoPath } =
      await initStaleOriginMainRepo();
    const harness = createHarness();
    const controller = new AbortController();
    const cancelled = dispatchOnlineRpcCommand(
      {
        type: "host.list_branch_options",
        path: repoPath,
        limit: 50,
        remoteRefresh: "blocking",
      },
      harness.dispatchOptions(),
      controller.signal,
    );
    let survivor:
      | ReturnType<typeof dispatchOnlineRpcCommand<"host.inspect_git_source">>
      | undefined;

    try {
      await waitForFile(refreshStartedPath);
      survivor = dispatchOnlineRpcCommand(
        {
          type: "host.inspect_git_source",
          path: repoPath,
          remoteRefresh: "blocking",
        },
        harness.dispatchOptions(),
        new AbortController().signal,
      );
      controller.abort();

      expect(await settleWithin(cancelled, 1_000)).toMatchObject({
        code: "cancelled",
      });
      await expectRemainsPending(survivor);
    } finally {
      await fs.writeFile(releaseRefreshPath, "release\n", "utf8");
    }

    await expect(survivor).resolves.toMatchObject({
      defaultBranchRelation: "local-behind",
      originDefaultBranch: "origin/main",
    });
  });
});
