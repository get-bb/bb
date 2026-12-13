import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createHostWatcher } from "@bb/host-watcher";
import { provisionWorkspace } from "@bb/host-workspace";
import { initRepo, makeTempDir } from "@bb/test-helpers";
import { describe, expect, it, vi } from "vitest";
import { WatchManager, type WatchManagerOptions } from "./watch-manager.js";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd });
}

async function createRepo(prefix: string, file: string): Promise<string> {
  const repoPath = await initRepo(await fs.realpath(await makeTempDir(prefix)));
  await fs.writeFile(path.join(repoPath, file), "one\n", "utf8");
  await git(repoPath, ["add", "."]);
  await git(repoPath, ["commit", "-q", "-m", "init"]);
  return repoPath;
}

async function startWatching(args: {
  extraFolderPath: string;
  mainPath: string;
}) {
  const onWorkspaceStatusChanged =
    vi.fn<NonNullable<WatchManagerOptions["onWorkspaceStatusChanged"]>>();
  const onWorkspaceMetadataChanged =
    vi.fn<NonNullable<WatchManagerOptions["onWorkspaceMetadataChanged"]>>();
  const manager = new WatchManager({
    hostWatcher: createHostWatcher(),
    provisionWorkspace,
    onWorkspaceStatusChanged,
    onWorkspaceMetadataChanged,
  });
  await manager.replaceWatchSet({
    generation: 1,
    workspaceTargets: [
      {
        environmentId: "env-extra",
        workspaceContext: { workspacePath: args.mainPath },
        mergeBaseBranch: null,
        extraFolderPaths: [args.extraFolderPath],
      },
    ],
    threadStorageTargets: [],
  });
  await vi.waitFor(
    () => {
      expect(onWorkspaceStatusChanged).toHaveBeenCalled();
    },
    { timeout: 5_000 },
  );
  return { manager, onWorkspaceMetadataChanged, onWorkspaceStatusChanged };
}

describe("WatchManager with an extra folder", () => {
  it("reports file edits in the extra folder", async () => {
    const mainPath = await createRepo("bb-watch-main-", "a.ts");
    const extraPath = await createRepo("bb-watch-extra-", "x.ts");
    const { manager, onWorkspaceStatusChanged } = await startWatching({
      extraFolderPath: extraPath,
      mainPath,
    });
    try {
      onWorkspaceStatusChanged.mockClear();
      let version = 1;
      await vi.waitFor(
        async () => {
          version += 1;
          await fs.writeFile(
            path.join(extraPath, "x.ts"),
            `${version}\n`,
            "utf8",
          );
          expect(onWorkspaceStatusChanged).toHaveBeenCalledWith({
            changeKinds: ["work-status-changed"],
            environmentId: "env-extra",
          });
        },
        { interval: 250, timeout: 5_000 },
      );
    } finally {
      await manager.shutdown();
    }
  });

  it("reports a commit in the extra folder as a ref change, and keeps the main folder's branch", async () => {
    const mainPath = await createRepo("bb-watch-main-", "a.ts");
    const extraPath = await createRepo("bb-watch-extra-", "x.ts");
    await git(extraPath, ["checkout", "-q", "-b", "extra-branch"]);
    const { manager, onWorkspaceMetadataChanged, onWorkspaceStatusChanged } =
      await startWatching({ extraFolderPath: extraPath, mainPath });
    try {
      onWorkspaceStatusChanged.mockClear();
      let commit = 0;
      await vi.waitFor(
        async () => {
          commit += 1;
          await git(extraPath, [
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            `commit ${commit}`,
          ]);
          const changeKinds = onWorkspaceStatusChanged.mock.calls.flatMap(
            ([call]) =>
              call.environmentId === "env-extra" ? call.changeKinds : [],
          );
          expect(changeKinds).toContain("git-refs-changed");
        },
        { interval: 250, timeout: 5_000 },
      );
      for (const [call] of onWorkspaceMetadataChanged.mock.calls) {
        expect(call.workspace.branchName).not.toBe("extra-branch");
      }
    } finally {
      await manager.shutdown();
    }
  });
});
