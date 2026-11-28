import { tmpdir } from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createDeferredPromise, initRepo, makeTempDir } from "@bb/test-helpers";
import { WorkspaceReads } from "./workspace-reads.js";
import { runGit } from "bb-environment-provider-host/workspace-git";

let freshReads = 0;
function fresh() {
  freshReads += 1;
  return { work: `work-${freshReads}`, refs: `refs-${freshReads}` };
}

vi.mock(
  "bb-environment-provider-host/workspace-git",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("bb-environment-provider-host/workspace-git")
      >();
    return { ...actual, runGit: vi.fn(actual.runGit) };
  },
);

let initialRepository: string;
let initialCommit: string;

beforeAll(async () => {
  initialRepository = await fs.mkdtemp(
    path.join(tmpdir(), "bb-squash-template-"),
  );
  await initRepo(initialRepository);
  await fs.appendFile(
    path.join(initialRepository, ".git", "config"),
    "[maintenance]\n\tauto = false\n",
  );
  initialCommit = (
    await runGit(["rev-parse", "HEAD"], { cwd: initialRepository })
  ).stdout.trim();
});

afterAll(async () => {
  if (initialRepository) {
    await fs.rm(initialRepository, { recursive: true, force: true });
  }
});

afterEach(() => vi.clearAllMocks());

async function copyInitialRepository(repo: string) {
  await fs.cp(initialRepository, repo, { recursive: true });
  return repo;
}

function commitInput(
  mark: number,
  branch: string,
  subject: string,
  parent: string,
  files: Record<string, string | null>,
) {
  const timestamp = Math.floor(Date.now() / 1000);
  const changes = Object.entries(files)
    .map(([file, text]) =>
      text === null
        ? `D ${JSON.stringify(file)}\n`
        : `M 100644 inline ${JSON.stringify(file)}\ndata ${Buffer.byteLength(text)}\n${text}\n`,
    )
    .join("");
  return `commit refs/heads/${branch}\nmark :${mark}\ncommitter BB Tests <bb@example.com> ${timestamp} +0000\ndata ${Buffer.byteLength(subject) + 1}\n${subject}\n\nfrom ${parent}\n${changes}\n`;
}

async function readUntilSquashChecked(repo: string) {
  let status = await new WorkspaceReads(repo, tmpdir()).getStatus({
    freshness: fresh(),
    mergeBaseBranch: "main",
  });
  for (
    let refresh = 0;
    refresh < 5 && status.mergeBase?.squashMergeCheckComplete === false;
    refresh += 1
  ) {
    status = await new WorkspaceReads(repo, tmpdir()).getStatus({
      freshness: fresh(),
      mergeBaseBranch: "main",
    });
  }
  return status;
}

async function createFeatureRepo() {
  const repo = await copyInitialRepository(
    await makeTempDir("bb-status-cache-"),
  );
  await runGit(["fast-import", "--quiet"], {
    cwd: repo,
    input: commitInput(1, "feature", "Feature", initialCommit, {
      "feature.txt": "feature\n",
      "other.txt": "other\n",
    }),
  });
  await runGit(["checkout", "--force", "feature"], { cwd: repo });
  return repo;
}

function readStatus(repo: string, maxFiles = 200) {
  return new WorkspaceReads(repo, tmpdir()).getStatus({
    freshness: fresh(),
    mergeBaseBranch: "main",
    maxFiles,
  });
}

it("reuses a committed comparison across readers while refreshing worktree edits", async () => {
  const repo = await createFeatureRepo();
  const comparisons = () =>
    vi
      .mocked(runGit)
      .mock.calls.filter(([args]) => args.includes("--left-right")).length;

  const [first, concurrent] = await Promise.all([
    readStatus(repo),
    readStatus(repo),
  ]);
  expect(first.mergeBase).toMatchObject({
    aheadCount: 1,
    behindCount: 0,
    fileCount: 2,
  });
  expect(concurrent.mergeBase).toEqual(first.mergeBase);
  expect(comparisons()).toBe(1);
  first.mergeBase?.files.splice(0);

  await fs.writeFile(path.join(repo, "feature.txt"), "edited\n");
  const edited = await readStatus(repo);
  expect(edited.workingTree.hasUncommittedChanges).toBe(true);
  expect(edited.mergeBase?.files).toHaveLength(2);
  expect(comparisons()).toBe(1);

  const limited = await readStatus(repo, 1);
  expect(limited.mergeBase?.fileCount).toBe(2);
  expect(limited.mergeBase?.files).toHaveLength(1);
});

it("recomputes the comparison when HEAD or the base branch moves", async () => {
  const repo = await createFeatureRepo();
  expect((await readStatus(repo)).mergeBase?.aheadCount).toBe(1);

  await fs.writeFile(path.join(repo, "feature.txt"), "edited\n");
  await runGit(["commit", "-am", "Second feature"], { cwd: repo });
  expect((await readStatus(repo)).mergeBase?.aheadCount).toBe(2);

  await runGit(["branch", "-f", "main", "HEAD"], { cwd: repo });
  expect((await readStatus(repo)).mergeBase).toMatchObject({
    aheadCount: 0,
    fileCount: 0,
  });

  await runGit(["reset", "--hard", "HEAD~1"], { cwd: repo });
  expect((await readStatus(repo)).mergeBase).toMatchObject({
    aheadCount: 0,
    behindCount: 1,
  });
});

it("returns degraded comparisons on Git failures without caching them", async () => {
  const repo = await copyInitialRepository(
    await makeTempDir("bb-status-cache-failure-"),
  );
  await runGit(["checkout", "-b", "feature"], { cwd: repo });
  await fs.writeFile(path.join(repo, "feature.txt"), "feature\n");
  await runGit(["add", "."], { cwd: repo });
  await runGit(["commit", "-m", "Feature"], { cwd: repo });
  const actual = await vi.importActual<
    typeof import("bb-environment-provider-host/workspace-git")
  >("bb-environment-provider-host/workspace-git");
  let fail = true;
  vi.mocked(runGit).mockImplementation(async (args, options) => {
    if (
      options.cwd === repo &&
      args.includes("--numstat") &&
      args.some((arg) => arg.includes("...")) &&
      fail
    ) {
      fail = false;
      return { stdout: "", stderr: "comparison failed", exitCode: 1 };
    }
    return actual.runGit(args, options);
  });
  const read = () =>
    new WorkspaceReads(repo, tmpdir()).getStatus({
      freshness: fresh(),
      mergeBaseBranch: "main",
    });
  try {
    expect((await read()).mergeBase).toMatchObject({
      aheadCount: 1,
      fileCount: 1,
      insertions: 0,
      lineStatsComplete: false,
    });
    expect((await read()).mergeBase).toMatchObject({
      aheadCount: 1,
      fileCount: 1,
      insertions: 1,
      lineStatsComplete: true,
    });
  } finally {
    vi.mocked(runGit).mockImplementation(actual.runGit);
  }
});

async function createDivergedRepo({
  featureText = "feature\n",
  featurePath = "feature.txt",
  basePath = "main.txt",
  baseText = "main\n",
} = {}) {
  const repo = await copyInitialRepository(
    await makeTempDir("bb-squash-budget-"),
  );
  await runGit(["fast-import", "--quiet"], {
    cwd: repo,
    input:
      commitInput(
        1,
        "feature",
        `Feature ${path.basename(repo)}`,
        initialCommit,
        {
          [featurePath]: featureText,
        },
      ) +
      commitInput(2, "main", `Main ${path.basename(repo)}`, initialCommit, {
        [basePath]: baseText,
      }),
  });
  await runGit(["checkout", "--force", "feature"], { cwd: repo });
  return repo;
}

async function advanceMain(repo: string, count: number) {
  const parent = (
    await runGit(["rev-parse", "main"], { cwd: repo })
  ).stdout.trim();
  const timestamp = Math.floor(Date.now() / 1000);
  const input = Array.from(
    { length: count },
    (_, i) =>
      `commit refs/heads/main\nmark :${i + 1}\ncommitter Test <test@example.com> ${timestamp + i} +0000\ndata 4\nMain\nfrom ${i === 0 ? parent : `:${i}`}\n\n`,
  ).join("");
  await runGit(["fast-import", "--quiet"], { cwd: repo, input });
}

it("filters irrelevant history beyond 200 commits and reports incomplete only at the metadata limit", async () => {
  const repo = await createDivergedRepo();
  await advanceMain(repo, 200);
  const underLimit = await readUntilSquashChecked(repo);
  expect(underLimit.mergeBase).toMatchObject({
    squashMergeCheckComplete: true,
    aheadCount: 1,
    behindCount: 201,
  });
  await advanceMain(repo, 800);
  const workspace = new WorkspaceReads(repo, tmpdir());
  const result = await workspace.getStatus({
    freshness: fresh(),
    mergeBaseBranch: "main",
  });
  expect(result.mergeBase).toMatchObject({
    squashMergeCheckComplete: false,
    aheadCount: 1,
    behindCount: 1001,
    fileCount: 1,
  });
  const patchCommands = () =>
    vi
      .mocked(runGit)
      .mock.calls.filter(
        ([args, options]) =>
          options.cwd === repo &&
          (args[0] === "patch-id" ||
            (args.includes("-p") && args[0] === "log")),
      );
  expect(patchCommands()).toHaveLength(0);
  const comparisons = () =>
    vi
      .mocked(runGit)
      .mock.calls.filter(
        ([args, options]) =>
          options.cwd === repo && args.includes("--left-right"),
      ).length;
  const comparisonsBeforeRefresh = comparisons();
  await fs.writeFile(path.join(repo, "feature.txt"), "edited\n");
  const refreshed = await workspace.getStatus({
    freshness: fresh(),
    mergeBaseBranch: "main",
  });
  expect(refreshed.workingTree.hasUncommittedChanges).toBe(true);
  expect(refreshed.mergeBase).toEqual(result.mergeBase);
  expect(patchCommands()).toHaveLength(0);
  expect(comparisons()).toBe(comparisonsBeforeRefresh);
}, 20_000);

it("cancels an over-budget squash command and returns basic comparison data", async () => {
  const repo = await createDivergedRepo({ basePath: "feature.txt" });
  const actual = await vi.importActual<
    typeof import("bb-environment-provider-host/workspace-git")
  >("bb-environment-provider-host/workspace-git");
  let canceled = false;
  const hashingStarted = createDeferredPromise<void>();
  vi.mocked(runGit).mockImplementation((args, options) => {
    if (options.cwd === repo && args[0] === "patch-id" && options.signal) {
      hashingStarted.resolve();
      return new Promise((_, reject) => {
        const onAbort = () => {
          canceled = true;
          reject(new Error("Aborted slow patch hashing"));
        };
        options.signal?.addEventListener("abort", onAbort, { once: true });
        if (options.signal?.aborted) onAbort();
      });
    }
    return actual.runGit(args, options);
  });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const reading = new WorkspaceReads(repo, tmpdir()).getStatus({
      freshness: fresh(),
      mergeBaseBranch: "main",
    });
    await hashingStarted.promise;
    await vi.advanceTimersByTimeAsync(1_000);
    const status = await reading;
    expect(canceled).toBe(true);
    expect(status.mergeBase).toMatchObject({
      squashMergeCheckComplete: false,
      aheadCount: 1,
      behindCount: 1,
    });
    expect(status.workingTree.hasUncommittedChanges).toBe(false);
  } finally {
    vi.useRealTimers();
    vi.mocked(runGit).mockImplementation(actual.runGit);
  }
}, 10_000);

it("stops oversized patch collection without claiming the branch is merged", async () => {
  const repo = await createDivergedRepo({
    featureText: "large line\n".repeat(850_000),
    basePath: "feature.txt",
  });
  const status = await new WorkspaceReads(repo, tmpdir()).getStatus({
    freshness: fresh(),
    mergeBaseBranch: "main",
  });
  expect(status.mergeBase).toMatchObject({
    squashMergeCheckComplete: false,
    aheadCount: 1,
    fileCount: 1,
  });
}, 20_000);

it.each([
  "feature.txt",
  "space name.txt",
  "café.txt",
  "0".repeat(40),
  ...(process.platform === "win32" ? [] : ["line\nname.txt", 'quote"name.txt']),
])(
  "recognizes squash patches with different blobs for %j",
  async (featurePath) => {
    const repo = await createDivergedRepo({ featurePath });
    await runGit(["fast-import", "--quiet"], {
      cwd: repo,
      input:
        commitInput(1, "feature", "Second feature", "refs/heads/feature^0", {
          [featurePath]: "feature\nsecond\n",
        }) +
        commitInput(
          2,
          "main",
          "Squashed with whitespace changes",
          "refs/heads/main^0",
          {
            [featurePath]: "feature  \nsecond  \n",
          },
        ),
    });
    await runGit(["reset", "--hard", "feature"], { cwd: repo });
    const status = await readUntilSquashChecked(repo);
    expect(status.mergeBase).toMatchObject({
      squashMergeCheckComplete: true,
      aheadCount: 0,
      commits: [],
      files: [],
    });
  },
);

it("proves exact squash integration without hashing even beyond the metadata limit", async () => {
  const repo = await createDivergedRepo();
  await fs.writeFile(path.join(repo, "feature.txt"), "feature\nsecond\n");
  await runGit(["add", "."], { cwd: repo });
  await runGit(["commit", "-m", "Second feature"], { cwd: repo });
  await advanceMain(repo, 1000);
  await runGit(["checkout", "main"], { cwd: repo });
  await runGit(["merge", "--squash", "feature"], { cwd: repo });
  await runGit(["commit", "-m", "Squashed feature"], { cwd: repo });
  await runGit(["checkout", "feature"], { cwd: repo });
  const status = await readUntilSquashChecked(repo);
  expect(status.mergeBase).toMatchObject({
    squashMergeCheckComplete: true,
    aheadCount: 0,
  });
  expect(
    vi
      .mocked(runGit)
      .mock.calls.some(
        ([args, options]) =>
          options.cwd === repo && args[0] === "patch-id" && options.signal,
      ),
  ).toBe(false);
});

it.each([
  "rename",
  "binary",
  ...(process.platform === "win32" ? [] : ["mode"]),
])("recognizes an exact squash containing a %s change", async (kind) => {
  const repo = await createDivergedRepo();
  if (kind === "rename") {
    await runGit(["mv", "README.md", "renamed readme.md"], { cwd: repo });
  } else if (kind === "binary") {
    await fs.writeFile(
      path.join(repo, "feature.txt"),
      Buffer.from([0, 1, 2, 255]),
    );
  } else {
    await fs.chmod(path.join(repo, "feature.txt"), 0o755);
  }
  await runGit(["add", "."], { cwd: repo });
  await runGit(["commit", "-m", "Second feature change"], { cwd: repo });
  await runGit(["checkout", "main"], { cwd: repo });
  await runGit(["merge", "--squash", "feature"], { cwd: repo });
  await runGit(["commit", "-m", "Squashed feature"], { cwd: repo });
  await runGit(["checkout", "feature"], { cwd: repo });
  const status = await readUntilSquashChecked(repo);
  expect(status.mergeBase).toMatchObject({
    squashMergeCheckComplete: true,
    aheadCount: 0,
  });
});

it("finishes a timed-out squash check on the next refresh without rehashing commits", async () => {
  const repo = await createDivergedRepo();
  await runGit(["fast-import", "--quiet"], {
    cwd: repo,
    input:
      commitInput(1, "feature", "Second feature", "refs/heads/feature^0", {
        "feature.txt": "feature\nsecond\n",
      }) +
      commitInput(2, "main", "Squashed feature", "refs/heads/main^0", {
        "feature.txt": "feature  \nsecond  \n",
      }) +
      commitInput(3, "main", "Later main change", ":2", {
        "feature.txt": "later change\n",
      }),
  });
  await runGit(["reset", "--hard", "feature"], { cwd: repo });
  const actual = await vi.importActual<
    typeof import("bb-environment-provider-host/workspace-git")
  >("bb-environment-provider-host/workspace-git");
  let interrupted = false;
  const interruptedPatch = createDeferredPromise<void>();
  vi.mocked(runGit).mockImplementation((args, options) => {
    if (
      options.cwd === repo &&
      options.signal &&
      args[0] === "diff" &&
      !args.includes("--raw") &&
      !interrupted
    ) {
      interrupted = true;
      interruptedPatch.resolve();
      return new Promise((_, reject) => {
        const onAbort = () => reject(new Error("Interrupted branch patch"));
        options.signal?.addEventListener("abort", onAbort, { once: true });
        if (options.signal?.aborted) onAbort();
      });
    }
    return actual.runGit(args, options);
  });
  const commitPatches = (renames: boolean) =>
    vi
      .mocked(runGit)
      .mock.calls.filter(
        ([args, options]) =>
          options.cwd === repo &&
          args[0] === "log" &&
          args.includes("-p") &&
          args.includes("--no-renames") !== renames,
      ).length;
  const read = () =>
    new WorkspaceReads(repo, tmpdir()).getStatus({
      freshness: fresh(),
      mergeBaseBranch: "main",
    });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const firstRead = read();
    await interruptedPatch.promise;
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await firstRead).mergeBase).toMatchObject({
      squashMergeCheckComplete: false,
      aheadCount: 2,
    });
    expect([commitPatches(false), commitPatches(true)]).toEqual([1, 0]);
    const [resumed, concurrent] = await Promise.all([read(), read()]);
    expect(resumed.mergeBase).toMatchObject({
      squashMergeCheckComplete: true,
      aheadCount: 0,
    });
    expect(concurrent.mergeBase).toEqual(resumed.mergeBase);
    expect([commitPatches(false), commitPatches(true)]).toEqual([1, 2]);
  } finally {
    vi.useRealTimers();
    vi.mocked(runGit).mockImplementation(actual.runGit);
  }
}, 15_000);

it("excludes cherry-picked commits on both sides but keeps same-file changes", async () => {
  const repo = await copyInitialRepository(
    await makeTempDir("bb-status-cherry-pick-"),
  );
  await runGit(["checkout", "-b", "feature"], { cwd: repo });
  await fs.writeFile(path.join(repo, "picked.txt"), "picked\n");
  await runGit(["add", "."], { cwd: repo });
  await runGit(["commit", "-m", "Picked"], { cwd: repo });
  const picked = (
    await runGit(["rev-parse", "HEAD"], { cwd: repo })
  ).stdout.trim();
  await fs.writeFile(path.join(repo, "unique.txt"), "branch\n");
  await runGit(["add", "."], { cwd: repo });
  await runGit(["commit", "-m", "Unique"], { cwd: repo });
  await runGit(["checkout", "main"], { cwd: repo });
  await runGit(["cherry-pick", picked], { cwd: repo });
  await fs.writeFile(path.join(repo, "unique.txt"), "main\n");
  await runGit(["add", "."], { cwd: repo });
  await runGit(["commit", "-m", "Same file, different change"], { cwd: repo });
  await runGit(["checkout", "feature"], { cwd: repo });

  const status = await new WorkspaceReads(repo, tmpdir()).getStatus({
    freshness: fresh(),
    mergeBaseBranch: "main",
  });

  expect(status.mergeBase).toMatchObject({ aheadCount: 1, behindCount: 1 });
  expect(status.mergeBase?.commits.map((commit) => commit.subject)).toEqual([
    "Unique",
  ]);
});

it("reads changes only for base commits that touch the branch's paths", async () => {
  const repo = await copyInitialRepository(
    await makeTempDir("bb-status-path-limited-"),
  );
  const picked = "picked dir/[1] picked.txt";
  const unrelated = Array.from({ length: 20 }, (_, i) =>
    commitInput(
      10 + i,
      "main",
      `Main ${i}`,
      i === 0 ? initialCommit : `:${9 + i}`,
      {
        [`main-${i}.txt`]: `${i}\n`,
      },
    ),
  ).join("");
  await runGit(["fast-import", "--quiet"], {
    cwd: repo,
    input:
      commitInput(1, "feature", "Picked", initialCommit, { [picked]: "x\n" }) +
      commitInput(2, "feature", "Unique", ":1", { "unique.txt": "y\n" }) +
      unrelated +
      commitInput(3, "main", "Picked on main", ":29", { [picked]: "x\n" }),
  });
  await runGit(["checkout", "--force", "feature"], { cwd: repo });

  const status = await readUntilSquashChecked(repo);

  expect(status.mergeBase).toMatchObject({
    aheadCount: 1,
    behindCount: 20,
    squashMergeCheckComplete: true,
  });
  expect(status.mergeBase?.commits.map((commit) => commit.subject)).toEqual([
    "Unique",
  ]);
  const rawReads = vi
    .mocked(runGit)
    .mock.calls.filter(
      ([args, options]) =>
        options.cwd === repo &&
        args.includes("--raw") &&
        args.includes("--stdin"),
    )
    .flatMap(([, options]) =>
      (options.input ?? "").split("\n").filter(Boolean),
    );
  expect(new Set(rawReads).size).toBe(3);
});

it("keeps renamed files compact when comparing squash patches", async () => {
  const repo = await copyInitialRepository(
    await makeTempDir("bb-status-squash-rename-"),
  );
  const lines = Array.from({ length: 600_000 }, (_, i) => `line ${i}`);
  const original = `${lines.join("\n")}\n`;
  lines[500] = "edited";
  const edited = `${lines.join("\n")}\n`;
  lines[500] = "edited  ";
  const squashed = `${lines.join("\n")}\n`;
  await runGit(["fast-import", "--quiet"], {
    cwd: repo,
    input:
      commitInput(1, "main", "Big file", initialCommit, {
        "big.txt": original,
      }) +
      commitInput(2, "feature", "Move", ":1", {
        "big.txt": null,
        "moved.txt": original,
      }) +
      commitInput(3, "feature", "Edit", ":2", { "moved.txt": edited }) +
      commitInput(4, "main", "Squashed with whitespace changes", ":1", {
        "big.txt": null,
        "moved.txt": squashed,
      }) +
      commitInput(5, "main", "Later main change", ":4", {
        "later.txt": "later\n",
      }),
  });
  await runGit(["checkout", "--force", "feature"], { cwd: repo });

  const status = await readUntilSquashChecked(repo);

  expect(status.mergeBase).toMatchObject({
    squashMergeCheckComplete: true,
    aheadCount: 0,
  });
}, 60_000);

it("evicts a cancelled shared status read synchronously before the aborted git command exits", async () => {
  const repo = await copyInitialRepository(
    await makeTempDir("bb-status-sync-evict-"),
  );
  const tempDir = await makeTempDir("bb-status-sync-evict-temp-");
  await fs.writeFile(path.join(repo, "README.md"), "changed\n");
  const reads = new WorkspaceReads(repo, tempDir);
  const actualRunGit = vi.mocked(runGit).getMockImplementation()!;
  const firstStarted = createDeferredPromise<void>();
  const releaseFirst = createDeferredPromise<void>();
  let firstSignal: AbortSignal | undefined;
  let statusCalls = 0;
  vi.mocked(runGit).mockImplementation((args, options) => {
    if (options.cwd === repo && args.includes("--porcelain=v2")) {
      statusCalls += 1;
      if (statusCalls === 1) {
        firstSignal = options.signal;
        firstStarted.resolve();
        return releaseFirst.promise.then(() => {
          throw new Error("cancelled");
        });
      }
    }
    return actualRunGit(args, options);
  });

  const controller1 = new AbortController();
  const controller2 = new AbortController();
  const freshness = fresh();
  try {
    const call1 = reads.getStatus({ freshness, signal: controller1.signal });
    await firstStarted.promise;
    controller1.abort();
    expect(firstSignal?.aborted).toBe(true);

    const call2 = reads.getStatus({ freshness, signal: controller2.signal });
    await expect(call1).rejects.toThrow();
    const status2 = await call2;
    expect(status2.branch.currentBranch).toBe("main");
    expect(statusCalls).toBe(2);
  } finally {
    releaseFirst.resolve();
    vi.mocked(runGit).mockImplementation(actualRunGit);
    await reads.dispose();
  }
});

it("cancels a newly registered untracked-stats batch when aborted while waiting on an earlier batch", async () => {
  const repo = await copyInitialRepository(
    await makeTempDir("bb-status-untracked-cancel-"),
  );
  const tempDir = await makeTempDir("bb-status-untracked-cancel-temp-");
  await fs.writeFile(path.join(repo, "first.txt"), "one\n");
  const reads = new WorkspaceReads(repo, tempDir);
  const actualRunGit = vi.mocked(runGit).getMockImplementation()!;
  const batch1Started = createDeferredPromise<void>();
  const releaseBatch1 = createDeferredPromise<void>();
  const batch2Started = createDeferredPromise<void>();
  let batch1Signal: AbortSignal | undefined;
  let batch2Signal: AbortSignal | undefined;
  let intentAddCalls = 0;
  vi.mocked(runGit).mockImplementation((args, options) => {
    if (
      options.cwd === repo &&
      args[0] === "add" &&
      args.includes("--intent-to-add")
    ) {
      intentAddCalls += 1;
      if (intentAddCalls === 1) {
        batch1Signal = options.signal;
        batch1Started.resolve();
        return releaseBatch1.promise.then(() => actualRunGit(args, options));
      }
      if (intentAddCalls === 2) {
        batch2Signal = options.signal;
        batch2Started.resolve();
        return new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            "abort",
            () => reject(options.signal?.reason ?? new Error("aborted")),
            { once: true },
          );
        });
      }
    }
    return actualRunGit(args, options);
  });

  const controller1 = new AbortController();
  const controller2 = new AbortController();
  try {
    const call1 = reads.diffFiles({
      target: { type: "uncommitted" },
      maxFiles: 100,
      ignoreWhitespace: false,
      freshness: fresh(),
      signal: controller1.signal,
    });
    await batch1Started.promise;

    await fs.writeFile(path.join(repo, "second.txt"), "two\n");
    const call2 = reads.diffFiles({
      target: { type: "uncommitted" },
      maxFiles: 100,
      ignoreWhitespace: false,
      freshness: fresh(),
      signal: controller2.signal,
    });
    await batch2Started.promise;

    controller2.abort();
    await expect(call2).rejects.toThrow();
    expect(batch2Signal?.aborted).toBe(true);
    expect(batch1Signal?.aborted).toBe(false);

    releaseBatch1.resolve();
    const files1 = await call1;
    expect(files1.files.map((file) => file.path)).toContain("first.txt");
  } finally {
    releaseBatch1.resolve();
    vi.mocked(runGit).mockImplementation(actualRunGit);
    await reads.dispose();
  }
});
