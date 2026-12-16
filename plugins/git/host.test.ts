import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { experimental_runVcsProcess as runVcsProcess } from "@get-bb/plugin-sdk/host";
import { startHost } from "@get-bb/plugin/testing/host";
import { initRepo, makeTempDir } from "@bb/test-helpers";
import { runGit } from "bb-environment-provider-host/workspace-git";
import { afterAll, describe, expect, it, vi } from "vitest";
import { GitHost } from "./contract.js";
import hostEntry from "./host.js";
import { WorkspaceReads } from "./host/workspace-reads.js";

const FILE_COUNT = 20;
const LINE = "x".repeat(4_000);

const tempDir = await fs.mkdtemp(path.join(tmpdir(), "bb-git-host-temp-"));
const harness = startHost(hostEntry, { paths: { dataDir: tempDir, tempDir } });
const git = harness.service(GitHost);

afterAll(async () => {
  await harness.stop();
  await fs.rm(tempDir, { recursive: true, force: true });
});

describe("Git plugin host patches", () => {
  it("keeps a batch of large patches under the worker's result cap and defers the rest", async () => {
    const repo = await initRepo(
      await makeTempDir("bb-environment-provider-host-"),
    );
    const paths: string[] = [];
    for (let index = 0; index < FILE_COUNT; index += 1) {
      const name = `generated-${index}.txt`;
      paths.push(name);
      await fs.writeFile(
        path.join(repo, name),
        Array.from({ length: 120 }, () => LINE).join("\n"),
      );
    }
    const result = await git.patches({
      path: repo,
      freshness: { work: "w", refs: "r" },
      target: { type: "uncommitted" },
      ignoreWhitespace: false,
      paths,
    });
    expect(result.outcome).toBe("available");
    if (result.outcome !== "available") return;
    expect(result.value.deferred.length).toBeGreaterThan(0);
    expect(
      [
        ...result.value.patches.map((patch) => patch.path),
        ...result.value.deferred,
      ].sort(),
    ).toEqual([...paths].sort());
  });
});

describe("Git plugin host file lists", () => {
  it("reads only the inline patches whose revision the server does not hold, also inside a snapshot", async () => {
    const repo = await initRepo(await makeTempDir("bb-git-host-files-"));
    await fs.writeFile(path.join(repo, "README.md"), "changed\n");
    await fs.writeFile(path.join(repo, "notes.txt"), "new\n");
    const query = {
      target: { type: "uncommitted" as const },
      ignoreWhitespace: false,
    };
    const first = await git.files({
      path: repo,
      freshness: { work: "w1", refs: "r" },
      ...query,
      knownPatches: [],
    });
    if (first.outcome !== "available") throw new Error("files unavailable");
    expect(
      first.value.initialPatches.map((entry) => entry.path).sort(),
    ).toEqual(["README.md", "notes.txt"]);
    expect(first.value.reusedPatchPaths).toEqual([]);

    await fs.writeFile(path.join(repo, "notes.txt"), "newer\n");
    const snapshot = await git.snapshot({
      path: repo,
      freshness: { work: "w2", refs: "r" },
      files: [
        {
          ...query,
          knownPatches: first.value.files.map(({ path, revision }) => ({
            path,
            revision,
          })),
        },
      ],
    });
    if (snapshot.outcome !== "available") {
      throw new Error("snapshot unavailable");
    }
    expect(snapshot.value.status).toMatchObject({
      outcome: "available",
      value: { workingTree: { fileCount: 2 } },
    });
    expect(snapshot.value.files).toMatchObject([
      {
        outcome: "available",
        value: {
          reusedPatchPaths: ["README.md"],
          initialPatches: [
            { path: "notes.txt", patch: expect.stringContaining("+newer") },
          ],
        },
      },
    ]);
    const status = snapshot.value.status;
    const [files] = snapshot.value.files;
    if (status.outcome !== "available" || files?.outcome !== "available") {
      throw new Error("snapshot parts unavailable");
    }

    await fs.writeFile(path.join(repo, "notes.txt"), "newer\n");
    const unchanged = await git.snapshot({
      path: repo,
      freshness: { work: "w3", refs: "r" },
      statusUnless: status.fingerprint,
      files: [{ ...query, knownPatches: [], unless: files.fingerprint }],
    });
    expect(unchanged).toEqual({
      outcome: "available",
      value: {
        status: { outcome: "unchanged" },
        files: [{ outcome: "unchanged" }],
      },
    });
  });
});

describe("Git plugin host branches", () => {
  it("fetches remote branches when asked, never on a branch read", async () => {
    const repo = await initRepo(await makeTempDir("bb-git-host-branches-"));
    const remote = await makeTempDir("bb-git-host-branches-remote-");
    const marker = path.join(tempDir, "fetched");
    const uploadPack = path.join(tempDir, "upload-pack.sh");
    await runGit(["init", "--bare", "-q"], { cwd: remote });
    await runGit(["remote", "add", "origin", remote], { cwd: repo });
    await fs.writeFile(
      uploadPack,
      `#!/bin/sh\ntouch ${JSON.stringify(marker.replaceAll("\\", "/"))}\nexec git-upload-pack "$@"\n`,
      { mode: 0o755 },
    );
    await runGit(
      ["config", "remote.origin.uploadpack", uploadPack.replaceAll("\\", "/")],
      { cwd: repo },
    );
    const fetched = () =>
      fs.access(marker).then(
        () => true,
        () => false,
      );
    await git.branches({ path: repo, limit: 50 });
    await git.branches({
      path: repo,
      limit: 50,
      query: "ma",
    });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await fetched()).toBe(false);

    await git.fetchRemoteBranches({ path: repo });

    await vi.waitFor(async () => expect(await fetched()).toBe(true), {
      timeout: 10_000,
    });
  });
});

describe("Git plugin host workers", () => {
  it("keeps one worker's reads working after another worker stops", async () => {
    const repo = await initRepo(await makeTempDir("bb-git-host-workers-"));
    const other = startHost(hostEntry, {
      paths: { dataDir: tempDir, tempDir },
    });
    const read = (work: string) => ({
      path: repo,
      freshness: { work, refs: "r" },
    });
    const dispose = vi.spyOn(WorkspaceReads.prototype, "dispose");
    try {
      await git.status(read("w1"));
      await other.service(GitHost).status(read("w1"));
      await other.stop();
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(await git.status(read("w2"))).toMatchObject({
        outcome: "available",
      });
    } finally {
      dispose.mockRestore();
      await other.stop();
    }
  });
});

describe("Git plugin host cancellation", () => {
  it.each([
    [
      "status",
      (repo: string) => ({
        path: repo,
        freshness: { work: "w-status", refs: "r-status" },
      }),
    ],
    [
      "diff",
      (repo: string) => ({
        path: repo,
        freshness: { work: "w-diff", refs: "r-diff" },
        target: { type: "uncommitted" as const },
        maxDiffBytes: 1024,
        maxFileListBytes: 1024,
      }),
    ],
    [
      "files",
      (repo: string) => ({
        path: repo,
        freshness: { work: "w-files", refs: "r-files" },
        target: { type: "uncommitted" as const },
        ignoreWhitespace: false,
        knownPatches: [],
      }),
    ],
    [
      "snapshot",
      (repo: string) => ({
        path: repo,
        freshness: { work: "w-snapshot", refs: "r-snapshot" },
        files: [
          {
            target: { type: "uncommitted" as const },
            ignoreWhitespace: false,
            knownPatches: [],
          },
        ],
      }),
    ],
    [
      "patches",
      (repo: string) => ({
        path: repo,
        freshness: { work: "w-patches", refs: "r-patches" },
        target: { type: "uncommitted" as const },
        ignoreWhitespace: false,
        paths: ["README.md"],
      }),
    ],
    [
      "branches",
      (repo: string) => ({
        path: repo,
        limit: 50,
      }),
    ],
  ] as const)(
    "cancels queued git work for %s when context.signal aborts",
    async (method, buildInput) => {
      const repo = await initRepo(await makeTempDir("bb-git-host-cancel-"));
      await fs.writeFile(path.join(repo, "README.md"), "changed\n");
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const holders = Array.from({ length: 6 }, () =>
        runVcsProcess("git", ["status"], () => gate, {
          priority: "interactive",
        }),
      );
      const controller = new AbortController();
      let settledWhileBlocked = false;
      try {
        const call = (
          git[method] as (
            input: ReturnType<typeof buildInput>,
            options: { signal: AbortSignal },
          ) => Promise<unknown>
        )(buildInput(repo), { signal: controller.signal }).then(
          () => "resolved",
          () => {
            settledWhileBlocked = true;
            return "rejected";
          },
        );
        await new Promise((resolve) => setTimeout(resolve, 25));
        controller.abort();
        const outcome = await Promise.race([
          call,
          new Promise<string>((resolve) =>
            setTimeout(() => resolve("hung"), 500),
          ),
        ]);
        expect(outcome).toBe("rejected");
        expect(settledWhileBlocked).toBe(true);
      } finally {
        release();
        await Promise.all(holders);
      }
    },
  );

  it("cancels one caller waiting on a shared status read without failing a concurrent caller", async () => {
    const repo = await initRepo(await makeTempDir("bb-git-host-shared-"));
    await fs.writeFile(path.join(repo, "README.md"), "changed\n");
    const warm = await git.status({
      path: repo,
      freshness: { work: "w0", refs: "r0" },
    });
    expect(warm.outcome).toBe("available");

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holders = Array.from({ length: 6 }, () =>
      runVcsProcess("git", ["status"], () => gate, { priority: "interactive" }),
    );
    const controllerA = new AbortController();
    const controllerB = new AbortController();
    try {
      const input = {
        path: repo,
        freshness: { work: "w-shared", refs: "r-shared" },
      };
      const callA = git.status(input, {
        signal: controllerA.signal,
      });
      const callB = git.status(input, {
        signal: controllerB.signal,
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      controllerA.abort();
      await expect(callA).rejects.toThrow();
      release();
      await Promise.all(holders);
      const resultB = await callB;
      expect(resultB.outcome).toBe("available");
    } finally {
      release();
      await Promise.all(holders);
    }
  });
});
